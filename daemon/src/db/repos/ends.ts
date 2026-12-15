import { randomUUID } from 'node:crypto';

import fs from 'node:fs';
import path from 'node:path';import type { DatabaseSync } from 'node:sqlite';
import { LIFE_DEFINITION, LIFE_SPACE_KEY, type SpaceDefinition } from '../../types/spaces.js';
import type { Db } from '../db.js';
import type { EndRow, WorkspaceRow } from '../rows/index.js';
import { DbRepo } from './base.js';

export class EndRepo extends DbRepo {
  constructor(
    readonly root: Db,
    db: DatabaseSync,
  ) {
    super(db);
  }

  // ---- ends (P0: table + constraints; CRUD UI comes with S2/S3) ----

  createEnd(input: {
    id?: string;
    workspaceId: string;
    family: 'dev' | 'life';
    kind: string;
    name: string;
    status?: string;
  }): EndRow {
    const id = input.id ?? randomUUID();
    const now = Date.now();
    // The family guard trigger raises on a mismatch, so a dev workspace cannot
    // hold a life end (and vice versa) even from a raw DB write.
    this.db
      .prepare(
        `INSERT INTO ends (id, workspace_id, family, kind, name, status, created_at, archived_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(id, input.workspaceId, input.family, input.kind, input.name, input.status ?? 'draft', now);
    return this.getEnd(id) as EndRow;
  }

  getEnd(id: string): EndRow | undefined {
    return this.db.prepare(`SELECT * FROM ends WHERE id = ?`).get(id) as unknown as EndRow | undefined;
  }

  listEnds(workspaceId: string): EndRow[] {
    return this.db
      .prepare(`SELECT * FROM ends WHERE workspace_id = ? ORDER BY created_at ASC`)
      .all(workspaceId) as unknown as EndRow[];
  }

  /** Sessions belong to the workspace, not the end: deleting an end only clears
   * their main-end hint. Memory rows keep the historical end id as a label. */
  deleteEnd(id: string): boolean {
    this.db.prepare(`UPDATE sessions SET end_id = NULL WHERE end_id = ?`).run(id);
    this.db.prepare(`DELETE FROM session_ends WHERE end_id = ?`).run(id);
    this.db.prepare(`DELETE FROM end_roots WHERE end_id = ?`).run(id);
    const result = this.db.prepare(`DELETE FROM ends WHERE id = ?`).run(id);
    return result.changes > 0;
  }

  removeEndRoot(endId: string, path: string): boolean {
    const result = this.db
      .prepare(`DELETE FROM end_roots WHERE end_id = ? AND path = ?`)
      .run(endId, path);
    return result.changes > 0;
  }

  updateEnd(
    id: string,
    input: { name?: string; summary?: string; notes?: string },
  ): EndRow | undefined {
    const current = this.getEnd(id);
    if (!current) return undefined;
    this.db
      .prepare(`UPDATE ends SET name = ?, summary = ?, notes = ? WHERE id = ?`)
      .run(
        input.name ?? current.name,
        input.summary ?? current.summary,
        input.notes ?? current.notes,
        id,
      );
    return this.getEnd(id);
  }

  // ---- session ends (multi-end sessions) ----

  listSessionEnds(sessionId: string): Array<{ end_id: string; role: string; added_at: number }> {
    return this.db
      .prepare(
        `SELECT end_id, role, added_at FROM session_ends WHERE session_id = ? ORDER BY added_at ASC`,
      )
      .all(sessionId) as unknown as Array<{ end_id: string; role: string; added_at: number }>;
  }

  /** Replace the session's narrowing list; empty = default (all workspace ends). */
  replaceSessionEnds(sessionId: string, endIds: readonly string[]): void {
    this.db.prepare(`DELETE FROM session_ends WHERE session_id = ?`).run(sessionId);
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO session_ends (session_id, end_id, role, added_at) VALUES (?, ?, 'active', ?)`,
    );
    const now = Date.now();
    for (const endId of endIds) insert.run(sessionId, endId, now);
  }

  clearSessionEnds(sessionId: string): void {
    this.db.prepare(`DELETE FROM session_ends WHERE session_id = ?`).run(sessionId);
  }

  setEndStatus(id: string, status: string): EndRow | undefined {
    this.db
      .prepare(`UPDATE ends SET status = ?, archived_at = ? WHERE id = ?`)
      .run(status, status === 'archived' || status === 'deleted' ? Date.now() : null, id);
    return this.getEnd(id);
  }

  listEndRoots(endId: string): string[] {
    const rows = this.db
      .prepare(`SELECT path FROM end_roots WHERE end_id = ? ORDER BY path ASC`)
      .all(endId) as Array<{ path: string }>;
    return rows.map((row) => row.path);
  }

  addEndRoot(endId: string, path: string): void {
    this.db
      .prepare(`INSERT OR IGNORE INTO end_roots (end_id, path) VALUES (?, ?)`)
      .run(endId, path);
  }

  /**
   * Create or adopt one managed built-in space.
   *
   * Idempotent: it only touches its own row. The life space is adopted from an
   * existing `family='life'` row when no `builtin_key` exists yet, so old
   * databases need no separate migration. `is_builtin` is written as a
   * compatibility mirror for old clients; `builtin_key` is the source of truth.
   *
   * `spaces/ensure.ts` owns the multi-definition loop and failure isolation;
   * this method is the single-row primitive it (and the life wrapper) share.
   */
  ensureBuiltinWorkspace(
    def: SpaceDefinition,
    opts: { dataDir: string },
  ): { workspace: WorkspaceRow; end: EndRow | null } {
    const cwd = path.resolve(opts.dataDir, def.cwd.path);
    fs.mkdirSync(cwd, { recursive: true });
    const realPath = fs.realpathSync(cwd);
    const baseDir = path.join(opts.dataDir, 'spaces', def.key);
    fs.mkdirSync(baseDir, { recursive: true });
    const base = fs.realpathSync(baseDir);
    const relative = path.relative(base, realPath);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error(`space "${def.key}" cwd escapes its runtime home: ${realPath}`);
    }

    let workspace = this.root.workspaces.getWorkspaceByBuiltinKey(def.key);
    if (!workspace && def.key === LIFE_SPACE_KEY) {
      workspace = this.db
        .prepare(`SELECT * FROM workspaces WHERE family = 'life' ORDER BY created_at ASC LIMIT 1`)
        .get() as unknown as WorkspaceRow | undefined;
    }

    if (!workspace) {
      workspace = this.root.workspaces.createWorkspace({
        name: def.name,
        path: realPath,
        isBuiltin: true,
        builtinKey: def.key,
        builtinHoldDefault: def.holdDefault,
        family: def.family,
        profileMode: def.family === 'life' ? 'portable' : undefined,
      });
    } else {
      const legacyNames = def.legacyNames ?? [];
      // Never overwrite a name the user chose; only migrate well-known legacy
      // defaults (life used to be called 生活).
      const nextName = legacyNames.includes(workspace.name) || !workspace.name ? def.name : workspace.name;
      this.db
        .prepare(
          `UPDATE workspaces
             SET is_builtin = 1, builtin_key = ?, builtin_hold_default = ?, path = ?, name = ?
           WHERE id = ?`,
        )
        .run(
          def.key,
          def.holdDefault ? 1 : 0,
          realPath,
          nextName,
          workspace.id,
        );
      workspace = this.root.workspaces.getWorkspace(workspace.id) as WorkspaceRow;
    }

    let end: EndRow | null = null;
    if (def.end) {
      end =
        (this.db
          .prepare(`SELECT * FROM ends WHERE workspace_id = ? AND family = ? LIMIT 1`)
          .get(workspace.id, def.family) as unknown as EndRow | undefined) ?? null;
      if (!end) {
        end = this.createEnd({
          workspaceId: workspace.id,
          family: def.family,
          kind: def.end.kind,
          name: def.end.name,
          status: def.end.status,
        });
      } else if (end.status !== 'active' || !end.name || end.name === '生活') {
        this.db
          .prepare(`UPDATE ends SET status = 'active', archived_at = NULL, name = ? WHERE id = ?`)
          .run(!end.name || end.name === '生活' ? def.end.name : end.name, end.id);
        end = this.getEnd(end.id) as EndRow;
      }
    }
    return { workspace, end };
  }

  /**
   * Single-space helper used by tests and legacy callers: ensures the life
   * definition under `dataDir`. The runtime home is always
   * `<dataDir>/spaces/life/workspace` — the argument is not the workspace path.
   */
  ensureLifeWorkspace(dataDir: string): { workspace: WorkspaceRow; end: EndRow } {
    const result = this.ensureBuiltinWorkspace(LIFE_DEFINITION, {
      dataDir: path.resolve(dataDir),
    });
    return { workspace: result.workspace, end: result.end! };
  }
}
