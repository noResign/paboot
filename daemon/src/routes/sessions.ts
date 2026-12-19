import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import {
  addToSession,
  AgentValidationError,
  adoptLeader,
  backendFor,
  getAgent,
  ROOM_MAX_MEMBERS,
} from '../agents/index.js';
import type { AppContext } from '../app/context.js';
import type { EndRow, SessionRow } from '../db/db.js';
import { resolveSessionEndsScope } from '../ends/scope.js';
import { endDto } from './ends.js';
import type {
  SessionDto,
  SessionEndsResponse,
  SessionEvent,
  SetSessionLeaderResponse,
} from '../types/api.js';
import {
  getDefaultPermissionMode,
  isProductPermissionMode,
  type ProductPermissionMode,
} from '../permissions/permission-mode.js';
import { resolveEffectivePermissionMode } from '../permissions/security-profile.js';
import { sseHeaders } from '../http/sse.js';
import { destroySession } from '../runs/session-destroy.js';
import { runningRunIdsBySession } from '../runs/session-runs.js';
import {
  dispatchTurn,
  parseTurnBody,
  TurnHttpError,
  type ParsedTurnBody,
} from '../rooms/dispatch-turn.js';
import { asyncRoute } from '../http/async-route.js';
import { runDto } from '../db/dto.js';
import { resolveWorkspaceForRequest } from '../workspaces/workspace-service.js';
import {
  resolveNewSessionPermissionMode,
  resolveNewSessionRuntime,
} from '../workspaces/workspace-defaults.js';
import { titleFromPrompt } from '../runs/session-title.js';
import {
  isValidModelParameters,
  normalizeModel,
  normalizeModelParameters,
  parseStoredModelParameters,
} from '../db/model-selection.js';
import {
  resolveEffectiveStoredPermissionMode,
} from '../permissions/security-profile.js';

function sessionDto(
  ctx: AppContext,
  s: SessionRow,
  runningRunIds: readonly string[] = [],
  scheduledTaskCount = 0,
  directAgentNames?: ReadonlyMap<string, string>,
): SessionDto {
  const runningRunId = runningRunIds[0] ?? null;
  const directAgentId = s.direct_agent_id ?? null;
  const directAgentName = directAgentId
    ? directAgentNames
      ? (directAgentNames.get(directAgentId) ?? null)
      : (getAgent(ctx.db, directAgentId)?.name ?? null)
    : null;
  return {
    id: s.id,
    runtime: s.runtime,
    workspaceId: s.workspace_id,
    permissionMode: resolveEffectiveStoredPermissionMode(
      s.permission_mode,
      ctx.builtinConfig,
    ) as ProductPermissionMode,
    model: s.model,
    modelParameters: parseStoredModelParameters(s.model_parameters),
    cwd: s.cwd,
    title: s.title,
    createdAt: s.created_at,
    lastActiveAt: s.last_active_at,
    running: runningRunId !== null,
    runningRunId,
    runningRunIds: [...runningRunIds],
    scheduledTaskCount,
    purpose: s.purpose ?? null,
    directAgentId,
    directAgentName,
    planId: s.plan_id ?? null,
    memoryMode: s.memory_mode as SessionDto['memoryMode'],
  };
}

/** Command-task sessions are an internal detail; clients must not see them. */
function visibleSession(ctx: AppContext, id: string): SessionRow | undefined {
  const session = ctx.db.sessions.getSession(id);
  return session && session.kind === 'chat' ? session : undefined;
}

export function registerSessionRoutes(app: Express, ctx: AppContext): void {
  app.get('/api/sessions', (req, res) => {
    const workspaceId = typeof req.query.workspaceId === 'string' && req.query.workspaceId ? req.query.workspaceId : undefined;
    if (workspaceId && !ctx.db.workspaces.getWorkspace(workspaceId)) {
      res.status(404).json({ error: 'workspace not found', code: 'workspace_not_found' });
      return;
    }
    const running = runningRunIdsBySession(ctx);
    const taskCounts = ctx.db.workspaces.countScheduledTasksBySession();
    const rows = ctx.db.sessions.listSessions(workspaceId);
    const directAgentIds = rows
      .map((row) => row.direct_agent_id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
    const directAgentNames = ctx.db.agents.getAgentNamesByIds(directAgentIds);
    const sessions = rows.map((s) =>
      sessionDto(ctx, s, running.get(s.id) ?? [], taskCounts.get(s.id) ?? 0, directAgentNames),
    );
    res.json({ sessions });
  });

  /**
   * Create a chat session without starting a run.
   *
   * Interactive clients use this once, then drive every message through
   * `/turns` + the room stream. Keeping creation separate makes single-agent
   * sessions use the same send/reconnect path as group rooms.
   */
  app.post('/api/sessions', asyncRoute(async (req, res) => {
    const body = (req.body ?? {}) as {
      workspaceId?: unknown;
      runtime?: unknown;
      agentId?: unknown;
      /** Extra room members; requires `agentId` as the leader. */
      memberAgentIds?: unknown;
      permissionMode?: unknown;
      model?: unknown;
      modelParameters?: unknown;
      title?: unknown;
      /** Present → create and send the first turn in one request. */
      prompt?: unknown;
    };
    if (body.permissionMode !== undefined && !isProductPermissionMode(body.permissionMode)) {
      res.status(400).json({ error: 'permissionMode must be ask, acceptEdits or bypass', code: 'bad_request' });
      return;
    }
    if (body.modelParameters !== undefined && !isValidModelParameters(body.modelParameters)) {
      res.status(400).json({ error: 'modelParameters must be an object or null', code: 'bad_request' });
      return;
    }
    // Pure body validation runs before anything is written: a malformed first
    // turn must not create (then delete) a session row.
    let firstTurn: ParsedTurnBody | null = null;
    if (body.prompt !== undefined) {
      const parsed = parseTurnBody(req.body);
      if (parsed instanceof TurnHttpError) {
        res.status(parsed.status).json({ error: parsed.message, code: parsed.code });
        return;
      }
      firstTurn = parsed;
    }
    const workspace = resolveWorkspaceForRequest(
      ctx.db,
      typeof body.workspaceId === 'string' && body.workspaceId.trim() ? body.workspaceId.trim() : undefined,
    );
    if (!workspace) {
      res.status(404).json({ error: 'workspace not found', code: 'workspace_not_found' });
      return;
    }
    // Direct chat: the chosen assistant is the room's leader from the start.
    // An explicit agent wins over `runtime` — the agent already owns a backend.
    const requestedAgentId =
      typeof body.agentId === 'string' && body.agentId.trim() ? body.agentId.trim() : undefined;
    const agent = requestedAgentId ? getAgent(ctx.db, requestedAgentId) : undefined;
    if (requestedAgentId && (!agent || !agent.enabled)) {
      res.status(404).json({ error: 'agent not found or disabled', code: 'agent_not_found' });
      return;
    }
    if (agent && agent.workspaceId !== workspace.id) {
      res.status(400).json({ error: 'agent belongs to another workspace', code: 'cross_workspace' });
      return;
    }
    // Group creation is validated before any row is written: a bad member list
    // must not leave a half-created room behind.
    let memberAgentIds: string[] = [];
    if (body.memberAgentIds !== undefined) {
      if (
        !Array.isArray(body.memberAgentIds) ||
        body.memberAgentIds.some((value) => typeof value !== 'string')
      ) {
        res.status(400).json({
          error: 'memberAgentIds must be an array of agent ids',
          code: 'bad_request',
        });
        return;
      }
      const seen = new Set<string>();
      const members = [];
      for (const raw of body.memberAgentIds) {
        const id = (raw as string).trim();
        if (!id || id === agent?.id || seen.has(id)) continue;
        seen.add(id);
        const member = getAgent(ctx.db, id);
        if (!member || !member.enabled) {
          res.status(404).json({ error: `agent not found or disabled: ${id}`, code: 'agent_not_found' });
          return;
        }
        if (member.workspaceId !== workspace.id) {
          res.status(400).json({ error: 'agent belongs to another workspace', code: 'cross_workspace' });
          return;
        }
        members.push(member);
      }
      if (members.length > ROOM_MAX_MEMBERS - 1) {
        res.status(400).json({
          error: `a room holds at most ${ROOM_MAX_MEMBERS} agents including the leader`,
          code: 'room_full',
        });
        return;
      }
      memberAgentIds = members.map((item) => item.id);
    }
    const requestedRuntime =
      typeof body.runtime === 'string' && body.runtime ? body.runtime : undefined;
    const runtime = agent ? backendFor(agent) : resolveNewSessionRuntime(workspace, requestedRuntime);
    if (!agent) {
      const driver = ctx.registry.driver(runtime);
      if (!driver || driver.internal) {
        res.status(400).json({ error: `unknown runtime: ${runtime}`, code: 'unknown_runtime' });
        return;
      }
    } else if (agent.kind !== 'peer') {
      // A local assistant still needs its backend to be runnable right now.
      const driver = ctx.registry.driver(runtime);
      if (!driver || driver.internal) {
        res.status(400).json({ error: `unknown runtime: ${runtime}`, code: 'unknown_runtime' });
        return;
      }
    }
    const requestedPermissionMode: ProductPermissionMode = isProductPermissionMode(body.permissionMode)
      ? body.permissionMode
      : resolveNewSessionPermissionMode(
          workspace,
          undefined,
          getDefaultPermissionMode(ctx.db, ctx.config),
        );
    const permissionMode = resolveEffectivePermissionMode(requestedPermissionMode, ctx.builtinConfig);
    const model = normalizeModel(body.model);
    const modelParameters =
      body.modelParameters !== undefined ? normalizeModelParameters(body.modelParameters) : null;
    const promptTitle = typeof body.title === 'string' ? body.title : '';
    const directAgentId = agent && !agent.isImplicit && memberAgentIds.length === 0 ? agent.id : null;
    const existingDirect = directAgentId
      ? ctx.db.sessions.findDirectBotSession(workspace.id, directAgentId)
      : undefined;
    const reusedDirect = existingDirect !== undefined;
    const session =
      existingDirect ??
      ctx.db.sessions.createSession({
        id: randomUUID(),
        runtime,
        workspaceId: workspace.id,
        permissionMode,
        model,
        modelParameters,
        cwd: agent?.cwd ?? workspace.path,
        title: promptTitle.trim() ? titleFromPrompt(promptTitle) : null,
        directAgentId,
      });
    if (!reusedDirect) {
      if (agent) adoptLeader(ctx.db, { id: session.id, workspaceId: workspace.id }, agent);
      if (memberAgentIds.length > 0) {
        try {
          for (const id of memberAgentIds) {
            addToSession(ctx.db, { id: session.id, workspaceId: workspace.id }, id);
          }
        } catch (err) {
          await destroySession(ctx, session.id);
          if (err instanceof AgentValidationError) {
            res.status(400).json({ error: err.message, code: err.code });
            return;
          }
          throw err;
        }
      }
    }

    // Optional first message: create-and-send in one round trip. Omitted by
    // older clients (and by "create a blank session" flows), which then send
    // their first turn through `/turns` as before.
    if (firstTurn) {
      try {
        const turn = await dispatchTurn(ctx, { session, workspace, ...firstTurn });
        res.status(reusedDirect ? 200 : 201).json({
          session: sessionDto(
            ctx,
            ctx.db.sessions.getSession(session.id) ?? session,
            [],
            ctx.db.workspaces.countScheduledTasksForSession(session.id),
          ),
          turn,
        });
      } catch (err) {
        if (err instanceof TurnHttpError) {
          // Only tear down a brand-new session created by this request; never
          // delete an existing 1:1 Bot session when one turn is rejected.
          if (!reusedDirect) await destroySession(ctx, session.id);
          res.status(err.status).json({ error: err.message, code: err.code });
          return;
        }
        // Unknown failure (DB, bug): keep the session so a retry can reuse it,
        // and let asyncRoute answer 500 instead of hanging the request.
        throw err;
      }
      return;
    }

    res.status(reusedDirect ? 200 : 201).json({
      session: sessionDto(
        ctx,
        ctx.db.sessions.getSession(session.id) ?? session,
        [],
        ctx.db.workspaces.countScheduledTasksForSession(session.id),
      ),
    });
  }));

  /**
   * Hand the default-answer role to an existing member. Reverses the original
   * "leader is fixed" rule; a running cabinet meeting stays on its host so the
   * orchestrator's routing cannot drift mid-meeting.
   */
  app.post('/api/sessions/:id/leader', (req, res) => {
    const session = visibleSession(ctx, req.params.id);
    if (!session) {
      res.status(404).json({ error: 'session not found', code: 'session_not_found' });
      return;
    }
    if (session.kind !== 'chat') {
      res.status(400).json({ error: 'only chat sessions have a leader', code: 'bad_request' });
      return;
    }
    if (session.direct_agent_id) {
      res.status(409).json({
        error: 'direct bot sessions have a fixed bot and cannot transfer leadership',
        code: 'direct_session',
      });
      return;
    }
    const body = (req.body ?? {}) as { agentId?: unknown };
    const agentId = typeof body.agentId === 'string' ? body.agentId.trim() : '';
    if (!agentId) {
      res.status(400).json({ error: 'agentId is required', code: 'bad_request' });
      return;
    }
    const agent = getAgent(ctx.db, agentId);
    if (!agent || !agent.enabled) {
      res.status(404).json({ error: 'agent not found or disabled', code: 'agent_not_found' });
      return;
    }
    if (session.workspace_id && agent.workspaceId !== session.workspace_id) {
      res.status(400).json({ error: 'agent belongs to another workspace', code: 'cross_workspace' });
      return;
    }
    const roster = ctx.db.agents.listSessionAgents(session.id);
    if (!roster.some((row) => row.agent_id === agent.id)) {
      res.status(409).json({
        error: 'the new leader must already be a room member',
        code: 'agent_not_member',
      });
      return;
    }
    if (ctx.db.agents.getSessionLeader(session.id)?.agent_id === agent.id) {
      res.json({ ok: true, leaderId: agent.id } satisfies SetSessionLeaderResponse);
      return;
    }
    const panel = ctx.db.turns.getPanelBySession(session.id);
    if (
      panel &&
      (panel.status === 'pending' ||
        panel.status === 'scouting' ||
        panel.status === 'debating' ||
        panel.status === 'synthesizing')
    ) {
      res.status(409).json({
        error: 'the leader cannot change while the meeting is running',
        code: 'panel_running',
      });
      return;
    }
    try {
      adoptLeader(ctx.db, { id: session.id, workspaceId: session.workspace_id }, agent);
    } catch (err) {
      if (err instanceof AgentValidationError) {
        res.status(400).json({ error: err.message, code: err.code });
        return;
      }
      throw err;
    }
    ctx.sessionNotifier?.publish(session.id, { type: 'members_changed', sessionId: session.id });
    res.json({ ok: true, leaderId: agent.id } satisfies SetSessionLeaderResponse);
  });

  app.get('/api/sessions/:id', (req, res) => {
    const s = visibleSession(ctx, req.params.id);
    if (!s) {
      res.status(404).json({ error: 'session not found', code: 'session_not_found' });
      return;
    }
    const running = runningRunIdsBySession(ctx);
    const messages = ctx.db.messages.listMessages(s.id);
    const taskByRun = ctx.db.turns.taskIdByRunForSession(s.id);
    const committedByTask = new Map(
      messages
        .filter((row) => row.role === 'assistant' && row.task_id && row.committed_seq !== null)
        .map((row) => [row.task_id!, row.committed_seq!] as const),
    );
    res.json({
      session: sessionDto(ctx, s, running.get(s.id) ?? [], ctx.db.workspaces.countScheduledTasksForSession(s.id)),
      roomSeq: ctx.db.sessions.maxRoomSeq(s.id),
      messages,
      runs: ctx.db.runs.listRuns(s.id).map((r) => {
        const effectiveTaskId = r.task_id ?? taskByRun.get(r.id) ?? null;
        return {
          ...runDto(r, s.workspace_id),
          taskId: effectiveTaskId,
          answerCommittedSeq: effectiveTaskId ? (committedByTask.get(effectiveTaskId) ?? null) : null,
        };
      }),
    });
  });

  /**
   * Session-scoped hint stream. Used by an open client to notice work started
   * elsewhere (another device) and title changes, without polling. The first
   * event is always a `state` snapshot, so a reconnect never has to guess what
   * it missed; nothing here is persisted.
   */
  app.get('/api/sessions/:id/events', (req, res) => {
    const s = visibleSession(ctx, req.params.id);
    if (!s) {
      res.status(404).json({ error: 'session not found', code: 'session_not_found' });
      return;
    }
    res.writeHead(200, sseHeaders());
    res.write(': connected\n\n');

    const send = (event: SessionEvent): void => {
      if (res.writableEnded) return;
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    const running = runningRunIdsBySession(ctx);
    send({
      type: 'state',
      session: sessionDto(ctx, s, running.get(s.id) ?? [], ctx.db.workspaces.countScheduledTasksForSession(s.id)),
    });

    const unsubscribe = ctx.sessionNotifier.subscribe(s.id, send);
    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(': keepalive\n\n');
    }, 15_000);
    res.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  // Rename a session.
  app.patch('/api/sessions/:id', (req, res) => {
    const s = visibleSession(ctx, req.params.id);
    if (!s) {
      res.status(404).json({ error: 'session not found', code: 'session_not_found' });
      return;
    }
    const body = (req.body ?? {}) as { title?: string };
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title) {
      res.status(400).json({ error: 'title is required', code: 'bad_request' });
      return;
    }
    ctx.db.sessions.setSessionTitle(s.id, title.slice(0, 200));
    ctx.sessionNotifier.publish(s.id, { type: 'session_updated', sessionId: s.id, title: title.slice(0, 200) });
    ctx.db.misc.audit('rename_session', s.id);
    const running = runningRunIdsBySession(ctx);
    const updated = ctx.db.sessions.getSession(s.id) as SessionRow;
    res.json({ ok: true, session: sessionDto(ctx, updated, running.get(s.id) ?? [], ctx.db.workspaces.countScheduledTasksForSession(updated.id)) });
  });

  // Switch the model used by this session's subsequent runs. An in-flight run
  // keeps the model it already started with; there is nothing to restart.
  app.patch('/api/sessions/:id/model', (req, res) => {
    const s = visibleSession(ctx, req.params.id);
    if (!s) {
      res.status(404).json({ error: 'session not found', code: 'session_not_found' });
      return;
    }
    const body = (req.body ?? {}) as { model?: unknown; modelParameters?: unknown };
    const hasModel = 'model' in body;
    const hasParameters = 'modelParameters' in body;
    if (!hasModel && !hasParameters) {
      res.status(400).json({ error: 'model or modelParameters is required', code: 'bad_request' });
      return;
    }
    if (hasModel && body.model !== null && typeof body.model !== 'string') {
      res.status(400).json({ error: 'model must be a string or null', code: 'bad_request' });
      return;
    }
    if (hasParameters && !isValidModelParameters(body.modelParameters)) {
      res.status(400).json({ error: 'modelParameters must be an object or null', code: 'bad_request' });
      return;
    }
    // Omitted fields keep their current value, so the clients can update the
    // model and its knobs independently.
    const model = hasModel ? normalizeModel(body.model) : normalizeModel(s.model);
    const modelParameters = hasParameters
      ? normalizeModelParameters(body.modelParameters)
      : parseStoredModelParameters(s.model_parameters);
    ctx.db.sessions.setSessionModelSelection(s.id, model, modelParameters);
    ctx.db.misc.audit('set_session_model', JSON.stringify({ sessionId: s.id, model, modelParameters }));
    const running = runningRunIdsBySession(ctx);
    const updated = ctx.db.sessions.getSession(s.id) as SessionRow;
    res.json({ ok: true, effective: 'next_run', session: sessionDto(ctx, updated, running.get(s.id) ?? [], ctx.db.workspaces.countScheduledTasksForSession(updated.id)) });
  });

  function sessionEndsPayload(ctx: AppContext, session: SessionRow): SessionEndsResponse {
    const scope = resolveSessionEndsScope(ctx.db, session);
    const rows = ctx.db.ends.listSessionEnds(session.id);
    const activeIds = new Set(scope.ends.map((end) => end.id));
    const reference = rows
      .filter((row) => row.role === 'reference' && !activeIds.has(row.end_id))
      .map((row) => ctx.db.ends.getEnd(row.end_id))
      .filter((end): end is EndRow => !!end && end.workspace_id === session.workspace_id);
    return {
      primaryEndId: scope.primary?.id ?? null,
      ends: [
        ...scope.ends.map((end) => ({ ...endDto(ctx, end), role: 'active' as const })),
        ...reference.map((end) => ({ ...endDto(ctx, end), role: 'reference' as const })),
      ],
    };
  }

  app.get('/api/sessions/:id/ends', (req, res) => {
    const s = visibleSession(ctx, req.params.id);
    if (!s) {
      res.status(404).json({ error: 'session not found', code: 'session_not_found' });
      return;
    }
    res.json(sessionEndsPayload(ctx, s));
  });

  app.put('/api/sessions/:id/ends', (req, res) => {
    const s = visibleSession(ctx, req.params.id);
    if (!s) {
      res.status(404).json({ error: 'session not found', code: 'session_not_found' });
      return;
    }
    const raw = (req.body ?? {})['endIds'];
    if (raw !== null && raw !== undefined && (!Array.isArray(raw) || raw.some((id) => typeof id !== 'string'))) {
      res.status(400).json({ error: 'endIds must be a string array or null', code: 'bad_request' });
      return;
    }
    // null / [] clears the narrowing and falls back to every active end.
    const endIds = Array.isArray(raw) ? (raw as string[]) : [];
    if (endIds.length > 0) {
      const workspace = s.workspace_id ? ctx.db.workspaces.getWorkspace(s.workspace_id) : undefined;
      if (!workspace) {
        res.status(404).json({ error: 'workspace not found', code: 'workspace_not_found' });
        return;
      }
      const valid = new Set(
        ctx.db
          .ends.listEnds(workspace.id)
          .filter((end) => end.status === 'active')
          .map((end) => end.id),
      );
      const invalid = endIds.find((id) => !valid.has(id));
      if (invalid) {
        res.status(400).json({ error: `end is not active in this workspace: ${invalid}`, code: 'end_not_allowed' });
        return;
      }
      ctx.db.ends.replaceSessionEnds(s.id, [...new Set(endIds)]);
    } else {
      ctx.db.ends.clearSessionEnds(s.id);
    }
    ctx.db.misc.audit('session_ends', JSON.stringify({ sessionId: s.id, endIds }));
    res.json(sessionEndsPayload(ctx, s));
  });

  // Delete a session, cancelling any in-flight run first so no child process is
  // left orphaned.
  app.delete('/api/sessions/:id', async (req, res) => {
    const s = visibleSession(ctx, req.params.id);
    if (!s) {
      res.status(404).json({ error: 'session not found', code: 'session_not_found' });
      return;
    }
    await destroySession(ctx, s.id);
    ctx.db.misc.audit('delete_session', s.id);
    res.json({ ok: true, id: s.id });
  });
}
