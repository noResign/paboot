import express, { type Express, type Response } from 'express';
import type { AppContext } from '../app/context.js';
import type { WorkspaceRow } from '../db/db.js';
import { SkillRegistry } from '../skills/registry.js';
import {
  deleteSkill,
  getSkill,
  listSkillFiles,
  listSkills,
  SkillError,
  upsertSkill,
  type SkillScope,
  type SkillWriteInput,
} from '../skills/service.js';
import { SKILL_RUNTIMES, type LoadedSkill, type SkillManifest } from '../skills/types.js';
import { applySkill, syncTemplateSkills, unapplySkill } from '../skills/apply.js';
import { importSkillZip } from '../skills/import.js';
import { readSkillRuntimes, writeSkillRuntimes } from '../skills/sync-targets.js';
import {
  deleteRuntimeSkill,
  listRuntimeSkills,
  type RuntimeSkillEntry,
  type SkillRuntime,
} from '../skills/runtime-scan.js';
import { log } from '../platform/log.js';
import { isDaemonOwnedWorkspace, workspaceSpaceKey } from '../spaces/identity.js';
import type {
  RuntimeSkillDto,
  SkillDetailDto,
  SkillDto,
  SkillScope as SkillScopeDto,
} from '../types/api.js';

const ZIP_PARSER = express.raw({
  type: ['application/zip', 'application/x-zip-compressed', 'application/octet-stream'],
  limit: '33mb',
});

function runtimeSkillDto(entry: RuntimeSkillEntry): RuntimeSkillDto {
  return {
    runtime: entry.runtime,
    id: entry.id,
    name: entry.name,
    description: entry.description,
    ...(entry.whenToUse ? { whenToUse: entry.whenToUse } : {}),
    path: entry.path,
    layout: entry.layout,
    symlink: entry.symlink,
    managedByPaboot: entry.managedByPaboot,
  };
}

function importOptions(req: { query: Record<string, unknown> }): {
  id?: string;
  overwrite: boolean;
} {
  const id = typeof req.query['id'] === 'string' ? req.query['id'] : undefined;
  const overwrite = req.query['overwrite'] === '1' || req.query['overwrite'] === 'true';
  return { ...(id ? { id } : {}), overwrite };
}

function importBytes(body: unknown): Uint8Array {
  if (!Buffer.isBuffer(body) || body.byteLength === 0) {
    throw new SkillError('expected a zip body', 'invalid_skill_zip', 400);
  }
  return body;
}

const VALID_SKILL_RUNTIMES = new Set<string>(SKILL_RUNTIMES);

function readRuntime(value: string): SkillRuntime {
  if (VALID_SKILL_RUNTIMES.has(value)) return value as SkillRuntime;
  throw new SkillError(`unknown runtime: ${value}`, 'invalid_skill_runtime', 400);
}

/** Link one skill into Claude / Codex / DSH / Antigravity; conflicts are warnings, not errors. */
function applyToRuntimes(ctx: AppContext, scope: SkillScope, id: string): void {
  try {
    const extraManagedRoots = ctx.spaces?.allSkillsDirs();
    for (const warning of applySkill(scope, id, ctx.config.runtimeHomes, extraManagedRoots).warnings) {
      log.warn(`skill ${id}: ${warning}`);
    }
  } catch (err) {
    log.warn(`skill ${id}: could not apply to runtimes`, err);
  }
}

function hasTemplateSkill(ctx: AppContext, workspace: WorkspaceRow, id: string): boolean {
  const dir = ctx.spaces?.skillsDirFor(workspaceSpaceKey(workspace));
  if (!dir) return false;
  return new SkillRegistry([{ source: 'template', path: dir }]).load(id) !== null;
}

function templateSkillRuntimes(workspace: WorkspaceRow): SkillRuntime[] {
  return isDaemonOwnedWorkspace(workspace) ? [...SKILL_RUNTIMES] : [];
}

function removeFromRuntimes(ctx: AppContext, scope: SkillScope, id: string): void {
  try {
    unapplySkill(scope, id, ctx.config.runtimeHomes);
  } catch (err) {
    log.warn(`skill ${id}: could not remove runtime links`, err);
  }
}

function skillDto(
  skill: SkillManifest,
  scope: SkillScopeDto,
  workspaceId: string | null,
  runtimes: readonly SkillRuntime[],
): SkillDto {
  return {
    id: skill.id,
    name: skill.name,
    description: skill.description,
    ...(skill.whenToUse ? { whenToUse: skill.whenToUse } : {}),
    source: skill.source,
    scope,
    workspaceId,
    runtimes: [...runtimes],
  };
}

function skillDetailDto(
  skill: LoadedSkill,
  scope: SkillScopeDto,
  workspaceId: string | null,
  files: SkillDetailDto['files'] = [],
  runtimes: readonly SkillRuntime[] = [],
): SkillDetailDto {
  return {
    ...skillDto(skill, scope, workspaceId, runtimes),
    body: skill.body,
    allowedTools: [...(skill.allowedTools ?? [])],
    files,
  };
}

function sendSkillError(res: Response, err: unknown): void {
  if (err instanceof SkillError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  res.status(500).json({ error: err instanceof Error ? err.message : String(err), code: 'internal_error' });
}

function readSkillInput(body: unknown): SkillWriteInput {
  const record =
    typeof body === 'object' && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  const allowedTools = Array.isArray(record['allowedTools'])
    ? record['allowedTools'].filter((item): item is string => typeof item === 'string')
    : undefined;
  const files = Array.isArray(record['files'])
    ? record['files']
        .filter(
          (item): item is { path: string; content: string } =>
            typeof item === 'object' &&
            item !== null &&
            typeof (item as { path?: unknown }).path === 'string' &&
            typeof (item as { content?: unknown }).content === 'string',
        )
        .map((item) => ({ path: item.path, content: item.content }))
    : undefined;
  return {
    ...(typeof record['name'] === 'string' ? { name: record['name'] } : {}),
    description: typeof record['description'] === 'string' ? record['description'] : '',
    ...(typeof record['whenToUse'] === 'string' ? { whenToUse: record['whenToUse'] } : {}),
    ...(allowedTools === undefined ? {} : { allowedTools }),
    ...(files === undefined ? {} : { files }),
    body: typeof record['body'] === 'string' ? record['body'] : '',
  };
}

function readRuntimesInput(body: unknown): SkillRuntime[] {
  const record =
    typeof body === 'object' && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  const value = record['runtimes'];
  if (!Array.isArray(value)) {
    throw new SkillError('runtimes must be an array', 'invalid_skill', 400);
  }
  const unknown = value.find(
    (item) => typeof item !== 'string' || !VALID_SKILL_RUNTIMES.has(item),
  );
  if (unknown !== undefined) {
    throw new SkillError(`unknown runtime: ${String(unknown)}`, 'invalid_skill_runtime', 400);
  }
  return value as SkillRuntime[];
}

function requireWorkspace(ctx: AppContext, id: string, res: Response): WorkspaceRow | null {
  const workspace = ctx.db.workspaces.getWorkspace(id);
  if (!workspace) {
    res.status(404).json({ error: `workspace not found: ${id}`, code: 'workspace_not_found' });
    return null;
  }
  return workspace;
}

function scopeFor(workspace: WorkspaceRow | null, ctx: AppContext): SkillScope {
  return workspace
    ? { kind: 'workspace', workspacePath: workspace.path }
    : { kind: 'user', dataDir: ctx.config.dataDir };
}

export function registerSkillRoutes(app: Express, ctx: AppContext): void {
  // ---- global user scope ----
  app.get('/api/skills', (_req, res) => {
    try {
      const scope = scopeFor(null, ctx);
      res.json({
        skills: listSkills(scope).map((skill) =>
          skillDto(skill, 'user', null, readSkillRuntimes(scope, skill.id)),
        ),
      });
    } catch (err) {
      sendSkillError(res, err);
    }
  });

  app.get('/api/skills/:id', (req, res) => {
    try {
      const scope = scopeFor(null, ctx);
      const skill = getSkill(scope, req.params.id!);
      if (!skill) {
        res.status(404).json({ error: 'skill not found', code: 'skill_not_found' });
        return;
      }
      res.json({
        skill: skillDetailDto(
          skill,
          'user',
          null,
          listSkillFiles(scope, skill.id),
          readSkillRuntimes(scope, skill.id),
        ),
      });
    } catch (err) {
      sendSkillError(res, err);
    }
  });

  app.put('/api/skills/:id', (req, res) => {
    try {
      const scope = scopeFor(null, ctx);
      const saved = upsertSkill(scope, req.params.id!, readSkillInput(req.body));
      applyToRuntimes(ctx, scope, saved.id);
      res.json({
        skill: skillDetailDto(
          saved,
          'user',
          null,
          listSkillFiles(scope, saved.id),
          readSkillRuntimes(scope, saved.id),
        ),
      });
    } catch (err) {
      sendSkillError(res, err);
    }
  });

  app.delete('/api/skills/:id', (req, res) => {
    try {
      const id = req.params.id!;
      const scope = scopeFor(null, ctx);
      if (!deleteSkill(scope, id)) {
        res.status(404).json({ error: 'skill not found', code: 'skill_not_found' });
        return;
      }
      removeFromRuntimes(ctx, scope, id);
      res.json({ ok: true, id });
    } catch (err) {
      sendSkillError(res, err);
    }
  });

  app.put('/api/skills/:id/runtimes', (req, res) => {
    try {
      const id = req.params.id!;
      const scope = scopeFor(null, ctx);
      if (!getSkill(scope, id)) {
        res.status(404).json({ error: 'skill not found', code: 'skill_not_found' });
        return;
      }
      const runtimes = writeSkillRuntimes(scope, id, readRuntimesInput(req.body));
      applyToRuntimes(ctx, scope, id);
      res.json({ ok: true, id, runtimes });
    } catch (err) {
      sendSkillError(res, err);
    }
  });

  // ---- per-workspace scope ----
  app.get('/api/workspaces/:id/skills', (req, res) => {
    const workspace = requireWorkspace(ctx, req.params.id!, res);
    if (!workspace) return;
    try {
      const scope = scopeFor(workspace, ctx);
      const workspaceSkills = listSkills(scope).map((skill) =>
        skillDto(skill, 'workspace', workspace.id, readSkillRuntimes(scope, skill.id)),
      );
      const seen = new Set(workspaceSkills.map((skill) => skill.id));
      const templateSkillsDir = ctx.spaces?.skillsDirFor(workspaceSpaceKey(workspace));
      const templateRuntimes = templateSkillRuntimes(workspace);
      const templateSkills = templateSkillsDir
        ? new SkillRegistry([{ source: 'template', path: templateSkillsDir }])
            .list()
            .filter((skill) => !seen.has(skill.id))
            .map((skill) => skillDto(skill, 'workspace', workspace.id, templateRuntimes))
        : [];
      res.json({ skills: [...workspaceSkills, ...templateSkills] });
    } catch (err) {
      sendSkillError(res, err);
    }
  });

  app.get('/api/workspaces/:id/skills/:sid', (req, res) => {
    const workspace = requireWorkspace(ctx, req.params.id!, res);
    if (!workspace) return;
    try {
      const scope = scopeFor(workspace, ctx);
      const skill = getSkill(scope, req.params.sid!);
      if (skill) {
        res.json({
          skill: skillDetailDto(
            skill,
            'workspace',
            workspace.id,
            listSkillFiles(scope, skill.id),
            readSkillRuntimes(scope, skill.id),
          ),
        });
        return;
      }
      const templateSkillsDir = ctx.spaces?.skillsDirFor(workspaceSpaceKey(workspace));
      const templateSkill = templateSkillsDir
        ? new SkillRegistry([{ source: 'template', path: templateSkillsDir }]).load(req.params.sid!)
        : null;
      if (!templateSkill) {
        res.status(404).json({ error: 'skill not found', code: 'skill_not_found' });
        return;
      }
      res.json({
        skill: skillDetailDto(templateSkill, 'workspace', workspace.id, [], templateSkillRuntimes(workspace)),
      });
    } catch (err) {
      sendSkillError(res, err);
    }
  });

  app.put('/api/workspaces/:id/skills/:sid', (req, res) => {
    const workspace = requireWorkspace(ctx, req.params.id!, res);
    if (!workspace) return;
    try {
      const scope = scopeFor(workspace, ctx);
      const saved = upsertSkill(scope, req.params.sid!, readSkillInput(req.body));
      applyToRuntimes(ctx, scope, saved.id);
      res.json({
        skill: skillDetailDto(
          saved,
          'workspace',
          workspace.id,
          listSkillFiles(scope, saved.id),
          readSkillRuntimes(scope, saved.id),
        ),
      });
    } catch (err) {
      sendSkillError(res, err);
    }
  });

  app.delete('/api/workspaces/:id/skills/:sid', (req, res) => {
    const workspace = requireWorkspace(ctx, req.params.id!, res);
    if (!workspace) return;
    try {
      const id = req.params.sid!;
      const scope = scopeFor(workspace, ctx);
      if (!deleteSkill(scope, id)) {
        if (hasTemplateSkill(ctx, workspace, id)) {
          res.status(409).json({
            error: 'template skill is read-only; create a workspace override to customize it',
            code: 'template_skill_readonly',
          });
          return;
        }
        res.status(404).json({ error: 'skill not found', code: 'skill_not_found' });
        return;
      }
      removeFromRuntimes(ctx, scope, id);
      if (isDaemonOwnedWorkspace(workspace)) {
        syncTemplateSkills({
          workspacePath: workspace.path,
          templateSkillsDir: ctx.spaces?.skillsDirFor(workspaceSpaceKey(workspace)) ?? null,
          knownTemplateRoots: ctx.spaces?.allSkillsDirs() ?? [],
          homes: ctx.config.runtimeHomes,
        });
      }
      res.json({ ok: true, id });
    } catch (err) {
      sendSkillError(res, err);
    }
  });

  app.put('/api/workspaces/:id/skills/:sid/runtimes', (req, res) => {
    const workspace = requireWorkspace(ctx, req.params.id!, res);
    if (!workspace) return;
    try {
      const id = req.params.sid!;
      const scope = scopeFor(workspace, ctx);
      if (!getSkill(scope, id)) {
        if (hasTemplateSkill(ctx, workspace, id)) {
          res.status(409).json({
            error: 'template skill is read-only; save a workspace override before changing runtime sync targets',
            code: 'template_skill_readonly',
          });
          return;
        }
        res.status(404).json({ error: 'skill not found', code: 'skill_not_found' });
        return;
      }
      const runtimes = writeSkillRuntimes(scope, id, readRuntimesInput(req.body));
      applyToRuntimes(ctx, scope, id);
      res.json({ ok: true, id, runtimes });
    } catch (err) {
      sendSkillError(res, err);
    }
  });

  // ---- skills already installed in the runtimes' own directories ----

  app.get('/api/runtime-skills', (_req, res) => {
    try {
      const scope = scopeFor(null, ctx);
      res.json({ skills: listRuntimeSkills(scope, ctx.config.runtimeHomes).map(runtimeSkillDto) });
    } catch (err) {
      sendSkillError(res, err);
    }
  });

  app.delete('/api/runtime-skills/:runtime/:id', (req, res) => {
    try {
      const scope = scopeFor(null, ctx);
      const runtime = readRuntime(req.params.runtime!);
      deleteRuntimeSkill(scope, ctx.config.runtimeHomes, runtime, req.params.id!);
      res.json({ ok: true, runtime, id: req.params.id! });
    } catch (err) {
      sendSkillError(res, err);
    }
  });

  app.get('/api/workspaces/:id/runtime-skills', (req, res) => {
    const workspace = requireWorkspace(ctx, req.params.id!, res);
    if (!workspace) return;
    try {
      const scope = scopeFor(workspace, ctx);
      const extraManagedRoots = ctx.spaces?.allSkillsDirs();
      res.json({
        skills: listRuntimeSkills(scope, ctx.config.runtimeHomes, extraManagedRoots).map(runtimeSkillDto),
      });
    } catch (err) {
      sendSkillError(res, err);
    }
  });

  app.delete('/api/workspaces/:id/runtime-skills/:runtime/:sid', (req, res) => {
    const workspace = requireWorkspace(ctx, req.params.id!, res);
    if (!workspace) return;
    try {
      const scope = scopeFor(workspace, ctx);
      const runtime = readRuntime(req.params.runtime!);
      const extraManagedRoots = ctx.spaces?.allSkillsDirs();
      deleteRuntimeSkill(scope, ctx.config.runtimeHomes, runtime, req.params.sid!, extraManagedRoots);
      res.json({ ok: true, runtime, id: req.params.sid! });
    } catch (err) {
      sendSkillError(res, err);
    }
  });

  // ---- zip import ----

  app.post('/api/skills/import', ZIP_PARSER, (req, res) => {
    try {
      const scope = scopeFor(null, ctx);
      const options = importOptions(req);
      const saved = importSkillZip({
        scope,
        bytes: importBytes(req.body),
        ...options,
      });
      applyToRuntimes(ctx, scope, saved.id);
      res.status(201).json({
        skill: skillDetailDto(
          saved,
          'user',
          null,
          listSkillFiles(scope, saved.id),
          readSkillRuntimes(scope, saved.id),
        ),
      });
    } catch (err) {
      sendSkillError(res, err);
    }
  });

  app.post('/api/workspaces/:id/skills/import', ZIP_PARSER, (req, res) => {
    const workspace = requireWorkspace(ctx, req.params.id!, res);
    if (!workspace) return;
    try {
      const scope = scopeFor(workspace, ctx);
      const options = importOptions(req);
      const saved = importSkillZip({
        scope,
        bytes: importBytes(req.body),
        ...options,
      });
      applyToRuntimes(ctx, scope, saved.id);
      res.status(201).json({
        skill: skillDetailDto(
          saved,
          'workspace',
          workspace.id,
          listSkillFiles(scope, saved.id),
          readSkillRuntimes(scope, saved.id),
        ),
      });
    } catch (err) {
      sendSkillError(res, err);
    }
  });
}
