import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Express } from 'express';
import { pruneAgentPathsAfterDirRemoved } from '../agents/index.js';
import type { AppContext } from '../app/context.js';
import { WorkspaceBuiltinLockedError, type WorkspaceRow } from '../db/db.js';
import { canonicalizeExistingDirectory, existingDirs, WorkspaceValidationError } from '../workspaces/workspace-service.js';
import {
  readWorkspaceInstructionFiles,
  readWorkspaceInstructions,
  writeWorkspaceInstructions,
} from '../workspaces/instructions.js';
import { scaffoldWorkspaceKnowledge } from '../knowledge/scaffold.js';
import { destroySession } from '../runs/session-destroy.js';
import { isProductPermissionMode } from '../permissions/permission-mode.js';
import {
  resolveEffectivePermissionMode,
  resolveEffectiveStoredPermissionMode,
} from '../permissions/security-profile.js';
import { applyWorkspaceTemplate, unbindWorkspaceTemplate } from '../spaces/apply.js';
import { isBuiltinSpace, workspaceSpaceKey } from '../spaces/identity.js';
import { hasRealRepoInstructions, isGeneratedSpaceInstructionStub } from '../spaces/seed.js';
import { syncTemplateSkills } from '../skills/apply.js';
import { log } from '../platform/log.js';

function syncManagedWorkspaceTemplateSkills(ctx: AppContext, workspace: WorkspaceRow): void {
  if (workspace.is_managed_cwd !== 1 || !ctx.spaces) return;
  try {
    syncTemplateSkills({
      workspacePath: workspace.path,
      templateSkillsDir: ctx.spaces.skillsDirFor(workspaceSpaceKey(workspace)),
      knownTemplateRoots: ctx.spaces.allSkillsDirs(),
      homes: ctx.config.runtimeHomes,
    });
  } catch (err) {
    log.warn(`failed to sync template skills for managed workspace ${workspace.id}: ${String(err)}`);
  }
}

function workspaceDto(
  w: WorkspaceRow,
  ctx: AppContext,
  sessionCount = 0,
  dirs: string[] = [],
  shortcutDirs: string[] = [],
) {
  const templateKey = workspaceSpaceKey(w);
  return {
    id: w.id,
    name: w.name,
    path: w.path,
    dirs,
    shortcutDirs,
    isDefault: w.is_default === 1,
    isBuiltin: isBuiltinSpace(w),
    builtinKey: w.builtin_key ?? null,
    templateKey,
    templateVersion: w.template_version ?? null,
    managedCwd: w.is_managed_cwd === 1,
    templateMeta: ctx.spaces?.toWorkspaceTemplateMeta(templateKey) ?? null,
    family: w.family === 'life' ? 'life' : 'dev',
    profileMode: w.profile_mode,
    lifeReadable: w.life_readable === 1,
    defaultRuntime: w.default_runtime ?? null,
    defaultPermissionMode: w.default_permission_mode
      ? resolveEffectiveStoredPermissionMode(w.default_permission_mode, ctx.builtinConfig)
      : null,
    enabled: w.enabled === 1,
    sessionCount,
    createdAt: w.created_at,
    lastUsedAt: w.last_used_at,
  };
}

function sendValidationError(res: import('express').Response, err: unknown): void {
  if (err instanceof WorkspaceValidationError) {
    res.status(400).json({ error: err.message, code: err.code });
    return;
  }
  res.status(500).json({ error: err instanceof Error ? err.message : String(err), code: 'internal_error' });
}

export function registerWorkspaceRoutes(app: Express, ctx: AppContext): void {
  app.get('/api/space-templates', (_req, res) => {
    const definitions = ctx.spaces?.list() ?? [];
    res.json({
      templates: definitions.map((def) => ctx.spaces!.toTemplateDto(def)),
    });
  });

  app.get('/api/workspaces', (_req, res) => {
    const counts = ctx.db.workspaces.countSessionsByWorkspace();
    const dirsByWorkspace = ctx.db.workspaces.listAllWorkspaceDirs();
    const shortcutsByWorkspace = ctx.db.workspaces.listAllWorkspaceShortcuts();
    res.json({
      workspaces: ctx.db
        .workspaces.listVisibleWorkspaces()
        .map((w) =>
          workspaceDto(
            w,
            ctx,
            counts.get(w.id) ?? 0,
            dirsByWorkspace.get(w.id) ?? [],
            shortcutsByWorkspace.get(w.id) ?? [],
          ),
        ),
    });
  });

  app.post('/api/workspaces', (req, res) => {
    const body = (req.body ?? {}) as {
      name?: unknown;
      path?: unknown;
      managedCwd?: unknown;
      templateKey?: unknown;
      dirs?: unknown;
    };
    const managedCwd = body.managedCwd === true;
    const rawPath = typeof body.path === 'string' ? body.path.trim() : '';
    if (!managedCwd && !rawPath) {
      res.status(400).json({ error: 'path is required unless managedCwd is true', code: 'bad_request' });
      return;
    }
    const rawTemplateKey =
      typeof body.templateKey === 'string' && body.templateKey.trim()
        ? body.templateKey.trim()
        : null;
    const templateDef = rawTemplateKey ? ctx.spaces?.get(rawTemplateKey) : undefined;
    if (rawTemplateKey && (!templateDef || templateDef.mode !== 'reusable')) {
      res.status(400).json({
        error: `unknown or non-reusable space template: ${rawTemplateKey}`,
        code: 'template_not_found',
      });
      return;
    }

    try {
      const requestedDirs: string[] = [];
      if (body.dirs !== undefined) {
        if (!Array.isArray(body.dirs) || !body.dirs.every((item) => typeof item === 'string')) {
          res.status(400).json({ error: 'dirs must be an array of directory paths', code: 'bad_request' });
          return;
        }
        for (const item of body.dirs) {
          const trimmed = (item as string).trim();
          if (!trimmed) continue;
          const real = canonicalizeExistingDirectory(trimmed);
          if (!requestedDirs.includes(real)) requestedDirs.push(real);
        }
      }

      const workspaceId = randomUUID();
      let realPath: string;
      if (managedCwd) {
        // Keep managed container cwds outside `<dataDir>/workspaces/<id>` (the
        // knowledge root) so deleting a workspace never deletes code written
        // inside its managed cwd and knowledge scans never walk user repos.
        const managedDir = path.join(ctx.config.dataDir, 'managed', workspaceId);
        fs.mkdirSync(managedDir, { recursive: true });
        realPath = fs.realpathSync(managedDir);
      } else {
        realPath = canonicalizeExistingDirectory(rawPath);
      }

      const workspaces = ctx.db.workspaces.listWorkspaces();
      const duplicate = workspaces.find((w) => w.path === realPath);
      if (duplicate) {
        res.status(409).json({
          error: 'workspace already exists',
          code: 'workspace_exists',
          workspace: workspaceDto(duplicate, ctx),
        });
        return;
      }
      const fallbackName = managedCwd
        ? (templateDef?.name ?? '多仓库工作区')
        : path.basename(realPath) || realPath;
      const name =
        typeof body.name === 'string' && body.name.trim()
          ? body.name.trim().slice(0, 80)
          : fallbackName;
      // The first real workspace becomes the default. Built-in spaces are the
      // fallback before that, unless the current default explicitly holds it.
      const hasUserWorkspace = workspaces.some((w) => w.builtin_key == null && w.enabled === 1);
      const currentDefault = ctx.db.workspaces.getDefaultWorkspace();
      const heldDefault =
        currentDefault?.builtin_key != null && currentDefault.builtin_hold_default === 1;
      let created = ctx.db.workspaces.createWorkspace({
        id: workspaceId,
        name,
        path: realPath,
        isDefault: !hasUserWorkspace && !heldDefault,
        family: templateDef?.family ?? 'dev',
        managedCwd,
      });
      for (const extraDir of requestedDirs) {
        if (extraDir !== realPath) {
          ctx.db.workspaces.addWorkspaceDir(created.id, extraDir);
        }
      }
      ctx.db.misc.audit(
        'create_workspace',
        JSON.stringify({
          id: created.id,
          path: created.path,
          managedCwd,
          ...(templateDef ? { templateKey: templateDef.key } : {}),
        }),
      );

      let seededDocs: string[] = [];
      let seededBots: string[] = [];
      if (templateDef) {
        const applied = applyWorkspaceTemplate({
          db: ctx.db,
          knowledge: ctx.knowledge,
          registry: ctx.registry,
          definition: templateDef,
          workspace: created,
        });
        created = applied.workspace;
        seededDocs = applied.seededDocs;
        seededBots = applied.seededBots;
        syncManagedWorkspaceTemplateSkills(ctx, created);
      } else if (managedCwd || !hasRealRepoInstructions(created.path)) {
        // Universal docs (description / hard rules / knowledge) start as editable
        // placeholders; skip when the repo already has a real CLAUDE.md/AGENTS.md.
        scaffoldWorkspaceKnowledge(ctx.knowledge, created.id);
      }

      const dirs = ctx.db.workspaces.listWorkspaceDirs(created.id);
      res.status(201).json({
        ok: true,
        workspace: workspaceDto(created, ctx, 0, dirs),
        ...(templateDef ? { seededDocs, seededBots } : {}),
      });
    } catch (err) {
      sendValidationError(res, err);
    }
  });

  app.put('/api/workspaces/:id/template', (req, res) => {
    const workspace = ctx.db.workspaces.getWorkspace(req.params.id);
    if (!workspace) {
      res.status(404).json({ error: 'workspace not found', code: 'workspace_not_found' });
      return;
    }
    if (isBuiltinSpace(workspace)) {
      res.status(409).json({
        error: 'singleton built-in space template cannot be changed',
        code: 'workspace_is_builtin',
      });
      return;
    }
    const body = (req.body ?? {}) as { templateKey?: unknown };
    const rawKey = body.templateKey;
    if (rawKey !== null && (typeof rawKey !== 'string' || !rawKey.trim())) {
      res.status(400).json({ error: 'templateKey must be a non-empty string or null', code: 'bad_request' });
      return;
    }

    const counts = ctx.db.workspaces.countSessionsByWorkspace();
    if (rawKey === null) {
      const updated = unbindWorkspaceTemplate(ctx.db, workspace);
      syncManagedWorkspaceTemplateSkills(ctx, updated);
      ctx.db.misc.audit('unbind_workspace_template', JSON.stringify({ id: workspace.id }));
      res.json({
        ok: true,
        workspace: workspaceDto(
          updated,
          ctx,
          counts.get(updated.id) ?? 0,
          ctx.db.workspaces.listWorkspaceDirs(updated.id),
          ctx.db.workspaces.listWorkspaceShortcuts(updated.id),
        ),
        seededDocs: [],
        seededBots: [],
      });
      return;
    }

    const key = rawKey.trim();
    const definition = ctx.spaces?.get(key);
    if (!definition || definition.mode !== 'reusable') {
      res.status(404).json({ error: `space template not found: ${key}`, code: 'template_not_found' });
      return;
    }

    const applied = applyWorkspaceTemplate({
      db: ctx.db,
      knowledge: ctx.knowledge,
      registry: ctx.registry,
      definition,
      workspace,
    });
    syncManagedWorkspaceTemplateSkills(ctx, applied.workspace);
    ctx.db.misc.audit(
      'apply_workspace_template',
      JSON.stringify({
        id: workspace.id,
        templateKey: definition.key,
        seededDocs: applied.seededDocs.length,
        seededBots: applied.seededBots.length,
      }),
    );
    res.json({
      ok: true,
      workspace: workspaceDto(
        applied.workspace,
        ctx,
        counts.get(applied.workspace.id) ?? 0,
        ctx.db.workspaces.listWorkspaceDirs(applied.workspace.id),
        ctx.db.workspaces.listWorkspaceShortcuts(applied.workspace.id),
      ),
      seededDocs: applied.seededDocs,
      seededBots: applied.seededBots,
    });
  });

  app.post('/api/workspaces/:id/template/reset', (req, res) => {
    const workspace = ctx.db.workspaces.getWorkspace(req.params.id);
    if (!workspace) {
      res.status(404).json({ error: 'workspace not found', code: 'workspace_not_found' });
      return;
    }
    const templateKey = workspaceSpaceKey(workspace);
    const definition = ctx.spaces?.get(templateKey);
    if (!definition) {
      res.status(409).json({
        error: 'workspace is not bound to an installed space template',
        code: 'template_not_bound',
      });
      return;
    }
    const body = (req.body ?? {}) as { docs?: unknown; bots?: unknown };
    const resetDocs = body.docs !== false;
    const resetBots = body.bots !== false;
    const applied = applyWorkspaceTemplate({
      db: ctx.db,
      knowledge: ctx.knowledge,
      registry: ctx.registry,
      definition,
      workspace,
      seedDocs: resetDocs,
      overwriteDocs: resetDocs,
      seedBots: resetBots,
      restoreMissingBots: resetBots,
    });
    syncManagedWorkspaceTemplateSkills(ctx, applied.workspace);
    ctx.db.misc.audit(
      'reset_workspace_template',
      JSON.stringify({
        id: workspace.id,
        templateKey: definition.key,
        docs: resetDocs,
        bots: resetBots,
      }),
    );
    const counts = ctx.db.workspaces.countSessionsByWorkspace();
    res.json({
      ok: true,
      workspace: workspaceDto(
        applied.workspace,
        ctx,
        counts.get(applied.workspace.id) ?? 0,
        ctx.db.workspaces.listWorkspaceDirs(applied.workspace.id),
        ctx.db.workspaces.listWorkspaceShortcuts(applied.workspace.id),
      ),
      restoredDocs: applied.seededDocs,
      restoredBots: applied.seededBots,
    });
  });

  app.patch('/api/workspaces/:id', (req, res) => {
    const workspace = ctx.db.workspaces.getWorkspace(req.params.id);
    if (!workspace) {
      res.status(404).json({ error: 'workspace not found', code: 'workspace_not_found' });
      return;
    }
    const body = (req.body ?? {}) as {
      name?: unknown;
      isDefault?: unknown;
      enabled?: unknown;
      defaultRuntime?: unknown;
      defaultPermissionMode?: unknown;
      path?: unknown;
    };
    if (body.path !== undefined) {
      res.status(409).json({
        error: 'workspace primary directory is fixed; add another directory instead',
        code: 'workspace_path_locked',
      });
      return;
    }
    const update: {
      name?: string;
      enabled?: boolean;
      defaultRuntime?: string | null;
      defaultPermissionMode?: string | null;
    } = {};
    if (body.name !== undefined) {
      if (typeof body.name !== 'string' || !body.name.trim()) {
        res.status(400).json({ error: 'name must be a non-empty string', code: 'bad_request' });
        return;
      }
      update.name = body.name.trim().slice(0, 80);
    }
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== 'boolean') {
        res.status(400).json({ error: 'enabled must be boolean', code: 'bad_request' });
        return;
      }
      update.enabled = body.enabled;
    }
    if (body.defaultRuntime !== undefined) {
      if (body.defaultRuntime === null || body.defaultRuntime === '') {
        update.defaultRuntime = null;
      } else if (
        typeof body.defaultRuntime === 'string' &&
        ctx.registry.list().some((runtime) => runtime.id === body.defaultRuntime)
      ) {
        update.defaultRuntime = body.defaultRuntime;
      } else {
        res.status(400).json({ error: 'defaultRuntime is not a registered runtime', code: 'bad_request' });
        return;
      }
    }
    if (body.defaultPermissionMode !== undefined) {
      if (body.defaultPermissionMode === null || body.defaultPermissionMode === '') {
        update.defaultPermissionMode = null;
      } else if (isProductPermissionMode(body.defaultPermissionMode)) {
        update.defaultPermissionMode = resolveEffectivePermissionMode(
          body.defaultPermissionMode,
          ctx.builtinConfig,
        );
      } else {
        res.status(400).json({
          error: 'defaultPermissionMode must be ask, acceptEdits or bypass',
          code: 'bad_request',
        });
        return;
      }
    }
    if (body.isDefault !== undefined) {
      if (typeof body.isDefault !== 'boolean') {
        res.status(400).json({ error: 'isDefault must be boolean', code: 'bad_request' });
        return;
      }
      if (body.isDefault && body.enabled === false) {
        res.status(409).json({ error: 'default workspace cannot be disabled in the same request', code: 'workspace_disabled' });
        return;
      }
      if (body.isDefault) {
        if (workspace.enabled !== 1) {
          res.status(409).json({ error: 'disabled workspace cannot be default', code: 'workspace_disabled' });
          return;
        }
        ctx.db.workspaces.setDefaultWorkspace(workspace.id);
      }
    }

    ctx.db.workspaces.updateWorkspace(workspace.id, update);
    ctx.db.misc.audit('update_workspace', JSON.stringify({ id: workspace.id, update }));
    const updated = ctx.db.workspaces.getWorkspace(workspace.id) as WorkspaceRow;
    const counts = ctx.db.workspaces.countSessionsByWorkspace();
    res.json({
      ok: true,
      workspace: workspaceDto(
        updated,
        ctx,
        counts.get(updated.id) ?? 0,
        ctx.db.workspaces.listWorkspaceDirs(updated.id),
        ctx.db.workspaces.listWorkspaceShortcuts(updated.id),
      ),
    });
  });

  // Extra dirs granted to a workspace. Written either here by the user or by
  // the Read/Grep approval path (routes/permissions.ts) — same store, so a dir
  // approved from a chat shows up in the management page and vice versa.
  app.post('/api/workspaces/:id/dirs', (req, res) => {
    const workspace = ctx.db.workspaces.getWorkspace(req.params.id);
    if (!workspace) {
      res.status(404).json({ error: 'workspace not found', code: 'workspace_not_found' });
      return;
    }
    const body = (req.body ?? {}) as { path?: unknown };
    const rawPath = typeof body.path === 'string' ? body.path.trim() : '';
    if (!rawPath) {
      res.status(400).json({ error: 'path is required', code: 'bad_request' });
      return;
    }
    try {
      const realPath = canonicalizeExistingDirectory(rawPath);
      if (realPath === workspace.path) {
        res.status(400).json({ error: 'path is already the workspace primary dir', code: 'primary_dir' });
        return;
      }
      if (ctx.db.workspaces.listWorkspaceDirs(workspace.id).includes(realPath)) {
        res.status(409).json({ error: 'dir already granted', code: 'dir_exists' });
        return;
      }
      ctx.db.workspaces.addWorkspaceDir(workspace.id, realPath);
      ctx.db.misc.audit('add_workspace_dir', JSON.stringify({ workspaceId: workspace.id, path: realPath, via: 'client' }));
      res.status(201).json({ ok: true, dirs: ctx.db.workspaces.listWorkspaceDirs(workspace.id) });
    } catch (err) {
      sendValidationError(res, err);
    }
  });

  app.delete('/api/workspaces/:id/dirs', (req, res) => {
    const workspace = ctx.db.workspaces.getWorkspace(req.params.id);
    if (!workspace) {
      res.status(404).json({ error: 'workspace not found', code: 'workspace_not_found' });
      return;
    }
    const body = (req.body ?? {}) as { path?: unknown };
    const rawPath = typeof body.path === 'string' ? body.path.trim() : '';
    if (!rawPath) {
      res.status(400).json({ error: 'path is required', code: 'bad_request' });
      return;
    }
    // Match however the stored entry is spelled: canonicalize when the dir still
    // exists, else fall back to the resolved form so an already-deleted dir can
    // still be cleaned out of the list.
    const stored = existingDirs([rawPath])[0] ?? path.resolve(rawPath);
    ctx.db.workspaces.removeWorkspaceDir(workspace.id, stored);
    pruneAgentPathsAfterDirRemoved(ctx.db, workspace, stored);
    ctx.db.misc.audit('remove_workspace_dir', JSON.stringify({ workspaceId: workspace.id, path: stored }));
    res.json({ ok: true, dirs: ctx.db.workspaces.listWorkspaceDirs(workspace.id) });
  });

  // 浏览快捷方式：文件 Tab 的书签。**不授予 agent 任何权限**，只多一个可切换的 tab，
  // 所以校验比 dirs 宽松（不看是否与授权目录重叠，只看「不是重复的 tab」）。
  app.post('/api/workspaces/:id/shortcuts', (req, res) => {
    const workspace = ctx.db.workspaces.getWorkspace(req.params.id);
    if (!workspace) {
      res.status(404).json({ error: 'workspace not found', code: 'workspace_not_found' });
      return;
    }
    const body = (req.body ?? {}) as { path?: unknown };
    const rawPath = typeof body.path === 'string' ? body.path.trim() : '';
    if (!rawPath) {
      res.status(400).json({ error: 'path is required', code: 'bad_request' });
      return;
    }
    try {
      const realPath = canonicalizeExistingDirectory(rawPath);
      // 去重：已经在 tab 行上的目录（主目录、附加目录、已有快捷方式）不再加一次。
      const existing = [workspace.path, ...ctx.db.workspaces.listWorkspaceDirs(workspace.id), ...ctx.db.workspaces.listWorkspaceShortcuts(workspace.id)];
      if (existing.includes(realPath)) {
        res.status(409).json({ error: 'already a tab of this workspace', code: 'shortcut_exists' });
        return;
      }
      ctx.db.workspaces.addWorkspaceShortcut(workspace.id, realPath);
      ctx.db.misc.audit('add_workspace_shortcut', JSON.stringify({ workspaceId: workspace.id, path: realPath }));
      res.status(201).json({ ok: true, shortcutDirs: ctx.db.workspaces.listWorkspaceShortcuts(workspace.id) });
    } catch (err) {
      sendValidationError(res, err);
    }
  });

  app.delete('/api/workspaces/:id/shortcuts', (req, res) => {
    const workspace = ctx.db.workspaces.getWorkspace(req.params.id);
    if (!workspace) {
      res.status(404).json({ error: 'workspace not found', code: 'workspace_not_found' });
      return;
    }
    const body = (req.body ?? {}) as { path?: unknown };
    const rawPath = typeof body.path === 'string' ? body.path.trim() : '';
    if (!rawPath) {
      res.status(400).json({ error: 'path is required', code: 'bad_request' });
      return;
    }
    const stored = existingDirs([rawPath])[0] ?? path.resolve(rawPath);
    ctx.db.workspaces.removeWorkspaceShortcut(workspace.id, stored);
    ctx.db.misc.audit('remove_workspace_shortcut', JSON.stringify({ workspaceId: workspace.id, path: stored }));
    res.json({ ok: true, shortcutDirs: ctx.db.workspaces.listWorkspaceShortcuts(workspace.id) });
  });

  app.get('/api/workspaces/:id/instructions', (req, res) => {
    const workspace = ctx.db.workspaces.getWorkspace(req.params.id);
    if (!workspace) {
      res.status(404).json({ error: 'workspace not found', code: 'workspace_not_found' });
      return;
    }
    try {
      const current = readWorkspaceInstructions(workspace.path);
      const hasRealRepo = hasRealRepoInstructions(workspace.path);
      // For managed built-in spaces and multi-repo containers, the seeded
      // CLAUDE.md/AGENTS.md is just a pointer stub to WORKSPACE.md. Surface the
      // actual WORKSPACE.md so users edit the real space description in-place.
      if ((isBuiltinSpace(workspace) || workspace.is_managed_cwd === 1) && ctx.knowledge && !hasRealRepo) {
        const wsDoc = path.join(ctx.knowledge.root(workspace.id), 'WORKSPACE.md');
        if (fs.existsSync(wsDoc)) {
          const stat = fs.statSync(wsDoc);
          res.json({
            files: current.files,
            source: current.source ?? 'CLAUDE.md',
            content: fs.readFileSync(wsDoc, 'utf8'),
            updatedAt: Math.round(stat.mtimeMs),
            diverged: false,
            backing: 'workspace_doc',
          });
          return;
        }
        res.json({
          files: current.files,
          source: null,
          content: '',
          updatedAt: null,
          diverged: false,
          backing: 'workspace_doc',
        });
        return;
      }
      // If CLAUDE.md is still a generated stub while AGENTS.md has real content,
      // prefer the real file instead of surfacing the stub text.
      if (hasRealRepo && isGeneratedSpaceInstructionStub(current.content)) {
        const realFile = readWorkspaceInstructionFiles(workspace.path).find(
          (item) => item.content.trim().length > 0 && !isGeneratedSpaceInstructionStub(item.content),
        );
        if (realFile) {
          res.json({
            ...current,
            source: realFile.name,
            content: realFile.content,
            updatedAt: realFile.updatedAt,
            backing: 'repo',
          });
          return;
        }
      }
      res.json({ ...current, backing: 'repo' });
    } catch (err) {
      sendValidationError(res, err);
    }
  });

  app.put('/api/workspaces/:id/instructions', (req, res) => {
    const workspace = ctx.db.workspaces.getWorkspace(req.params.id);
    if (!workspace) {
      res.status(404).json({ error: 'workspace not found', code: 'workspace_not_found' });
      return;
    }
    const body = (req.body ?? {}) as { content?: unknown };
    try {
      // Keep WORKSPACE.md as the single source of truth for managed/built-in
      // spaces whose CLAUDE.md/AGENTS.md are auto-generated pointer stubs.
      if ((isBuiltinSpace(workspace) || workspace.is_managed_cwd === 1) && ctx.knowledge) {
        const current = readWorkspaceInstructions(workspace.path);
        if (!hasRealRepoInstructions(workspace.path)) {
          if (typeof body.content !== 'string') {
            throw new WorkspaceValidationError('content must be a string', 'invalid_content');
          }
          const root = ctx.knowledge.root(workspace.id);
          fs.mkdirSync(root, { recursive: true });
          const wsDoc = path.join(root, 'WORKSPACE.md');
          fs.writeFileSync(wsDoc, body.content, 'utf8');
          ctx.knowledge.markAuthority(workspace.id, ['WORKSPACE.md'], 'curated');
          const stat = fs.statSync(wsDoc);
          ctx.db.misc.audit(
            'update_workspace_instructions',
            JSON.stringify({
              workspaceId: workspace.id,
              files: ['WORKSPACE.md'],
              bytes: Buffer.byteLength(body.content, 'utf8'),
            }),
          );
          res.json({
            files: current.files,
            source: current.source ?? 'CLAUDE.md',
            content: body.content,
            updatedAt: Math.round(stat.mtimeMs),
            diverged: false,
            backing: 'workspace_doc',
          });
          return;
        }
      }
      const result = writeWorkspaceInstructions(workspace.path, body.content);
      ctx.db.misc.audit(
        'update_workspace_instructions',
        JSON.stringify({ workspaceId: workspace.id, files: result.files, bytes: Buffer.byteLength(result.content, 'utf8') }),
      );
      res.json({ ...result, backing: 'repo' });
    } catch (err) {
      sendValidationError(res, err);
    }
  });

  // 删工作区只删注册信息，磁盘上的目录/文件一律不动。带 `?cascade=1` 时连它的会话一起
  // 删（聊天记录、run、事件、会话级授权）；不带时只要还有会话就 409。
  //
  // 默认工作区可以删，只要还有另一处可落地：daemon 先把默认切给另一个真实工作区，
  // 没有就切给内置「个人空间」。个人空间自己不可删（它是最后的兜底）。
  //
  // 级联删会话时，各 runtime 自己的会话记录（Claude transcript / Codex thread / ACP session）
  // 也会在后台删掉，见 runs/native-session-cleanup.ts；不支持删除的 runtime 版本原样保留。
  app.delete('/api/workspaces/:id', async (req, res) => {
    const workspace = ctx.db.workspaces.getWorkspace(req.params.id);
    if (!workspace) {
      res.status(404).json({ error: 'workspace not found', code: 'workspace_not_found' });
      return;
    }
    if (isBuiltinSpace(workspace)) {
      res.status(409).json({
        error: workspace.family === 'life' ? 'life workspace is reset-only' : 'built-in workspace cannot be deleted',
        code: workspace.family === 'life' ? 'workspace_is_life' : 'workspace_is_builtin',
      });
      return;
    }
    const cascade = req.query.cascade === '1' || req.query.cascade === 'true';
    // Hidden command-task sessions are internal bookkeeping: they should never
    // block deleting a workspace and must be cleaned up along with it.
    const visibleSessions = ctx.db.sessions.listSessions(workspace.id);
    if (visibleSessions.length > 0 && !cascade) {
      res.status(409).json({
        error: `workspace still has ${visibleSessions.length} session(s)`,
        code: 'workspace_not_empty',
        sessionCount: visibleSessions.length,
      });
      return;
    }
    if (workspace.is_default === 1) {
      const fallback = ctx.db.workspaces.pickDefaultWorkspace(workspace.id);
      if (!fallback) {
        res.status(409).json({
          error: 'default workspace cannot be deleted',
          code: 'workspace_is_default',
        });
        return;
      }
      ctx.db.workspaces.setDefaultWorkspace(fallback.id);
    }
    const allSessions = ctx.db.sessions.listAllSessions(workspace.id);
    for (const session of allSessions) {
      // 统一走 destroySession：先取消在跑的 run（否则子进程遗留、退出时还往已删的 run
      // 写事件），再关流、拒审批、事务删库、清 spill 与附件。
      await destroySession(ctx, session.id, 'workspace deleted');
    }
    await ctx.attachments?.deleteForWorkspace(workspace.id);
    // Knowledge belongs to the workspace: deleting the workspace removes its
    // knowledge root too. Best-effort so a permission/IO problem does not keep
    // the workspace alive forever.
    try {
      const removed = ctx.knowledge?.deleteWorkspaceData(workspace.id) ?? null;
      if (removed) {
        ctx.db.misc.audit('delete_workspace_knowledge', JSON.stringify({ id: workspace.id, path: removed }));
      }
    } catch (err) {
      log.warn(`failed to delete knowledge store for ${workspace.id}: ${String(err)}`);
    }
    try {
      ctx.db.workspaces.deleteWorkspace(workspace.id);
    } catch (err) {
      if (err instanceof WorkspaceBuiltinLockedError) {
        res.status(409).json({ error: 'built-in workspace cannot be deleted', code: 'workspace_is_builtin' });
        return;
      }
      throw err;
    }
    ctx.db.misc.audit(
      'delete_workspace',
      JSON.stringify({ id: workspace.id, cascade, sessions: visibleSessions.length }),
    );
    res.json({ ok: true, id: workspace.id, deletedSessions: visibleSessions.length });
  });
}
