import type { Express, Request, Response } from 'express';
import { listSessionAgents } from '../agents/index.js';
import type { AppContext } from '../app/context.js';
import type { RunRow, SessionRow } from '../db/db.js';
import { asyncRoute } from '../http/async-route.js';
import { dispatchTurn, TurnHttpError } from '../rooms/dispatch-turn.js';
import {
  addUserOverviewItem,
  applyAiOverviewOperations,
  buildOrganizeOverviewPrompt,
  deleteUserOverviewItem,
  listSessionOverview,
  parseAiOverviewOperations,
  SessionOverviewError,
  updateUserOverviewItem,
} from '../session-overview/index.js';
import type {
  OrganizeSessionOverviewResponse,
  SessionOverviewResponse,
} from '../types/api.js';

function handleOverviewError(res: Response, err: unknown): boolean {
  if (err instanceof SessionOverviewError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return true;
  }
  if (err instanceof TurnHttpError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return true;
  }
  return false;
}

function requireSession(ctx: AppContext, sessionId: string, res: Response): SessionRow | null {
  const session = ctx.db.sessions.getSession(sessionId);
  if (!session) {
    res.status(404).json({ error: 'session not found', code: 'session_not_found' });
    return null;
  }
  return session;
}

function resolveInternalOverviewRun(
  ctx: AppContext,
  req: Request,
  res: Response,
  options: { mutation?: boolean } = {},
): { run: RunRow; session: SessionRow } | null {
  const raw = req.query['runId'] ?? (req.body as { runId?: unknown } | undefined)?.runId;
  const runId = typeof raw === 'string' ? raw : '';
  const run = runId ? ctx.db.runs.getRun(runId) : undefined;
  if (!run) {
    res.status(404).json({ error: 'run not found', code: 'run_not_found' });
    return null;
  }
  if (run.trigger === 'peer' || ctx.db.runs.isRunUntrusted(runId)) {
    res.status(403).json({
      error: 'session overview access is blocked for peer or untrusted runs',
      code: 'overview_access_denied',
    });
    return null;
  }
  const session = ctx.db.sessions.getSession(run.session_id);
  if (!session) {
    res.status(404).json({ error: 'session not found', code: 'session_not_found' });
    return null;
  }
  if (options.mutation) {
    if (run.permission_mode === 'readOnly' || session.permission_mode === 'readOnly') {
      res.status(403).json({
        error: 'read-only sessions cannot modify session overview',
        code: 'overview_read_only',
      });
      return null;
    }
    if (session.purpose === 'cabinet') {
      res.status(403).json({
        error: 'cabinet deliberations cannot modify session overview',
        code: 'overview_read_only',
      });
      return null;
    }
    if (run.agent_id) {
      const agent = ctx.db.agents.getAgent(run.agent_id);
      if (agent?.read_only === 1) {
        res.status(403).json({
          error: 'read-only agents cannot modify session overview',
          code: 'overview_read_only',
        });
        return null;
      }
    }
  }
  return { run, session };
}

function pickOrganizeAgentId(ctx: AppContext, session: SessionRow): string | null {
  const members = listSessionAgents(ctx.db, session.id);
  if (members.length === 0) return null;

  const isWritableLocal = (member: (typeof members)[number]): boolean =>
    member.agent.enabled && member.agent.kind !== 'peer' && !member.agent.readOnly;

  const writable = members.filter(isWritableLocal);
  if (writable.length === 0) {
    throw new SessionOverviewError(
      400,
      'no_writable_agent',
      '当前会话没有可写入概览的本地 Bot（只读或跨机共享 Bot 无法整理概览）',
    );
  }

  if (session.direct_agent_id) {
    const direct = writable.find((m) => m.agent.id === session.direct_agent_id);
    if (direct) return direct.agent.id;
  }

  const messages = ctx.db.messages.listMessages(session.id);
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg?.role === 'assistant' && msg.agent_id) {
      const recent = writable.find((m) => m.agent.id === msg.agent_id);
      if (recent) return recent.agent.id;
    }
  }

  const leader = writable.find((m) => m.role === 'leader');
  return (leader ?? writable[0])!.agent.id;
}

export function registerSessionOverviewRoutes(app: Express, ctx: AppContext): void {
  // ---- Public operator API ----

  app.get('/api/sessions/:id/overview', (req, res) => {
    const session = requireSession(ctx, req.params.id!, res);
    if (!session) return;
    const body: SessionOverviewResponse = {
      sessionId: session.id,
      items: listSessionOverview(ctx, session.id),
    };
    res.json(body);
  });

  app.post('/api/sessions/:id/overview/items', (req, res) => {
    const session = requireSession(ctx, req.params.id!, res);
    if (!session) return;
    try {
      const result = addUserOverviewItem(
        ctx,
        session.id,
        (req.body as { content?: unknown } | undefined)?.content,
      );
      res.status(201).json({ sessionId: session.id, ...result });
    } catch (err) {
      if (!handleOverviewError(res, err)) throw err;
    }
  });

  app.patch('/api/sessions/:id/overview/items/:itemId', (req, res) => {
    const session = requireSession(ctx, req.params.id!, res);
    if (!session) return;
    try {
      const result = updateUserOverviewItem(
        ctx,
        session.id,
        req.params.itemId!,
        (req.body as { content?: unknown } | undefined)?.content,
      );
      res.json({ sessionId: session.id, ...result });
    } catch (err) {
      if (!handleOverviewError(res, err)) throw err;
    }
  });

  app.delete('/api/sessions/:id/overview/items/:itemId', (req, res) => {
    const session = requireSession(ctx, req.params.id!, res);
    if (!session) return;
    try {
      const result = deleteUserOverviewItem(ctx, session.id, req.params.itemId!);
      res.json({ sessionId: session.id, ...result });
    } catch (err) {
      if (!handleOverviewError(res, err)) throw err;
    }
  });

  app.post(
    '/api/sessions/:id/overview/organize',
    asyncRoute(async (req, res) => {
      const session = requireSession(ctx, req.params.id!, res);
      if (!session) return;
      const workspace = session.workspace_id
        ? ctx.db.workspaces.getWorkspace(session.workspace_id)
        : undefined;
      if (!workspace) {
        res.status(404).json({ error: 'workspace not found', code: 'workspace_not_found' });
        return;
      }
      if (session.purpose === 'cabinet' || session.permission_mode === 'readOnly') {
        res.status(403).json({
          error: '只读或内阁会话不支持由 AI 整理会话概览',
          code: 'overview_read_only',
        });
        return;
      }
      const runningSessions = ctx.db.runs.listRunningSessionIds([session.id]);
      const openTaskSessions = ctx.db.turns.listOpenTaskSessionIds([session.id]);
      if (runningSessions.has(session.id) || openTaskSessions.has(session.id)) {
        res.status(409).json({
          error: '当前会话正在回复中，请稍后再一键整理',
          code: 'session_busy',
        });
        return;
      }

      try {
        const targetAgentId = pickOrganizeAgentId(ctx, session);
        const items = listSessionOverview(ctx, session.id);
        const dispatched = await dispatchTurn(ctx, {
          session,
          workspace,
          prompt: buildOrganizeOverviewPrompt(items),
          displayPrompt: '整理会话概览',
          mentionIds: targetAgentId ? [targetAgentId] : [],
          parseMentions: false,
          commandId: null,
          attachmentIds: [],
          planId: null,
        });
        const firstTask = dispatched.tasks[0];
        const firstAddressed = dispatched.addressed[0];
        const body: OrganizeSessionOverviewResponse = {
          turnId: dispatched.turnId,
          taskId: firstTask?.id ?? '',
          agentId: firstAddressed?.agentId ?? targetAgentId ?? '',
          agentName: firstAddressed?.name ?? '',
        };
        res.status(202).json(body);
      } catch (err) {
        if (!handleOverviewError(res, err)) throw err;
      }
    }),
  );

  // ---- Internal MCP endpoints (server token) ----

  app.get('/api/internal/session-overview', (req, res) => {
    const resolved = resolveInternalOverviewRun(ctx, req, res);
    if (!resolved) return;
    const body: SessionOverviewResponse = {
      sessionId: resolved.session.id,
      items: listSessionOverview(ctx, resolved.session.id),
    };
    res.json(body);
  });

  app.post('/api/internal/session-overview/update', (req, res) => {
    const resolved = resolveInternalOverviewRun(ctx, req, res, { mutation: true });
    if (!resolved) return;
    try {
      const ops = parseAiOverviewOperations(
        (req.body as { operations?: unknown } | undefined)?.operations,
      );
      const result = applyAiOverviewOperations(
        ctx,
        resolved.session.id,
        ops,
        resolved.run.agent_id ?? null,
      );
      res.json({ sessionId: resolved.session.id, ...result });
    } catch (err) {
      if (!handleOverviewError(res, err)) throw err;
    }
  });
}
