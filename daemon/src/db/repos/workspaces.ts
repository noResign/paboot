import { randomUUID } from 'node:crypto';

import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { WorkspaceSource } from '../../app/config.js';
import { LIFE_DEFINITION, LIFE_SPACE_KEY, type SpaceDefinition } from '../../types/spaces.js';
import type { Db } from '../db.js';
import type { MemorySettingsRow, WorkspaceRow } from '../rows/index.js';
import { SEEDED_WORKSPACE_KEY, WorkspaceBuiltinLockedError } from '../shared.js';
import { DbRepo } from './base.js';

export class WorkspaceRepo extends DbRepo {
  constructor(
    readonly root: Db,
    db: DatabaseSync,
  ) {
    super(db);
  }

  // ---- workspaces ----

  /**
   * Register an explicit startup Workspace and backfill legacy sessions.
   *
   * An explicit `--workspace` (`source: 'flag'`) is **authoritative**: the dir
   * the user named must be the default workspace, so it is re-asserted on every
   * start. `env` keeps the one-time-seed semantics: a workspace the user deleted
   * is not resurrected on the next start. The daemon's no-path startup uses
   * {@link finalizeWorkspaceDefaults} directly after ensuring the life
   * workspace; direct callers may still use `default` to seed a dev row.
   */
  seedDefaultWorkspace(
    rawPath: string,
    defaultPermissionMode: string,
    source: WorkspaceSource = 'default',
  ): WorkspaceRow | null {
    if (source === 'flag') {
      this.ensureWorkspaceDefault(rawPath);
    } else if (!this.root.misc.getSetting(SEEDED_WORKSPACE_KEY)) {
      // The built-in life workspace may already exist on a fresh install; it
      // must not stop an explicit env path from being seeded once.
      const hasDevWorkspace = this.listWorkspaces().some(
        (w) => w.family === 'dev' && w.is_builtin !== 1,
      );
      if (!hasDevWorkspace) {
        const realPath = fs.realpathSync(path.resolve(rawPath));
        this.createWorkspace({
          name: path.basename(realPath) || realPath,
          path: realPath,
          isDefault: true,
        });
      }
      this.root.misc.setSetting(SEEDED_WORKSPACE_KEY, '1');
    }

    return this.finalizeWorkspaceDefaults(defaultPermissionMode);
  }

  /**
   * Fallback selection when no explicit default exists.
   *
   * User dev spaces come first so that adding a built-in space never silently
   * takes over a machine that already has real workspaces. A built-in space
   * only wins through `builtin_hold_default` (fresh install / built-in only).
   */
  pickDefaultWorkspace(excludeId?: string): WorkspaceRow | null {
    const enabled = this.listWorkspaces().filter((w) => w.enabled === 1 && w.id !== excludeId);
    return (
      enabled.find((w) => w.family === 'dev' && w.builtin_key == null) ??
      enabled.find((w) => w.builtin_hold_default === 1) ??
      enabled[0] ??
      null
    );
  }

  /**
   * Pick a default workspace if none is set and apply startup defaults to
   * legacy rows. The life workspace is a valid default: it is the first-run
   * landing surface and the fallback after the last dev workspace is deleted.
   */
  finalizeWorkspaceDefaults(defaultPermissionMode: string): WorkspaceRow | null {
    const currentDefault = this.getDefaultWorkspace();
    const workspace = currentDefault ?? this.pickDefaultWorkspace();
    if (workspace && !currentDefault) {
      this.setDefaultWorkspace(workspace.id);
    }

    if (!this.root.misc.getSetting('default_permission_mode')) {
      this.root.misc.setSetting('default_permission_mode', defaultPermissionMode);
    }

    // Current code only ever allowed sessions inside the single startup root.
    // Bind legacy null sessions to whatever workspace exists now.
    if (workspace) {
      this.db.prepare(`UPDATE sessions SET workspace_id = ? WHERE workspace_id IS NULL`).run(workspace.id);
    }
    this.db
      .prepare(`UPDATE sessions SET permission_mode = ? WHERE permission_mode IS NULL OR permission_mode = ''`)
      .run(defaultPermissionMode);

    return workspace;
  }

  /**
   * Make `rawPath` the default workspace, creating it if absent and re-enabling
   * it if it had been disabled. The directory itself is created by `loadConfig`
   * before this runs, so `realpathSync` sees it.
   */
  ensureWorkspaceDefault(rawPath: string): void {
    const realPath = fs.realpathSync(path.resolve(rawPath));
    const existing = this.getWorkspaceByPath(realPath);
    if (!existing) {
      this.createWorkspace({
        name: path.basename(realPath) || realPath,
        path: realPath,
        isDefault: true,
      });
      return;
    }
    if (existing.family === 'life') {
      if (existing.enabled !== 1) this.updateWorkspace(existing.id, { enabled: true });
      if (existing.is_default !== 1) this.setDefaultWorkspace(existing.id);
      return;
    }
    if (existing.enabled !== 1) this.updateWorkspace(existing.id, { enabled: true });
    if (existing.is_default !== 1) this.setDefaultWorkspace(existing.id);
  }

  /**
   * Delete the old `~/.paboot/defaultworkspace` rows introduced before the life
   * workspace became the fallback. Empty fallback rows are safe to drop. A row
   * that still owns sessions is preserved as a normal dev workspace instead of
   * silently deleting user-visible history; it simply stops being "the
   * built-in workspace".
   */
  migrateLegacyBuiltinFallback(): void {
    const legacy = this.listWorkspaces().filter(
      (w) => w.family === 'dev' && w.is_builtin === 1 && w.builtin_key == null,
    );
    for (const workspace of legacy) {
      const row = this.db
        .prepare(`SELECT COUNT(*) AS count FROM sessions WHERE workspace_id = ?`)
        .get(workspace.id) as { count: number };
      if (Number(row.count) === 0) {
        this.deleteWorkspace(workspace.id);
      } else {
        this.db
          .prepare(`UPDATE workspaces SET is_builtin = 0, name = ? WHERE id = ?`)
          .run(workspace.name || '旧内置工作区', workspace.id);
      }
    }
  }

  createWorkspace(input: {
    id?: string;
    name: string;
    path: string;
    isDefault?: boolean;
    isBuiltin?: boolean;
    family?: 'dev' | 'life';
    profileMode?: 'off' | 'portable' | 'full';
    lifeReadable?: boolean;
    defaultRuntime?: string | null;
    defaultPermissionMode?: string | null;
    builtinKey?: string | null;
    builtinHoldDefault?: boolean;
    templateKey?: string | null;
    templateVersion?: string | null;
    managedCwd?: boolean;
  }): WorkspaceRow {
    const now = Date.now();
    const id = input.id ?? randomUUID();
    const isDefault = input.isDefault ? 1 : 0;
    const isBuiltin = input.isBuiltin || input.builtinKey ? 1 : 0;
    const family = input.family ?? 'dev';
    // Memory v2: life defaults to `portable`; dev isolates by default (`off`).
    const profileMode = input.profileMode ?? (family === 'life' ? 'portable' : 'off');
    const lifeReadable = input.lifeReadable ? 1 : 0;
    const templateKey = input.templateKey !== undefined ? input.templateKey : (input.builtinKey ?? null);
    const templateVersion = input.templateVersion ?? null;
    const isManagedCwd = input.managedCwd ? 1 : 0;
    this.db
      .prepare(
        `INSERT INTO workspaces
           (id, name, path, is_default, is_builtin, enabled, family, profile_mode, life_readable,
            default_runtime, default_permission_mode, builtin_key, builtin_hold_default,
            template_key, template_version, is_managed_cwd,
            created_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.path,
        isDefault,
        isBuiltin,
        family,
        profileMode,
        lifeReadable,
        input.defaultRuntime ?? null,
        input.defaultPermissionMode ?? null,
        input.builtinKey ?? null,
        input.builtinHoldDefault ? 1 : 0,
        templateKey,
        templateVersion,
        isManagedCwd,
        now,
        now,
      );
    if (isDefault) this.setDefaultWorkspace(id);
    return this.getWorkspace(id) as WorkspaceRow;
  }

  getWorkspace(id: string): WorkspaceRow | undefined {
    return this.db.prepare(`SELECT * FROM workspaces WHERE id = ?`).get(id) as unknown as WorkspaceRow | undefined;
  }

  getWorkspaceByBuiltinKey(key: string): WorkspaceRow | undefined {
    return this.db
      .prepare(`SELECT * FROM workspaces WHERE builtin_key = ?`)
      .get(key) as unknown as WorkspaceRow | undefined;
  }

  getWorkspaceByPath(realPath: string): WorkspaceRow | undefined {
    return this.db.prepare(`SELECT * FROM workspaces WHERE path = ?`).get(realPath) as unknown as WorkspaceRow | undefined;
  }

  listWorkspaces(): WorkspaceRow[] {
    return this.db
      .prepare(`SELECT * FROM workspaces ORDER BY is_default DESC, last_used_at DESC`)
      .all() as unknown as WorkspaceRow[];
  }

  /** Every workspace is user-visible now; the life workspace is no longer hidden. */
  listVisibleWorkspaces(): WorkspaceRow[] {
    return this.listWorkspaces();
  }

  getDefaultWorkspace(): WorkspaceRow | undefined {
    return this.db
      .prepare(`SELECT * FROM workspaces WHERE is_default = 1 AND enabled = 1 LIMIT 1`)
      .get() as unknown as WorkspaceRow | undefined;
  }

  setDefaultWorkspace(id: string): void {
    this.db.exec('BEGIN');
    try {
      this.db.prepare(`UPDATE workspaces SET is_default = 0`).run();
      this.db.prepare(`UPDATE workspaces SET is_default = 1 WHERE id = ?`).run(id);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  updateWorkspace(
    id: string,
    update: {
      name?: string;
      enabled?: boolean;
      defaultRuntime?: string | null;
      defaultPermissionMode?: string | null;
    },
  ): void {
    const current = this.getWorkspace(id);
    if (!current) return;
    if (update.name !== undefined) {
      this.db.prepare(`UPDATE workspaces SET name = ? WHERE id = ?`).run(update.name, id);
    }
    if (update.defaultRuntime !== undefined) {
      this.db.prepare(`UPDATE workspaces SET default_runtime = ? WHERE id = ?`).run(update.defaultRuntime, id);
    }
    if (update.defaultPermissionMode !== undefined) {
      this.db
        .prepare(`UPDATE workspaces SET default_permission_mode = ? WHERE id = ?`)
        .run(update.defaultPermissionMode, id);
    }
    if (update.enabled !== undefined) {
      this.db.prepare(`UPDATE workspaces SET enabled = ? WHERE id = ?`).run(update.enabled ? 1 : 0, id);
      if (!update.enabled && current.is_default === 1) {
        const next = this.pickDefaultWorkspace(id);
        if (next) this.setDefaultWorkspace(next.id);
      }
    }
  }

  updateWorkspaceMemory(
    id: string,
    update: { profileMode?: 'off' | 'portable' | 'full'; lifeReadable?: boolean },
  ): void {
    if (!this.getWorkspace(id)) return;
    if (update.profileMode !== undefined) {
      this.db.prepare(`UPDATE workspaces SET profile_mode = ? WHERE id = ?`).run(update.profileMode, id);
    }
    if (update.lifeReadable !== undefined) {
      this.db
        .prepare(`UPDATE workspaces SET life_readable = ? WHERE id = ?`)
        .run(update.lifeReadable ? 1 : 0, id);
    }
  }

  getMemorySettings(workspaceId: string): MemorySettingsRow | undefined {
    return this.db
      .prepare(`SELECT * FROM memory_settings WHERE workspace_id = ?`)
      .get(workspaceId) as unknown as MemorySettingsRow | undefined;
  }

  /**
   * Persist the row with fully-resolved effective values. Callers must merge
   * product defaults first (life on, dev off) so writing only
   * `injection_enabled` cannot silently disable a life workspace.
   */
  putMemorySettings(
    workspaceId: string,
    input: { enabled: boolean; injectionEnabled: boolean; providerOverride: string | null },
  ): MemorySettingsRow {
    this.db
      .prepare(
        `INSERT INTO memory_settings (workspace_id, enabled, injection_enabled, provider_override, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(workspace_id) DO UPDATE SET
           enabled = excluded.enabled,
           injection_enabled = excluded.injection_enabled,
           provider_override = excluded.provider_override,
           updated_at = excluded.updated_at`,
      )
      .run(
        workspaceId,
        input.enabled ? 1 : 0,
        input.injectionEnabled ? 1 : 0,
        input.providerOverride,
        Date.now(),
      );
    return this.getMemorySettings(workspaceId)!;
  }

  touchWorkspace(id: string): void {
    this.db.prepare(`UPDATE workspaces SET last_used_at = ? WHERE id = ?`).run(Date.now(), id);
  }

  setWorkspaceTemplate(id: string, templateKey: string | null, templateVersion: string | null): void {
    this.db
      .prepare(`UPDATE workspaces SET template_key = ?, template_version = ? WHERE id = ?`)
      .run(templateKey, templateVersion, id);
  }

  /**
   * Demote a retired singleton built-in space (whose definition was removed in
   * a newer daemon) into a normal user workspace so it can be deleted cleanly.
   */
  demoteRemovedBuiltinSpace(id: string): void {
    this.db
      .prepare(`UPDATE workspaces SET is_builtin = 0, builtin_key = NULL, builtin_hold_default = 0 WHERE id = ?`)
      .run(id);
  }

  deleteWorkspace(id: string): void {
    const workspace = this.getWorkspace(id);
    if (workspace?.builtin_key) throw new WorkspaceBuiltinLockedError(id);
    this.root.scheduledTasks.disableScheduledTasksForWorkspace(id, 'workspace_deleted');
    // Workspace deletion is a full cascade. Routes normally delete sessions
    // first, but callers such as migrations/tests may not; make the DB method
    // safe on its own instead of relying on every call site remembering the
    // multi-agent tables.
    for (const session of this.root.sessions.listAllSessions(id)) this.root.sessions.deleteSession(session.id);
    this.db
      .prepare(
        `DELETE FROM quick_prompts
         WHERE scope_type = 'agent'
           AND scope_id IN (SELECT id FROM agents WHERE workspace_id = ?)`,
      )
      .run(id);
    this.db.prepare(`DELETE FROM agents WHERE workspace_id = ?`).run(id);
    this.db.prepare(`DELETE FROM advisor_templates WHERE workspace_id = ?`).run(id);
    this.db.prepare(`DELETE FROM workspace_dirs WHERE workspace_id = ?`).run(id);
    this.db.prepare(`DELETE FROM workspace_shortcut_dirs WHERE workspace_id = ?`).run(id);
    this.db.prepare(`DELETE FROM memory_settings WHERE workspace_id = ?`).run(id);
    this.db.prepare(`DELETE FROM workspaces WHERE id = ?`).run(id);
  }

  // ---- workspace dirs (额外允许 agent 访问的目录, 工作区级) ----

  listWorkspaceDirs(workspaceId: string): string[] {
    const rows = this.db
      .prepare(`SELECT path FROM workspace_dirs WHERE workspace_id = ? ORDER BY created_at ASC, path ASC`)
      .all(workspaceId) as unknown as { path: string }[];
    return rows.map((r) => r.path);
  }

  /** All workspaces' extra dirs in one query, so the list endpoint avoids N+1. */
  listAllWorkspaceDirs(): Map<string, string[]> {
    const rows = this.db
      .prepare(`SELECT workspace_id, path FROM workspace_dirs ORDER BY created_at ASC, path ASC`)
      .all() as unknown as { workspace_id: string; path: string }[];
    const byWorkspace = new Map<string, string[]>();
    for (const row of rows) {
      const list = byWorkspace.get(row.workspace_id);
      if (list) list.push(row.path);
      else byWorkspace.set(row.workspace_id, [row.path]);
    }
    return byWorkspace;
  }

  addWorkspaceDir(workspaceId: string, dir: string): void {
    this.db
      .prepare(
        `INSERT INTO workspace_dirs (workspace_id, path, created_at) VALUES (?, ?, ?)
         ON CONFLICT(workspace_id, path) DO NOTHING`,
      )
      .run(workspaceId, dir, Date.now());
    // 授权之后，指向同一目录的浏览书签就多余了（tab 行上会重复出现两次）。
    // 反向（给已有的授权目录加书签）由路由拒掉；这里管的是「先有书签、后授权」。
    this.db.prepare(`DELETE FROM workspace_shortcut_dirs WHERE workspace_id = ? AND path = ?`).run(workspaceId, dir);
  }

  removeWorkspaceDir(workspaceId: string, dir: string): void {
    this.db.prepare(`DELETE FROM workspace_dirs WHERE workspace_id = ? AND path = ?`).run(workspaceId, dir);
  }

  // ---- workspace shortcut dirs (文件 Tab 的浏览书签, 不授权) ----

  listWorkspaceShortcuts(workspaceId: string): string[] {
    const rows = this.db
      .prepare(`SELECT path FROM workspace_shortcut_dirs WHERE workspace_id = ? ORDER BY created_at ASC, path ASC`)
      .all(workspaceId) as unknown as { path: string }[];
    return rows.map((r) => r.path);
  }

  /** All workspaces' shortcuts in one query, so the list endpoint avoids N+1. */
  listAllWorkspaceShortcuts(): Map<string, string[]> {
    const rows = this.db
      .prepare(`SELECT workspace_id, path FROM workspace_shortcut_dirs ORDER BY created_at ASC, path ASC`)
      .all() as unknown as { workspace_id: string; path: string }[];
    const byWorkspace = new Map<string, string[]>();
    for (const row of rows) {
      const list = byWorkspace.get(row.workspace_id);
      if (list) list.push(row.path);
      else byWorkspace.set(row.workspace_id, [row.path]);
    }
    return byWorkspace;
  }

  addWorkspaceShortcut(workspaceId: string, dir: string): void {
    this.db
      .prepare(
        `INSERT INTO workspace_shortcut_dirs (workspace_id, path, created_at) VALUES (?, ?, ?)
         ON CONFLICT(workspace_id, path) DO NOTHING`,
      )
      .run(workspaceId, dir, Date.now());
  }

  removeWorkspaceShortcut(workspaceId: string, dir: string): void {
    this.db.prepare(`DELETE FROM workspace_shortcut_dirs WHERE workspace_id = ? AND path = ?`).run(workspaceId, dir);
  }

  countSessionsByWorkspace(): Map<string, number> {
    const rows = this.db
      .prepare(
        `SELECT workspace_id, COUNT(*) AS count FROM sessions
         WHERE workspace_id IS NOT NULL AND kind = 'chat' GROUP BY workspace_id`,
      )
      .all() as unknown as { workspace_id: string; count: number }[];
    return new Map(rows.map((r) => [r.workspace_id, Number(r.count)]));
  }

  /** Scheduled-task counts per bound session, for the session list's task group. */
  countScheduledTasksBySession(): Map<string, number> {
    const rows = this.db
      .prepare(
        `SELECT session_id, COUNT(*) AS count FROM scheduled_tasks
         WHERE session_id IS NOT NULL GROUP BY session_id`,
      )
      .all() as unknown as { session_id: string; count: number }[];
    return new Map(rows.map((row) => [row.session_id, Number(row.count)]));
  }

  countScheduledTasksForSession(sessionId: string): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS count FROM scheduled_tasks WHERE session_id = ?`)
      .get(sessionId) as unknown as { count: number } | undefined;
    return Number(row?.count ?? 0);
  }

  /**
   * Create or adopt one managed built-in space row in SQLite.
   *
   * Idempotent: only touches its own row. Callers (`spaces/ensure.ts`) prepare
   * and validate `realPath` on disk before calling into the DB layer.
   */
  ensureBuiltinWorkspace(def: SpaceDefinition, opts: { realPath: string }): WorkspaceRow {
    let workspace = this.getWorkspaceByBuiltinKey(def.key);
    if (!workspace && def.key === LIFE_SPACE_KEY) {
      workspace = this.db
        .prepare(`SELECT * FROM workspaces WHERE family = 'life' ORDER BY created_at ASC LIMIT 1`)
        .get() as unknown as WorkspaceRow | undefined;
    }
    // Re-adopt a temporarily demoted singleton space by its fixed runtime path
    // instead of failing on `UNIQUE(path)` when its definition returns.
    if (!workspace) {
      workspace = this.getWorkspaceByPath(opts.realPath);
    }

    if (!workspace) {
      return this.createWorkspace({
        name: def.name,
        path: opts.realPath,
        isBuiltin: true,
        builtinKey: def.key,
        builtinHoldDefault: def.holdDefault,
        templateKey: def.key,
        templateVersion: def.version,
        family: def.family,
        profileMode: def.family === 'life' ? 'portable' : undefined,
      });
    }

    const legacyNames = def.legacyNames ?? [];
    // Never overwrite a name the user chose; only migrate well-known legacy
    // defaults (life used to be called 生活).
    const nextName = legacyNames.includes(workspace.name) || !workspace.name ? def.name : workspace.name;
    this.db
      .prepare(
        `UPDATE workspaces
           SET is_builtin = 1, builtin_key = ?, builtin_hold_default = ?,
               template_key = ?, template_version = ?, path = ?, name = ?
         WHERE id = ?`,
      )
      .run(def.key, def.holdDefault ? 1 : 0, def.key, def.version, opts.realPath, nextName, workspace.id);
    return this.getWorkspace(workspace.id) as WorkspaceRow;
  }

  /**
   * Single-space helper used by tests and legacy callers: ensures the life
   * definition under `dataDir`. The runtime home is always
   * `<dataDir>/spaces/life/workspace` — the argument is not the workspace path.
   */
  ensureLifeWorkspace(dataDir: string): { workspace: WorkspaceRow } {
    const resolvedDataDir = path.resolve(dataDir);
    const cwd = path.resolve(resolvedDataDir, LIFE_DEFINITION.cwd.path);
    fs.mkdirSync(cwd, { recursive: true });
    const realPath = fs.realpathSync(cwd);
    return { workspace: this.ensureBuiltinWorkspace(LIFE_DEFINITION, { realPath }) };
  }
}
