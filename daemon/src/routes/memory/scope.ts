import type { Request, Response } from 'express';
import type { AppContext } from '../../app/context.js';
import type { Db, RunRow, WorkspaceRow } from '../../db/db.js';
import {
  itemAllowed,
  resolveReadPolicy,
  scopeAllowsSensitivity,
  userReadPolicy,
  type MemoryReadPolicy,
} from '../../memory/read-policy.js';
import { MemoryScopeError, resolveMemoryScope, type ResolvedMemoryScope } from '../../memory/scope.js';
import { isMemoryEnabled } from '../../memory/settings.js';
import {
  MEMORY_CATEGORIES,
  type MemoryCategory,
  type MemoryItem,
  type MemoryItemStatus,
  type MemoryScope,
} from '../../memory/types.js';
import type { MemorySessionModeDto } from '../../types/api.js';
import { scopeDto } from './dto.js';

const CATEGORY_SET = new Set<string>(MEMORY_CATEGORIES);

export function lookupSession(db: Db) {
  return (sessionId: string): { workspaceId: string } | null => {
    const session = db.sessions.getSession(sessionId);
    return session?.workspace_id ? { workspaceId: session.workspace_id } : null;
  };
}

export function isMemorySessionMode(value: unknown): value is MemorySessionModeDto {
  return value === 'normal' || value === 'no_injection' || value === 'off';
}

export function isItemStatus(value: unknown): value is MemoryItemStatus {
  return value === 'active' || value === 'archived';
}

export function isMemoryCategory(value: unknown): value is MemoryCategory {
  return typeof value === 'string' && CATEGORY_SET.has(value);
}

export interface MemoryTarget {
  resolved: ResolvedMemoryScope;
  scope: MemoryScope;
  workspace: WorkspaceRow | null;
  policy: MemoryReadPolicy;
  run?: RunRow;
}

/**
 * Resolve `sessionId` / `scope` and apply the workspace switch + read policy.
 * `allowDisabled` lets reads and `forget` keep working after the workspace
 * memory switch is turned off so operators can still inspect and purge data.
 */
export function resolveScope(
  ctx: AppContext,
  req: Request,
  res: Response,
  options?: { allowDisabled?: boolean },
): MemoryTarget | null {
  try {
    const resolved = resolveMemoryScope(
      { sessionId: req.query['sessionId'] ?? req.body?.['sessionId'], scope: req.query['scope'] },
      lookupSession(ctx.db),
    );
    if (resolved.kind === 'user') {
      return { resolved, scope: 'user', workspace: null, policy: userReadPolicy() };
    }
    const workspace = ctx.db.workspaces.getWorkspace(resolved.workspaceId!);
    if (!workspace) {
      res.status(404).json({ error: 'workspace not found', code: 'workspace_not_found' });
      return null;
    }
    const settings = ctx.db.workspaces.getMemorySettings(workspace.id);
    if (!isMemoryEnabled(workspace, settings) && !options?.allowDisabled) {
      res.status(400).json({
        error: 'memory is not enabled for this workspace',
        code: 'memory_not_enabled',
      });
      return null;
    }
    const policy = resolveReadPolicy({
      workspace,
      workspaces: ctx.db.workspaces.listWorkspaces(),
      getSettings: (workspaceId) => ctx.db.workspaces.getMemorySettings(workspaceId),
    });
    return { resolved, scope: scopeDto(resolved), workspace, policy };
  } catch (err) {
    if (err instanceof MemoryScopeError) {
      res.status(err.status).json({ error: err.message, code: err.code });
      return null;
    }
    throw err;
  }
}

export function memoryItemsFor(
  ctx: AppContext,
  target: MemoryTarget,
  status: MemoryItemStatus = 'active',
): MemoryItem[] {
  const byId = new Map<string, MemoryItem>();
  for (const readScope of target.policy.scopes) {
    for (const item of ctx.memory!.items.listItems(readScope.scope, status)) {
      if (status === 'active') {
        if (itemAllowed(item, target.policy)) byId.set(item.id, item);
      } else if (scopeAllowsSensitivity(target.policy, item.scope, item.sensitivity)) {
        byId.set(item.id, item);
      }
    }
  }
  return [...byId.values()].sort(
    (a, b) =>
      Number(b.authority === 'user_confirmed') - Number(a.authority === 'user_confirmed') ||
      b.updatedAt - a.updatedAt,
  );
}

/** Mutations stay within the caller's own scope; cross-read items are read-only. */
export function requireWritableItem(
  ctx: AppContext,
  req: Request,
  res: Response,
  target: MemoryTarget,
): MemoryItem | null {
  const item = ctx.memory!.items.getItem(req.params['id']!);
  if (!item || item.scope !== target.scope) {
    res.status(404).json({ error: 'memory item not found', code: 'item_not_found' });
    return null;
  }
  return item;
}

export function requireReadableItem(
  ctx: AppContext,
  req: Request,
  res: Response,
  target: MemoryTarget,
): MemoryItem | null {
  const item = ctx.memory!.items.getItem(req.params['id']!);
  if (!item || !itemAllowed(item, target.policy)) {
    res.status(404).json({ error: 'memory item not found', code: 'item_not_found' });
    return null;
  }
  return item;
}

/**
 * Resolve the run driving an internal `paboot_memory` MCP tool call.
 *
 * Security boundaries (defense-in-depth):
 *  - Remote `peer` runs never touch this machine's personal memory.
 *  - Runs tainted by untrusted external peer input cannot read/write memory.
 *  - Read-only room/cabinet agents cannot mutate memory (`mutation: true`).
 */
export function resolveInternalTarget(
  ctx: AppContext,
  req: Request,
  res: Response,
  options: { mutation?: boolean } = {},
): MemoryTarget | null {
  const raw = req.query['runId'] ?? req.body?.['runId'];
  const runId = typeof raw === 'string' ? raw : '';
  const run = runId ? ctx.db.runs.getRun(runId) : undefined;
  if (!run) {
    res.status(404).json({ error: 'run not found', code: 'run_not_found' });
    return null;
  }
  if (run.trigger === 'peer' || ctx.db.runs.isRunUntrusted(runId)) {
    res.status(403).json({
      error: 'memory access is blocked for peer or untrusted runs',
      code: 'memory_access_denied',
    });
    return null;
  }
  if (options.mutation && run.permission_mode === 'readOnly') {
    res.status(403).json({
      error: 'read-only sessions cannot modify memory',
      code: 'memory_read_only',
    });
    return null;
  }
  if (options.mutation && run.agent_id) {
    const agent = ctx.db.agents.getAgent(run.agent_id);
    if (agent?.read_only === 1) {
      res.status(403).json({
        error: 'read-only agents cannot modify memory',
        code: 'memory_read_only',
      });
      return null;
    }
  }
  const session = ctx.db.sessions.getSession(run.session_id);
  const workspace = session?.workspace_id ? ctx.db.workspaces.getWorkspace(session.workspace_id) : undefined;
  if (!session || !workspace) {
    res.status(404).json({ error: 'session not found', code: 'session_not_found' });
    return null;
  }
  if (options.mutation && session.purpose === 'cabinet') {
    res.status(403).json({
      error: 'cabinet deliberations are read-only',
      code: 'memory_read_only',
    });
    return null;
  }
  const settings = ctx.db.workspaces.getMemorySettings(workspace.id);
  if (!isMemoryEnabled(workspace, settings)) {
    res.status(400).json({ error: 'memory is not enabled for this workspace', code: 'memory_not_enabled' });
    return null;
  }
  return {
    resolved: {
      kind: 'workspace',
      workspaceId: workspace.id,
      sessionId: session.id,
    },
    scope: `workspace:${workspace.id}`,
    workspace,
    policy: resolveReadPolicy({
      workspace,
      workspaces: ctx.db.workspaces.listWorkspaces(),
      getSettings: (workspaceId) => ctx.db.workspaces.getMemorySettings(workspaceId),
    }),
    run,
  };
}

export function numberState(ctx: AppContext, key: string): number | null {
  const value = ctx.memory!.getState(key);
  if (value === null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
