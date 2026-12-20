import type { Express, Response } from 'express';
import type { AppContext } from '../app/context.js';
import {
  addToSession,
  AgentValidationError,
  backendFor,
  createAgent,
  draftAgentDefinition,
  draftAgentFromIdea,
  DefinitionDraftError,
  getAgent,
  isValidHistoryRetentionDays,
  listAgents,
  listThreads,
  MAX_HISTORY_RETENTION_DAYS,
  MAX_SUMMARY_CHARS,
  MIN_HISTORY_RETENTION_DAYS,
  removeAgent,
  ROOM_MAX_MEMBERS,
  sessionRoster,
  updateAgent,
} from '../agents/index.js';
import type { Agent, AgentAvailability } from '../agents/index.js';
import { removeExposure } from '../peer/index.js';
import type { AgentTaskRow, WorkspaceRow } from '../db/db.js';
import type { ProductPermissionMode } from '../permissions/permission-mode.js';
import type {
  AgentProfileDetailDto,
  AgentProfileDto,
  SessionAgentDto,
} from '../types/api.js';
import { parseInboundPermissionMode } from '../permissions/permission-mode.js';
import { asyncRoute } from '../http/async-route.js';
import {
  cleanupNativeSessions,
  collectAgentNativeSessions,
  type OwnedNativeSession,
} from '../runs/native-session-cleanup.js';
import { destroySession } from '../runs/session-destroy.js';
import { pruneDirectBotHistory } from '../runs/direct-bot-retention.js';
import { log } from '../platform/log.js';

/**
 * Agent CRUD, room membership, and per-agent conversation resets.
 *
 * The list DTO deliberately omits the mechanism fields (`readOnly`, permission
 * ceiling, skills): those are the owner's view of the agent, not something an
 * `@` picker or another member needs. They appear on the detail endpoint, which
 * is the one an editor uses.
 */

/**
 * Shapes below mirror the wire contract in `types/api.ts` — that file is the
 * source of truth (Desktop imports it directly), so the routes only assemble it.
 */
type SessionThread = ReturnType<typeof listThreads>[number];

/**
 * One member as the roster reports it. Shared with the expanded-detail route so
 * the two cannot disagree about `hasContext` or which task is "current".
 */
function sessionAgentEntry(
  ctx: AppContext,
  sessionId: string,
  row: { agent: Agent; role: 'leader' | 'member' },
  thread: SessionThread | undefined,
  task: { id: string; status: 'queued' | 'running' } | null,
  availability: AgentAvailability,
): SessionAgentDto {
  return {
    ...agentSummaryDto(row.agent, availability),
    role: row.role,
    // Whether this agent already has its own conversation here — what the
    // "reset context" action operates on. Builtin (including the implicit
    // builtin runtime agents) keeps its transcript in the native tables, so it
    // has no provider id to look at.
    hasContext:
      threadCount(thread) ||
      ((row.agent.kind === 'builtin' || row.agent.runtime === 'builtin') &&
        ctx.db.agents.hasNativeTranscript(sessionId, row.agent.id)),
    taskStatus: task?.status ?? null,
    taskId: task?.id ?? null,
  };
}

/** A running task wins over a queued one: it is what "stop this agent" means. */
function currentTask(tasks: AgentTaskRow[]): AgentTaskRow | null {
  return tasks.find((task) => task.status === 'running') ?? tasks[0] ?? null;
}

/** The two-state summary the roster field and detail DTO both carry. */
function taskRef(task: AgentTaskRow | null): { id: string; status: 'queued' | 'running' } | null {
  if (!task) return null;
  return { id: task.id, status: task.status === 'running' ? 'running' : 'queued' };
}

function agentSummaryDto(agent: Agent, availability: AgentAvailability): AgentProfileDto {
  return {
    id: agent.id,
    name: agent.name,
    // Empty summary falls back to the name so a picker never renders a blank row.
    summary: agent.summary || agent.name,
    avatar: agent.avatar,
    kind: agent.kind,
    backend: backendFor(agent),
    heavy: agent.heavy,
    enabled: agent.enabled,
    online: availability.online,
    available: availability.available,
    readOnly: agent.readOnly,
    ...(agent.kind === 'peer' ? { peerAccess: agent.peerAccess } : {}),
    historyRetentionDays: agent.historyRetentionDays,
    isImplicit: agent.isImplicit,
    templateBotKey: agent.templateBotKey,
  };
}

function agentDetailDto(agent: Agent): AgentProfileDetailDto {
  return {
    ...agentSummaryDto(agent, { enabled: agent.enabled, online: true, available: agent.enabled }),
    workspaceId: agent.workspaceId,
    instructions: agent.instructions,
    model: agent.model,
    modelParameters: agent.modelParameters,
    cwd: agent.cwd,
    extraDirs: agent.extraDirs,
    readOnly: agent.readOnly,
    permissionCeiling: agent.permissionCeiling,
    skills: agent.skills,
    budget: agent.budget,
    peerId: agent.peerId,
    remoteAgentId: agent.remoteAgentId,
    version: agent.version,
    isImplicit: agent.isImplicit,
    createdAt: agent.createdAt,
    updatedAt: agent.updatedAt,
  };
}

function sendAgentError(res: Response, err: unknown): void {
  if (err instanceof AgentValidationError) {
    const status =
      err.code === 'not_found'
        ? 404
        : err.code === 'leader_required' ||
            err.code === 'room_full' ||
            err.code === 'run_in_progress' ||
            err.code === 'direct_session'
          ? 409
          : 400;
    res.status(status).json({ error: err.message, code: err.code });
    return;
  }
  res.status(500).json({ error: err instanceof Error ? err.message : String(err), code: 'internal_error' });
}

function workspaceOr404(ctx: AppContext, id: string, res: Response): WorkspaceRow | null {
  const workspace = ctx.db.workspaces.getWorkspace(id);
  if (!workspace) {
    res.status(404).json({ error: `workspace not found: ${id}`, code: 'workspace_not_found' });
    return null;
  }
  return workspace;
}

/**
 * Whether the agent can run right now. Only the runtime kind needs a probe; a
 * builtin agent is available whenever a provider is configured, and a disabled
 * agent is never available regardless of what the CLI says.
 */
async function availabilityOf(ctx: AppContext, agent: Agent): Promise<AgentAvailability> {
  if (!agent.enabled) return { enabled: false, online: false, available: false, reason: 'disabled' };
  if (agent.kind === 'peer') {
    const peer = agent.peerId ? ctx.db.peers.getPeer(agent.peerId) : undefined;
    if (!peer || peer.direction !== 'out' || !peer.token_cipher) {
      return { enabled: true, online: false, available: false, reason: 'peer_not_connected' };
    }
    // No live probe here: the roster must not fan out network calls. A run or
    // manual probe refreshes `last_seen_at`, so five minutes is the same
    // freshness window the connections list uses.
    const online = peer.last_seen_at !== null && Date.now() - peer.last_seen_at < 5 * 60 * 1000;
    return {
      enabled: true,
      online,
      available: online,
      ...(online ? {} : { reason: 'peer_offline' }),
    };
  }
  // Builtin has no executable to probe, but it still needs a configured
  // provider with at least one enabled model. Treat it like any other runtime
  // so the @ picker cannot offer an assistant that is guaranteed to fail.
  const runtime = agent.kind === 'builtin' ? 'builtin' : (agent.runtime ?? '');
  const detection = ctx.registry.detection(runtime) ?? (await ctx.registry.detect(runtime, process.env));
  if (!detection?.available) {
    return { enabled: true, online: false, available: false, reason: detection?.error ?? 'runtime_unavailable' };
  }
  return { enabled: true, online: true, available: true };
}

/**
 * Mounted under `/api/agent-profiles` for the definition resource and
 * `/api/workspaces/:id/agents` for the listing, deliberately *not* under
 * `/api/agents` — that path already means "the runtime plugins we can drive"
 * and overloading it would make `GET /api/agents/claude` ambiguous.
 */
export function registerAgentsRoutes(app: Express, ctx: AppContext): void {
  app.get('/api/workspaces/:id/agents', async (req, res) => {
    const workspace = workspaceOr404(ctx, req.params.id!, res);
    if (!workspace) return;
    // The user's catalogue of assistants, not the daemon's inventory. Implicit
    // agents are the internal stand-ins created for sessions that predate agent
    // definitions; they are not user-authored, so they never appear here.
    // `?includeImplicit=1` exists for diagnostics only.
    //
    // Filter *before* probing: indexing availability by the unfiltered list
    // would hand every agent the previous one's online state as soon as a row
    // is skipped.
    const visible = listAgents(ctx.db, workspace.id)
      .filter((agent) => !agent.isImplicit || req.query.includeImplicit === '1')
      // Cabinet members are panel-local, not part of the user's assistant bench.
      .filter((agent) => !agent.panelId || req.query.includePanel === '1')
      .filter((agent) => agent.enabled || req.query.includeDisabled === '1');
    const availability = await Promise.all(visible.map((agent) => availabilityOf(ctx, agent)));
    res.json({
      agents: visible.map((agent, index) => agentSummaryDto(agent, availability[index]!)),
    });
  });

  app.post('/api/workspaces/:id/agents', (req, res) => {
    const workspace = workspaceOr404(ctx, req.params.id!, res);
    if (!workspace) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (
      body.historyRetentionDays !== undefined &&
      !isValidHistoryRetentionDays(body.historyRetentionDays)
    ) {
      res.status(400).json({
        error: `historyRetentionDays must be null or an integer between ${MIN_HISTORY_RETENTION_DAYS} and ${MAX_HISTORY_RETENTION_DAYS}`,
        code: 'bad_request',
      });
      return;
    }
    let requestedCeiling: ProductPermissionMode | undefined;
    if (body.permissionCeiling !== undefined) {
      const parsed = parseInboundPermissionMode(body.permissionCeiling);
      if (!parsed) {
        res.status(400).json({
          error: 'permissionCeiling must be readOnly, auto or bypass',
          code: 'bad_request',
        });
        return;
      }
      requestedCeiling = parsed;
    }
    try {
      const readOnly = body.readOnly === true;
      const agent = createAgent(ctx.db, workspace, {
        workspaceId: workspace.id,
        name: String(body.name ?? ''),
        summary: typeof body.summary === 'string' ? body.summary : undefined,
        avatar: typeof body.avatar === 'string' ? body.avatar : null,
        kind: body.kind === 'builtin' || body.kind === 'peer' ? body.kind : 'runtime',
        runtime: typeof body.runtime === 'string' ? body.runtime : null,
        peerId: typeof body.peerId === 'string' ? body.peerId : null,
        remoteAgentId: typeof body.remoteAgentId === 'string' ? body.remoteAgentId : null,
        model: typeof body.model === 'string' ? body.model : null,
        modelParameters:
          body.modelParameters && typeof body.modelParameters === 'object'
            ? (body.modelParameters as Record<string, string>)
            : null,
        instructions: typeof body.instructions === 'string' ? body.instructions : '',
        cwd: typeof body.cwd === 'string' ? body.cwd : null,
        extraDirs: Array.isArray(body.extraDirs) ? body.extraDirs.map(String) : null,
        readOnly,
        // Writable Bots follow the session's permission mode by default instead
        // of silently clamping `auto`/`bypass` sessions. Read-only Bots are
        // always clamped to `readOnly`.
        permissionCeiling: readOnly ? 'readOnly' : (requestedCeiling ?? 'bypass'),
        skills: Array.isArray(body.skills) ? body.skills.map(String) : null,
        budget:
          body.budget && typeof body.budget === 'object' ? (body.budget as { maxSteps?: number; maxToolCalls?: number }) : null,
        historyRetentionDays:
          body.historyRetentionDays === undefined ? null : (body.historyRetentionDays as number | null),
        heavy: body.heavy === true,
        enabled: body.enabled !== false,
      });
      res.status(201).json({ agent: agentDetailDto(agent), maxSummaryChars: MAX_SUMMARY_CHARS });
    } catch (err) {
      sendAgentError(res, err);
    }
  });

  /**
   * Draft an assistant's long-form definition from its name/summary, optionally
   * grounded in the workspace's own facts (ends, knowledge titles, top dirs).
   * One tool-free completion; nothing is persisted — the client fills the editor.
   */
  app.post(
    '/api/workspaces/:id/agent-definition-draft',
    asyncRoute(async (req, res) => {
      const workspace = workspaceOr404(ctx, req.params.id!, res);
      if (!workspace) return;
      const body = (req.body ?? {}) as {
        name?: unknown;
        summary?: unknown;
        includeWorkspace?: unknown;
      };
      try {
        const result = await draftAgentDefinition(ctx, {
          workspaceId: workspace.id,
          name: typeof body.name === 'string' ? body.name : '',
          summary: typeof body.summary === 'string' ? body.summary : undefined,
          includeWorkspace: body.includeWorkspace === true,
        });
        res.json(result);
      } catch (err) {
        if (err instanceof DefinitionDraftError) {
          res.status(err.status).json({ error: err.message, code: err.code });
          return;
        }
        throw err;
      }
    }),
  );

  /** Draft a whole assistant (name/summary/definition) from a free-form idea. */
  app.post(
    '/api/workspaces/:id/agent-draft',
    asyncRoute(async (req, res) => {
      const workspace = workspaceOr404(ctx, req.params.id!, res);
      if (!workspace) return;
      const body = (req.body ?? {}) as { idea?: unknown; includeWorkspace?: unknown };
      try {
        const result = await draftAgentFromIdea(ctx, {
          workspaceId: workspace.id,
          idea: typeof body.idea === 'string' ? body.idea : '',
          includeWorkspace: body.includeWorkspace === true,
        });
        res.json(result);
      } catch (err) {
        if (err instanceof DefinitionDraftError) {
          res.status(err.status).json({ error: err.message, code: err.code });
          return;
        }
        throw err;
      }
    }),
  );

  app.get('/api/agent-profiles/:id', (req, res) => {
    const agent = getAgent(ctx.db, req.params.id!);
    if (!agent) {
      res.status(404).json({ error: 'agent not found', code: 'not_found' });
      return;
    }
    res.json({ agent: agentDetailDto(agent) });
  });

  app.patch('/api/agent-profiles/:id', (req, res) => {
    const agent = getAgent(ctx.db, req.params.id!);
    if (!agent) {
      res.status(404).json({ error: 'agent not found', code: 'not_found' });
      return;
    }
    const workspace = workspaceOr404(ctx, agent.workspaceId, res);
    if (!workspace) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (
      body.historyRetentionDays !== undefined &&
      !isValidHistoryRetentionDays(body.historyRetentionDays)
    ) {
      res.status(400).json({
        error: `historyRetentionDays must be null or an integer between ${MIN_HISTORY_RETENTION_DAYS} and ${MAX_HISTORY_RETENTION_DAYS}`,
        code: 'bad_request',
      });
      return;
    }
    // A backend switch drops every thread's provider conversation (they cannot
    // be resumed on another runtime). Read them first; after the update the
    // cleanup deletes only those no longer referenced, so a patch that keeps
    // the backend deletes nothing. Only `kind` / `runtime` can change the
    // backend, so other patches skip the scan entirely.
    const mayChangeBackend = body.kind !== undefined || body.runtime !== undefined;
    const ownedBefore: OwnedNativeSession[] = mayChangeBackend
      ? ctx.db.agents
          .listSessionsForAgent(agent.id)
          .flatMap((sessionId) => collectAgentNativeSessions(ctx, sessionId, agent.id))
      : [];
    let requestedPatchCeiling: ProductPermissionMode | undefined;
    if (body.permissionCeiling !== undefined) {
      const parsed = parseInboundPermissionMode(body.permissionCeiling);
      if (!parsed) {
        res.status(400).json({
          error: 'permissionCeiling must be readOnly, auto or bypass',
          code: 'bad_request',
        });
        return;
      }
      requestedPatchCeiling = parsed;
    }
    const nextReadOnly = typeof body.readOnly === 'boolean' ? body.readOnly : agent.readOnly;
    try {
      const updated = updateAgent(ctx.db, workspace, agent.id, {
        ...(typeof body.name === 'string' ? { name: body.name } : {}),
        ...(typeof body.summary === 'string' ? { summary: body.summary } : {}),
        ...(body.avatar === null || typeof body.avatar === 'string' ? { avatar: body.avatar } : {}),
        ...(body.kind === 'builtin' || body.kind === 'runtime' || body.kind === 'peer'
          ? { kind: body.kind }
          : {}),
        ...(body.runtime === null || typeof body.runtime === 'string' ? { runtime: body.runtime } : {}),
        ...(body.model === null || typeof body.model === 'string' ? { model: body.model } : {}),
        ...(typeof body.instructions === 'string' ? { instructions: body.instructions } : {}),
        ...(body.cwd === null || typeof body.cwd === 'string' ? { cwd: body.cwd } : {}),
        ...(Array.isArray(body.extraDirs) ? { extraDirs: body.extraDirs.map(String) } : {}),
        ...(typeof body.readOnly === 'boolean' ? { readOnly: body.readOnly } : {}),
        ...(nextReadOnly
          ? { permissionCeiling: 'readOnly' as ProductPermissionMode }
          : requestedPatchCeiling !== undefined
            ? { permissionCeiling: requestedPatchCeiling }
            : body.readOnly === false && agent.readOnly && agent.permissionCeiling === 'readOnly'
              ? { permissionCeiling: 'bypass' as ProductPermissionMode }
              : {}),
        ...(Array.isArray(body.skills) ? { skills: body.skills.map(String) } : {}),
        ...(body.modelParameters === null
          ? { modelParameters: null }
          : body.modelParameters && typeof body.modelParameters === 'object'
            ? { modelParameters: body.modelParameters as Record<string, string> }
            : {}),
        ...(body.budget === null
          ? { budget: null }
          : body.budget && typeof body.budget === 'object'
            ? { budget: body.budget as { maxSteps?: number; maxToolCalls?: number } }
            : {}),
        ...(body.historyRetentionDays !== undefined
          ? { historyRetentionDays: body.historyRetentionDays as number | null }
          : {}),
        ...(typeof body.heavy === 'boolean' ? { heavy: body.heavy } : {}),
        ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
      });
      // Notify open rooms that hold this agent so their roster badges and
      // leader model pickers reflect the updated name/runtime right away.
      for (const sessionId of ctx.db.agents.listSessionsForAgent(updated.id)) {
        ctx.sessionNotifier?.publish(sessionId, { type: 'members_changed', sessionId });
      }
      if (
        updated.historyRetentionDays !== null &&
        updated.historyRetentionDays !== agent.historyRetentionDays
      ) {
        setImmediate(() => {
          void pruneDirectBotHistory(ctx).catch((err) => {
            log.warn('direct-bot retention pass failed', err);
          });
        });
      }
      void cleanupNativeSessions(ctx, ownedBefore);
      res.json({ agent: agentDetailDto(updated) });
    } catch (err) {
      sendAgentError(res, err);
    }
  });

  app.delete('/api/agent-profiles/:id', asyncRoute(async (req, res) => {
    const id = req.params.id!;
    try {
      const existing = getAgent(ctx.db, id);
      if (!existing) {
        throw new AgentValidationError('not_found', `no agent ${id}`);
      }
      if (existing.isImplicit) {
        throw new AgentValidationError('invalid_agent', 'implicit runtime agent cannot be deleted');
      }
      // If this Bot still leads any non-direct (group/cabinet) room, refuse
      // before touching its own 1:1 direct-bot sessions. Also refuse if it is
      // actively running as a member of any non-direct room.
      const boundSessions = ctx.db.agents.listSessionsForAgent(id);
      const directSessionIdSet = new Set<string>(
        ctx.db.sessions
          .listDirectBotSessions()
          .filter((session) => session.direct_agent_id === id)
          .map((session) => session.id),
      );
      const memberSessions: string[] = [];
      for (const sessionId of boundSessions) {
        const session = ctx.db.sessions.getSession(sessionId);
        const isLeader = ctx.db.agents.getSessionLeader(sessionId)?.agent_id === id;
        if (session?.direct_agent_id === id) {
          directSessionIdSet.add(sessionId);
          continue;
        }
        if (isLeader) {
          throw new AgentValidationError(
            'leader_required',
            'this agent is a room leader; hand the room to another agent before removing it',
          );
        }
        const busy =
          ctx.db.turns.listOpenTasks(sessionId).some((task) => task.agent_id === id) ||
          ctx.db.runs.listRunningRunsForAgent(sessionId, id).length > 0;
        if (busy) {
          res.status(409).json({
            error: 'this agent is still working in a room; wait for it to finish before deleting',
            code: 'run_in_progress',
          });
          return;
        }
        memberSessions.push(sessionId);
      }
      const discardedMemberSessions: OwnedNativeSession[] = [];
      for (const sessionId of memberSessions) {
        discardedMemberSessions.push(...collectAgentNativeSessions(ctx, sessionId, id));
      }
      // 1:1 direct-bot sessions cannot hand leadership away; deleting the Bot
      // cleanly tears down its own direct session(s) with it.
      for (const sessionId of directSessionIdSet) {
        await destroySession(ctx, sessionId, 'bot deleted');
      }
      // Re-check leader and busy constraints after awaiting async session
      // teardown so a concurrent room join/handoff or turn dispatch cannot be
      // clobbered mid-delete.
      for (const sessionId of ctx.db.agents.listSessionsForAgent(id)) {
        const session = ctx.db.sessions.getSession(sessionId);
        if (session?.direct_agent_id === id) continue;
        if (ctx.db.agents.getSessionLeader(sessionId)?.agent_id === id) {
          throw new AgentValidationError(
            'leader_required',
            'this agent is a room leader; hand the room to another agent before removing it',
          );
        }
        const busy =
          ctx.db.turns.listOpenTasks(sessionId).some((task) => task.agent_id === id) ||
          ctx.db.runs.listRunningRunsForAgent(sessionId, id).length > 0;
        if (busy) {
          res.status(409).json({
            error: 'this agent is still working in a room; wait for it to finish before deleting',
            code: 'run_in_progress',
          });
          return;
        }
      }
      removeAgent(ctx.db, id);
      // `agents/` cannot import `peer/`; the composition point does the
      // cross-domain cleanup. A deleted agent must not linger in /peer/info.
      removeExposure(ctx.db, id);
      void cleanupNativeSessions(ctx, discardedMemberSessions);
      res.status(204).end();
    } catch (err) {
      sendAgentError(res, err);
    }
  }));

  // ── room membership ──────────────────────────────────────────────

  app.get('/api/sessions/:id/agents', async (req, res) => {
    const session = ctx.db.sessions.getSession(req.params.id!);
    if (!session) {
      res.status(404).json({ error: 'session not found', code: 'session_not_found' });
      return;
    }
    const roster = sessionRoster(ctx.db, session.id);
    const threads = new Map(listThreads(ctx.db, session.id).map((thread) => [thread.agentId, thread]));
    // Live work per member, so the roster can say "正在回答" instead of only
    // whether the definition exists.
    const tasksByAgent = new Map<string, AgentTaskRow[]>();
    for (const task of ctx.db.turns.listOpenTasks(session.id)) {
      const list = tasksByAgent.get(task.agent_id);
      if (list) list.push(task);
      else tasksByAgent.set(task.agent_id, [task]);
    }
    // Probe the members too: the roster is where the user decides who to @, so
    // "available" must mean the same thing it does in the workspace list.
    const availability = await Promise.all(roster.map((row) => availabilityOf(ctx, row.agent)));
    res.json({
      leaderId: roster.find((row) => row.role === 'leader')?.agent.id ?? null,
      agents: roster.map((row, index) =>
        sessionAgentEntry(
          ctx,
          session.id,
          row,
          threads.get(row.agent.id),
          taskRef(currentTask(tasksByAgent.get(row.agent.id) ?? [])),
          availability[index]!,
        ),
      ),
      // Clients grey out "add" against this instead of guessing the constant.
      capacity: { used: roster.length, max: ROOM_MAX_MEMBERS },
    });
  });

  /** One member's expanded row: current task, last answer, and its conversation. */
  app.get('/api/sessions/:id/agents/:agentId', async (req, res) => {
    const session = ctx.db.sessions.getSession(req.params.id!);
    if (!session) {
      res.status(404).json({ error: 'session not found', code: 'session_not_found' });
      return;
    }
    const roster = sessionRoster(ctx.db, session.id);
    const row = roster.find((entry) => entry.agent.id === req.params.agentId);
    if (!row) {
      // Distinct from the server's generic 404: the client must be able to tell
      // "this member was removed" apart from "this daemon has no such endpoint".
      res
        .status(404)
        .json({ error: 'agent is not a member of this session', code: 'agent_not_in_session' });
      return;
    }
    const thread = listThreads(ctx.db, session.id).find((item) => item.agentId === row.agent.id);
    const task = currentTask(
      ctx.db.turns.listOpenTasks(session.id).filter((item) => item.agent_id === row.agent.id),
    );
    const availability = await availabilityOf(ctx, row.agent);
    const entry = sessionAgentEntry(ctx, session.id, row, thread, taskRef(task), availability);
    const last = ctx.db.messages.lastCommittedMessageForAgent(session.id, row.agent.id);
    const builtin = row.agent.kind === 'builtin' || row.agent.runtime === 'builtin';
    const stats = builtin && thread ? ctx.db.messages.nativeTranscriptStats(thread.id) : null;
    const now = Date.now();
    res.json({
      agent: entry,
      task: task
        ? {
            id: task.id,
            source: task.source,
            status: task.status === 'running' ? 'running' : 'queued',
            createdAt: task.created_at,
            startedAt: task.started_at,
            elapsedMs: Math.max(0, now - (task.started_at ?? task.created_at)),
          }
        : null,
      lastSpoke: last
        ? { messageId: last.id, committedSeq: last.committed_seq, at: last.created_at }
        : null,
      context: {
        cwd: thread?.cwd ?? row.agent.cwd ?? session.cwd ?? null,
        backend: thread?.backend ?? backendFor(row.agent),
        model: thread?.modelSnapshot ?? session.model ?? row.agent.model ?? null,
        messageCount: stats?.messageCount ?? null,
        compactionCount: stats?.compactionCount ?? null,
        lastCompactedAt: stats?.lastCompactedAt ?? null,
      },
    });
  });

  app.post('/api/sessions/:id/agents', (req, res) => {
    const session = ctx.db.sessions.getSession(req.params.id!);
    if (!session) {
      res.status(404).json({ error: 'session not found', code: 'session_not_found' });
      return;
    }
    if (session.direct_agent_id) {
      res.status(409).json({
        error: 'direct bot sessions do not allow adding other bots',
        code: 'direct_session',
      });
      return;
    }
    const body = (req.body ?? {}) as { agentId?: unknown };
    const agentId = typeof body.agentId === 'string' ? body.agentId : '';
    try {
      addToSession(ctx.db, { id: session.id, workspaceId: session.workspace_id }, agentId);
      ctx.sessionNotifier?.publish(session.id, { type: 'members_changed', sessionId: session.id });
      res.status(204).end();
    } catch (err) {
      sendAgentError(res, err);
    }
  });

  app.delete('/api/sessions/:id/agents/:agentId', (req, res) => {
    const session = ctx.db.sessions.getSession(req.params.id!);
    if (!session) {
      res.status(404).json({ error: 'session not found', code: 'session_not_found' });
      return;
    }
    // The leader still cannot be removed directly: hand the role to another
    // member first, then this row becomes an ordinary member.
    if (ctx.db.agents.getSessionLeader(session.id)?.agent_id === req.params.agentId) {
      res.status(409).json({
        error: 'this agent is the room leader; transfer leadership before removing it',
        code: 'leader_required',
      });
      return;
    }
    ctx.db.agents.deleteSessionAgent(session.id, req.params.agentId!);
    ctx.sessionNotifier?.publish(session.id, { type: 'members_changed', sessionId: session.id });
    res.status(204).end();
  });

  /**
   * Reset one agent's conversation in this session.
   *
   * This clears paboot's own thread binding only. A runtime may keep its own
   * memory outside paboot (Claude Code stores a per-directory memory), and that
   * is out of reach here — the route name says "reset", not "erase".
   */
  app.post('/api/sessions/:id/agents/:agentId/reset-context', (req, res) => {
    const session = ctx.db.sessions.getSession(req.params.id!);
    if (!session) {
      res.status(404).json({ error: 'session not found', code: 'session_not_found' });
      return;
    }
    const agentId = req.params.agentId!;
    const thread = ctx.db.agents.getAgentThread(session.id, agentId);
    const nativeThread = ctx.db.messages.getNativeThreadForSession(session.id, agentId);
    if (!thread && !nativeThread) {
      res.status(404).json({ error: 'this agent has no conversation in the session', code: 'not_found' });
      return;
    }
    // A live run holds its thread id and keeps appending to the transcript —
    // deleting the thread underneath it would fail the run mid-step. Refuse
    // instead of silently corrupting it.
    const busy =
      ctx.db.turns.listOpenTasks(session.id).some((task) => task.agent_id === agentId) ||
      ctx.db.runs.listRunningRunsForAgent(session.id, agentId).length > 0;
    if (busy) {
      res.status(409).json({
        error: 'this agent is still working; wait for it to finish before resetting',
        code: 'run_in_progress',
      });
      return;
    }
    // Provider-backed runtimes keep a native session id; builtin keeps its own
    // transcript rows. Resetting must clear whichever one exists, and the
    // discarded provider conversation is deleted from the runtime too.
    const discarded = collectAgentNativeSessions(ctx, session.id, agentId);
    ctx.db.agents.clearAgentThreadByOwner(session.id, agentId);
    ctx.db.agents.clearNativeTranscriptByOwner(session.id, agentId);
    if (session.direct_agent_id === agentId) {
      ctx.db.messages.addCommittedMessage({
        sessionId: session.id,
        role: 'system',
        content: 'context_reset',
        agentId,
        turnId: null,
        taskId: null,
      });
    }
    void cleanupNativeSessions(ctx, discarded);
    res.status(204).end();
  });
}

/** `hasContext` means "this agent has a provider or peer conversation here". */
function threadCount(
  thread: { nativeSessionId: string | null; remoteThreadKey?: string | null } | undefined,
): boolean {
  return thread !== undefined && (thread.nativeSessionId !== null || Boolean(thread.remoteThreadKey));
}
