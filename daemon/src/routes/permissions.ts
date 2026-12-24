import type { Express } from 'express';
import { getAgent } from '../agents/index.js';
import type { AppContext } from '../app/context.js';
import { evaluatePeerTool, getExposure } from '../peer/index.js';
import type { PermissionDecision, PermissionRequest } from '../permissions/permissions.js';
import type { PermissionDto } from '../types/api.js';
import { evaluateToolPermission, isHighRiskApprovalRequired } from '../permissions/evaluator.js';
import { fromLegacyPermissionMode } from '../permissions/permission-mode.js';
import { toGrantKey } from '../permissions/tool-grants.js';
import { blocksAfterUntrustedInput } from '../permissions/taint.js';
import { isDaemonOwnedCwd, workspaceAllowedPabootRoots, workspaceRoots } from '../workspaces/workspace-service.js';

function toDto(p: PermissionRequest): PermissionDto {
  return {
    id: p.id,
    runId: p.runId,
    sessionId: p.sessionId,
    toolName: p.toolName,
    toolInput: p.toolInput,
    status: p.status,
    decisionReason: p.decisionReason,
    createdAt: p.createdAt,
    decidedAt: p.decidedAt,
  };
}

/**
 * Tool-permission endpoints.
 *
 * Client-facing: `POST /api/permissions/:id/decision` — the remote operator
 * answers allow/deny.
 *
 * Internal (used by the PreToolUse hook subprocess): `create` registers a
 * pending request and broadcasts it to the owning run's SSE stream; `status`
 * is polled by the hook until the request resolves.
 *
 * Reads (`Read`/`Grep`) are not gated at all — the matcher in the chat route
 * leaves them out, so no request for them ever arrives here.
 */
export function registerPermissionRoutes(app: Express, ctx: AppContext): void {
  app.post('/api/permissions/:id/decision', (req, res) => {
    const id = req.params.id;
    const body = (req.body ?? {}) as { decision?: string; reason?: string; response?: unknown };
    const raw = body.decision;

    const pending = ctx.permissions.get(id);
    if (pending?.toolName === 'UserInput') {
      if (pending.status !== 'pending') {
        res.status(409).json({ error: 'request already resolved', code: 'permission_resolved' });
        return;
      }
      // A question cannot be "always allowed" — there is no answer to remember,
      // and remembering one would invent an answer the user never gave.
      if (raw === 'allow_all') {
        res.status(400).json({ error: 'user input cannot be granted automatically', code: 'bad_decision' });
        return;
      }
      const invalid = raw === 'allow' ? pending.validateResponse?.(body.response) : null;
      if (invalid) {
        res.status(400).json({ error: invalid, code: 'bad_response' });
        return;
      }
    }

    if (raw === 'allow_all') {
      const p = ctx.permissions.get(id);
      if (!p) {
        res.status(404).json({ error: 'permission not found', code: 'permission_not_found' });
        return;
      }
      if (p.status !== 'pending') {
        res.status(409).json({ error: 'permission already resolved', code: 'permission_resolved' });
        return;
      }
      const run = ctx.db.runs.getRun(p.runId);
      const session = ctx.db.sessions.getSession(p.sessionId);
      const workspace = session?.workspace_id ? ctx.db.workspaces.getWorkspace(session.workspace_id) : undefined;
      const allowedPabootRoots =
        run && run.trigger !== 'peer' && !ctx.db.runs.isRunUntrusted(run.id) && workspace
          ? workspaceAllowedPabootRoots({
              workspace,
              knowledgeRoot: ctx.knowledge ? ctx.knowledge.root(workspace.id) : null,
            })
          : undefined;
      const blockParentTraversal = isDaemonOwnedCwd(ctx.config?.dataDir, session?.cwd ?? workspace?.path);
      if (isHighRiskApprovalRequired(p.toolName, p.toolInput, { allowedPabootRoots, blockParentTraversal })) {
        res.status(400).json({
          error: 'high-risk operations require per-call confirmation and cannot be granted with allow_all',
          code: 'allow_all_not_permitted',
        });
        return;
      }
      const grantKey = toGrantKey(p.toolName);
      ctx.db.sessions.addPermissionGrant(p.sessionId, grantKey);
      ctx.permissions.allowAll(p.sessionId, grantKey);
      ctx.db.misc.audit('permission_decision', JSON.stringify({ id, decision: 'allow_all', toolName: p.toolName, grantKey, sessionId: p.sessionId }));
      res.json({ ok: true, permission: toDto(p) });
      return;
    }

    const decision: PermissionDecision | undefined = raw === 'allow' || raw === 'deny' ? raw : undefined;
    if (!decision) {
      res.status(400).json({ error: 'decision must be "allow", "deny", or "allow_all"', code: 'bad_decision' });
      return;
    }
    const p = ctx.permissions.decide(id, decision, typeof body.reason === 'string' ? body.reason : undefined, body.response);
    if (!p) {
      res.status(404).json({ error: 'permission not found', code: 'permission_not_found' });
      return;
    }
    ctx.db.misc.audit('permission_decision', JSON.stringify({ id, decision, toolName: p.toolName }));
    res.json({ ok: true, permission: toDto(p) });
  });

  app.post('/api/internal/permissions/create', (req, res) => {
    const body = (req.body ?? {}) as { runId?: string; toolName?: string; toolInput?: unknown };
    const runId = typeof body.runId === 'string' ? body.runId : '';
    const toolName = typeof body.toolName === 'string' ? body.toolName : '';
    if (!runId || !toolName) {
      res.status(400).json({ error: 'runId and toolName are required', code: 'bad_request' });
      return;
    }
    // Fail closed: an MCP server carrying a stale run id must not be able to
    // park a request that no client can ever see.
    const run = ctx.db.runs.getRun(runId);
    if (!run) {
      res.status(404).json({ error: 'run not found', code: 'run_not_found' });
      return;
    }
    const sessionId = run.session_id;
    const p = ctx.permissions.create(runId, sessionId, toolName, body.toolInput ?? null);
    if (ctx.db.runs.isRunUntrusted(runId) && blocksAfterUntrustedInput(toolName)) {
      ctx.permissions.decide(p.id, 'deny', 'remote peer content requires a new explicit turn');
      res.json({ id: p.id, status: p.status });
      return;
    }
    if (run.trigger === 'peer') {
      const exposure = run.agent_id ? getExposure(ctx.db, run.agent_id) : null;
      if (!exposure) {
        ctx.permissions.decide(p.id, 'deny', 'peer exposure no longer exists');
        res.json({ id: p.id, status: p.status });
        return;
      }
      const agent = run.agent_id ? getAgent(ctx.db, run.agent_id) : undefined;
      const session = ctx.db.sessions.getSession(sessionId);
      const workspace = agent ? ctx.db.workspaces.getWorkspace(agent.workspaceId) : undefined;
      const exemptRoots =
        workspace && (workspace.builtin_key || workspace.is_managed_cwd === 1)
          ? [workspace.path]
          : [];
      const verdict = evaluatePeerTool({
        enabled: exposure.enabled,
        contract: exposure.contract,
        agentReadOnly: agent?.readOnly === true,
        cwd: session?.cwd ?? workspace?.path ?? '',
        roots: [
          session?.cwd,
          ...(workspace ? workspaceRoots(ctx.db, workspace) : []),
          ...(agent?.extraDirs ?? []),
        ].filter((root): root is string => typeof root === 'string' && root !== ''),
        dataDir: ctx.config.dataDir,
        exemptRoots,
        toolName,
        toolInput: body.toolInput ?? null,
      });
      ctx.permissions.decide(p.id, verdict.decision === 'allow' ? 'allow' : 'deny', verdict.reason);
      res.json({ id: p.id, status: p.status });
      return;
    }
    const runAgent = run.agent_id ? getAgent(ctx.db, run.agent_id) : undefined;
    const session = ctx.db.sessions.getSession(sessionId);
    const workspace = session?.workspace_id ? ctx.db.workspaces.getWorkspace(session.workspace_id) : undefined;
    const allowedPabootRoots = workspace
      ? workspaceAllowedPabootRoots({
          workspace,
          knowledgeRoot: ctx.knowledge ? ctx.knowledge.root(workspace.id) : null,
        })
      : undefined;
    const verdict = evaluateToolPermission(
      {
        permissionMode: fromLegacyPermissionMode(run.permission_mode ?? 'auto'),
        readOnly: runAgent?.readOnly === true,
        untrustedInput: ctx.db.runs.isRunUntrusted(runId),
        hasGrant: (key) => ctx.db.sessions.hasPermissionGrant(sessionId, key),
        allowedPabootRoots,
        daemonOwnedCwd: isDaemonOwnedCwd(ctx.config?.dataDir, session?.cwd ?? workspace?.path),
      },
      { toolName, toolInput: body.toolInput ?? null },
    );
    if (verdict.decision !== 'ask') {
      ctx.permissions.decide(p.id, verdict.decision, verdict.reason);
      res.json({ id: p.id, status: p.status });
      return;
    }
    // Broadcast to the owning run's SSE stream (no-op if it is already gone —
    // the MCP server will then time out and deny). Remember whether clients saw
    // this pending request: only then does a later resolution need to be pushed.
    p.announced = ctx.notifier.emit(runId, {
      type: 'permission_request',
      permissionId: p.id,
      toolName: p.toolName,
      toolInput: p.toolInput,
      status: p.status,
    });
    res.json({ id: p.id, status: p.status });
  });

  app.get('/api/internal/permissions/:id/status', (req, res) => {
    const p = ctx.permissions.get(req.params.id);
    if (!p) {
      res.status(404).json({ error: 'permission not found', code: 'permission_not_found' });
      return;
    }
    res.json({ status: p.status, decisionReason: p.decisionReason });
  });
}
