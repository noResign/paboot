import type { Request, Response } from 'express';
import type { AppContext } from '../../app/context.js';
import type { Db, WorkspaceRow } from '../../db/db.js';
import { claimAllowed, resolveReadPolicy, userReadPolicy, type MemoryReadPolicy } from '../../memory/read-policy.js';
import { MemoryScopeError, resolveMemoryScope, type ResolvedMemoryScope } from '../../memory/scope.js';
import { isMemoryEnabled } from '../../memory/settings.js';
import type { MemoryClaim, MemoryScope } from '../../memory/types.js';
import type { MemoryClaimStatusDto, MemorySessionModeDto } from '../../types/api.js';
import { scopeDto } from './dto.js';

export function lookupSession(db: Db) {
  return (sessionId: string): { workspaceId: string } | null => {
    const session = db.sessions.getSession(sessionId);
    return session?.workspace_id ? { workspaceId: session.workspace_id } : null;
  };
}

export function isMemorySessionMode(value: unknown): value is MemorySessionModeDto {
  return value === 'normal' || value === 'no_injection' || value === 'off';
}

export function isClaimStatus(value: unknown): value is MemoryClaimStatusDto {
  return value === 'active' || value === 'superseded' || value === 'disputed' || value === 'archived';
}

export function personalScopeSet(ctx: AppContext): Set<MemoryScope> {
  const scopes = new Set<MemoryScope>(['user']);
  const life = ctx.db.workspaces.listWorkspaces().find((workspace) => workspace.family === 'life');
  if (life) scopes.add(`workspace:${life.id}`);
  return scopes;
}

export interface MemoryTarget {
  resolved: ResolvedMemoryScope;
  scope: MemoryScope;
  workspace: WorkspaceRow | null;
  policy: MemoryReadPolicy;
}

/**
 * Resolve `sessionId` / `scope` and apply the workspace switch + read policy.
 * Dev workspaces are readable once enabled; life composes `user` + life +
 * readable dev workspaces. Explicit `scope=user` is operator-level read-only.
 *
 * `allowDisabled` is for the endpoints that must keep working after the switch
 * is turned off — the reads (`GET /api/memory/*`) and `forget`, so an operator
 * can still audit and purge what was already learned. Everything that *writes*
 * knowledge (remember / correct / promote / merge / feedback) keeps the gate:
 * "off" means this workspace stops learning, not that it hides its history.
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

export function memoryClaimsFor(
  ctx: AppContext,
  target: MemoryTarget,
  status: MemoryClaimStatusDto,
): MemoryClaim[] {
  const byId = new Map<string, MemoryClaim>();
  for (const readScope of target.policy.scopes) {
    for (const claim of ctx.memory!.claims.listClaims(readScope.scope, status)) {
      if (claimAllowed(claim, target.policy)) byId.set(claim.id, claim);
    }
  }
  return [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Mutations stay within the caller's own scope; cross-read dev claims are read-only. */
export function requireWritableClaim(
  ctx: AppContext,
  req: Request,
  res: Response,
  target: MemoryTarget,
): MemoryClaim | null {
  const claim = ctx.memory!.claims.getClaim(req.params['id']!);
  if (!claim || claim.scope !== target.scope || claim.sensitivity === 'secret') {
    res.status(404).json({ error: 'claim not found', code: 'claim_not_found' });
    return null;
  }
  return claim;
}

export function requireReadableClaim(
  ctx: AppContext,
  req: Request,
  res: Response,
  target: MemoryTarget,
): MemoryClaim | null {
  const claim = ctx.memory!.claims.getClaim(req.params['id']!);
  if (!claim || !claimAllowed(claim, target.policy)) {
    res.status(404).json({ error: 'claim not found', code: 'claim_not_found' });
    return null;
  }
  return claim;
}

export function resolveInternalTarget(ctx: AppContext, req: Request, res: Response): MemoryTarget | null {
  const raw = req.query['runId'] ?? req.body?.['runId'];
  const runId = typeof raw === 'string' ? raw : '';
  const run = runId ? ctx.db.runs.getRun(runId) : undefined;
  if (!run) {
    res.status(404).json({ error: 'run not found', code: 'run_not_found' });
    return null;
  }
  const session = ctx.db.sessions.getSession(run.session_id);
  const workspace = session?.workspace_id ? ctx.db.workspaces.getWorkspace(session.workspace_id) : undefined;
  if (!session || !workspace) {
    res.status(404).json({ error: 'session not found', code: 'session_not_found' });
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
  };
}

export function numberState(ctx: AppContext, key: string): number | null {
  const value = ctx.memory!.getState(key);
  if (value === null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
