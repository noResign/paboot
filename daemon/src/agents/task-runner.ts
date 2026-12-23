import { randomUUID } from 'node:crypto';
import type { AppContext } from '../app/context.js';
import type { AgentTaskRow, SessionRow, WorkspaceRow } from '../db/db.js';
import {
  buildRoomProjectionDetailed,
  buildRoomSystem,
  ensureThread,
  findSummonMentions,
  getAgent,
  getLeader,
  listSessionAgents,
  resolveSessionAgent,
} from './index.js';
import { backendFor } from './resolve.js';
import type { Agent, AgentThread } from './types.js';
import { startSessionRun, type RunSink } from '../runs/run-service.js';
import type { RunOutcome } from '../runtimes/engine.js';
import { log } from '../platform/log.js';
import type { NormalizedEvent, SseFrame } from '../types/api.js';

/**
 * Runs one `agent_tasks` row to completion.
 *
 * This is where the room's concurrency actually happens: every task owns one
 * run, runs start independently, and nothing waits for a sibling. The turn is
 * not a barrier — the only coordination is the commit step, which is what gives
 * the timeline its order.
 *
 * Three rules this file exists to keep:
 *   1. **The user's message is already committed** before any task runs, so an
 *      agent always sees what was asked.
 *   2. **A task's content is committed, not streamed.** Streaming text lives in
 *      `events`; only the final text becomes a `messages` row. Committing early
 *      would put a half-written answer on the timeline at a position it later
 *      has to move from.
 *   3. **A failure does not cancel siblings.** One agent failing is a fact about
 *      that agent, not a verdict on the turn.
 */

/**
 * Executes a peer agent. Injected by the composition point (`routes/room`) so
 * `agents/` never imports `peer/` — the dependency would be a cycle and would
 * break the module's "knows nothing about transport" boundary.
 */
export type PeerTaskRunner = (
  ctx: AppContext,
  input: {
    session: SessionRow;
    workspace: WorkspaceRow;
    task: AgentTaskRow;
    agent: Agent;
    thread: AgentThread;
    roomContext?: string;
    roomSystem?: string;
    sink: RunSink;
  },
) => { runId: string; done: Promise<RunOutcome> };

export interface TaskRunnerDeps {
  /** Publish one room-multiplexed frame to every subscriber of the session. */
  publish(sessionId: string, taskId: string | null, agentId: string | null, frame: SseFrame): void;
  /** Set by the composition point; peer tasks fail closed when absent. */
  runPeerTask?: PeerTaskRunner;
}

export interface TaskOutcome {
  taskId: string;
  agentId: string;
  status: 'done' | 'failed' | 'cancelled';
  messageId: number | null;
  error: string | null;
}

/** Start every task of a turn; resolves when all of them reach a terminal state. */
export async function runTurn(
  ctx: AppContext,
  deps: TaskRunnerDeps,
  input: {
    session: SessionRow;
    workspace: WorkspaceRow;
    tasks: AgentTaskRow[];
    /** Workspace plan referenced by this turn; every task run gets it. */
    planId?: string | null;
    /** Force read-only execution for every task in this turn. */
    readOnly?: boolean;
    /** Space-manager tool scope override for auto-woken review turns. */
    spaceAdminMode?: 'full' | 'orchestrate_only' | 'read_only';
    delegationDepth?: number;
    delegationChainId?: string;
  },
): Promise<TaskOutcome[]> {
  // Started together on purpose: two agents answering one question should take
  // about as long as the slower one, not the sum of both.
  const followUps: Promise<TaskOutcome>[] = [];
  const outcomes = await Promise.all(
    input.tasks.map((task) =>
      runTask(ctx, deps, {
        session: input.session,
        workspace: input.workspace,
        task,
        planId: input.planId,
        readOnly: input.readOnly,
        spaceAdminMode: input.spaceAdminMode,
        delegationDepth: input.delegationDepth,
        delegationChainId: input.delegationChainId,
        followUps,
      }),
    ),
  );
  // Drain any depth-1/depth-2 follow-up summons or replies spawned during this
  // turn so callers (e.g. space-admin batch auto-summary) observe true turn completion.
  while (followUps.length > 0) {
    const batch = followUps.splice(0, followUps.length);
    const settled = await Promise.all(batch);
    outcomes.push(...settled);
  }
  return outcomes;
}

/**
 * Per-agent run queue.
 *
 * A turn may run several agents at once (including multiple writable Bots),
 * but one agent must never have two runs alive: both would resume the same
 * provider conversation and interleave their answers into one transcript. Two
 * turns (double-send, two devices) must queue rather than race. Runs for
 * *different* agents always start immediately in parallel.
 */
const agentQueuesByDb = new WeakMap<object, Map<string, Promise<unknown>>>();

function queueMapFor(db: object): Map<string, Promise<unknown>> {
  let map = agentQueuesByDb.get(db);
  if (!map) {
    map = new Map();
    agentQueuesByDb.set(db, map);
  }
  return map;
}

function serializeOnQueue<T>(
  queues: Map<string, Promise<unknown>>,
  key: string,
  fn: () => Promise<T>,
): Promise<T> {
  const previous = queues.get(key);
  const run = previous ? previous.then(fn, fn) : fn();
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  queues.set(key, tail);
  void tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return run;
}

export function runTask(
  ctx: AppContext,
  deps: TaskRunnerDeps,
  input: {
    session: SessionRow;
    workspace: WorkspaceRow;
    task: AgentTaskRow;
    planId?: string | null;
    readOnly?: boolean;
    spaceAdminMode?: 'full' | 'orchestrate_only' | 'read_only';
    delegationDepth?: number;
    delegationChainId?: string;
    followUps?: Promise<TaskOutcome>[];
  },
): Promise<TaskOutcome> {
  return serializeOnQueue(
    queueMapFor(ctx.db),
    `${input.session.id}:${input.task.agent_id}`,
    () => runTaskOnce(ctx, deps, input),
  );
}

async function runTaskOnce(
  ctx: AppContext,
  deps: TaskRunnerDeps,
  input: {
    session: SessionRow;
    workspace: WorkspaceRow;
    task: AgentTaskRow;
    planId?: string | null;
    readOnly?: boolean;
    spaceAdminMode?: 'full' | 'orchestrate_only' | 'read_only';
    delegationDepth?: number;
    delegationChainId?: string;
    followUps?: Promise<TaskOutcome>[];
  },
): Promise<TaskOutcome> {
  const { session, workspace, task } = input;
  // A queued task can be cancelled while it waits in the per-agent queue; the
  // row we were handed is the one from creation time. Re-read before doing any
  // work, or a cancelled task would still run when its predecessor finishes.
  const current = ctx.db.turns.getTask(task.id);
  if (!current || current.status !== 'queued') {
    return {
      taskId: task.id,
      agentId: task.agent_id,
      status: current?.status === 'cancelled' ? 'cancelled' : 'failed',
      messageId: current?.message_id ?? null,
      error: current?.error ?? 'task is no longer queued',
    };
  }
  const agent = getAgent(ctx.db, task.agent_id);
  if (!agent) {
    return failTaskBeforeRun(ctx, deps, session, task, task.agent_id, 'agent not found');
  }
  if (!agent.enabled) {
    return failTaskBeforeRun(ctx, deps, session, task, agent.id, 'agent is disabled');
  }

  const resolved = resolveSessionAgent(ctx.db, session, workspace);
  const thread = resolved?.agent.id === agent.id ? resolved.thread : ensureThread(ctx.db, session, agent, workspace);
  // Peer agents execute on another daemon and do not have a local driver.
  const driver = agent.kind === 'peer' ? undefined : ctx.registry.driver(backendFor(agent));
  if (agent.kind !== 'peer' && (!driver || driver.internal)) {
    return failTaskBeforeRun(
      ctx,
      deps,
      session,
      task,
      agent.id,
      `runtime not available: ${backendFor(agent)}`,
      thread.id,
    );
  }

  ctx.db.turns.updateTask(task.id, { status: 'running', startedAt: Date.now() });

  // One sink per task: the run's frames go out on the room stream tagged with the
  // agent that produced them, so clients can label the card without a lookup.
  const sink: RunSink = {
    roomSessionId: session.id,
    frame(frame) {
      deps.publish(session.id, task.id, agent.id, frame);
    },
  };

  // The turn owns the user's images; every task it starts — including a
  // supplement summoned from the leader's answer — sees the same set.
  const attachmentIds = ctx.db.turns.getTurnAttachmentIds(task.turn_id);

  // What the rest of the room said before this task's snapshot. Own messages
  // are excluded, so nothing here duplicates this agent's own thread.
  const projection = buildRoomProjectionDetailed(ctx.db, {
    sessionId: session.id,
    sessionTitle: session.title,
    agentId: agent.id,
    snapshotSeq: task.snapshot_seq ?? 0,
    sinceSeq: thread.lastSeenSeq,
  });
  const roomContext = projection?.text ?? null;
  // Peer content is untrusted only when it arrived *after* the newest user
  // message: a new explicit user turn clears text from earlier turns, while a
  // remote answer landing inside the current turn (e.g. a summoned peer's
  // reply) still taints a local follow-up task.
  const latestUserSeq = ctx.db.messages.latestUserCommittedSeq(session.id);
  const untrustedInput =
    projection !== null &&
    projection.hasPeerContent &&
    projection.lastPeerSeq > latestUserSeq;
  // The stable half (who is here) goes with the other cacheable context.
  const roomSystem = buildRoomSystem(ctx.db, {
    sessionId: session.id,
    selfAgentId: agent.id,
    // A remote leader answers directly; letting it summon local agents would
    // make a cross-machine call decide this room's local work.
    canSummon: task.source === 'leader_default' && agent.kind !== 'peer',
    canReplyToLeader: task.source === 'summon',
    mode: task.source === 'panel' ? 'panel' : undefined,
  });

  try {
    let handle: { runId: string; done: Promise<RunOutcome> };
    if (agent.kind === 'peer') {
      if (!deps.runPeerTask) {
        return failTaskBeforeRun(ctx, deps, session, task, agent.id, 'peer execution is not wired', thread.id);
      }
      handle = deps.runPeerTask(ctx, {
        session,
        workspace,
        task,
        agent,
        thread,
        roomContext: roomContext ?? undefined,
        roomSystem: roomSystem ?? undefined,
        sink,
      });
    } else {
      handle = startSessionRun(ctx, {
        session,
        workspace,
        prompt: task.prompt,
        driver: driver!,
        permissionMode: session.permission_mode as never,
        ...(input.readOnly ? { readOnly: true } : {}),
        ...(input.spaceAdminMode ? { spaceAdminMode: input.spaceAdminMode } : {}),
        ...(input.delegationDepth !== undefined ? { delegationDepth: input.delegationDepth } : {}),
        ...(input.delegationChainId ? { delegationChainId: input.delegationChainId } : {}),
        model: null,
        trigger: 'user',
        // The turn already committed the user's message before any task started.
        skipUserMessage: true,
        turnId: task.turn_id,
        taskId: task.id,
        agentTaskId: task.id,
        taskSource: task.source,
        planId: input.planId ?? null,
        ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
        roomContext: roomContext ?? undefined,
        roomSystem: roomSystem ?? undefined,
        ...(untrustedInput ? { untrustedInput: true } : {}),
        sink,
        agent,
        thread,
      });
    }
    ctx.db.turns.updateTask(task.id, { runId: handle.runId });
    // The projection is in this run's prompt; the next task for this agent only
    // needs what was committed after this point.
    ctx.db.agents.setAgentThreadSeenSeq(thread.id, task.snapshot_seq ?? 0);
    const outcome = await handle.done;
    const messageId = outcome.messageId ?? null;

    if (outcome.status === 'succeeded') {
      ctx.db.turns.updateTask(task.id, { status: 'done', endedAt: Date.now(), messageId });
      summonSupplements(ctx, deps, {
        session,
        workspace,
        task,
        agent,
        replyText: outcome.replyText ?? '',
        readOnly: input.readOnly,
        followUps: input.followUps,
      });
      return { taskId: task.id, agentId: agent.id, status: 'done', messageId, error: null };
    }

    const status = outcome.status === 'cancelled' ? 'cancelled' : 'failed';
    ctx.db.turns.updateTask(task.id, {
      status,
      endedAt: Date.now(),
      messageId,
      error: outcome.error ?? status,
    });
    return {
      taskId: task.id,
      agentId: agent.id,
      status,
      messageId,
      error: outcome.error ?? status,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log.warn(`task ${task.id} (${agent.name}) failed to start: ${message}`);
    ctx.db.turns.updateTask(task.id, { status: 'failed', endedAt: Date.now(), error: message });
    return { taskId: task.id, agentId: agent.id, status: 'failed', messageId: null, error: message };
  }
}

/**
 * Persist and publish a task that failed before a driver could start.
 *
 * Without a run row and a terminal room frame, the UI has no way to know the
 * task existed at all: the user sees a sent question and silence. This creates
 * the same failed-run record normal runs get, then publishes one terminal error
 * frame so live clients render an answer card with the reason.
 */
function failTaskBeforeRun(
  ctx: AppContext,
  deps: TaskRunnerDeps,
  session: SessionRow,
  task: AgentTaskRow,
  agentId: string,
  error: string,
  threadId: string | null = null,
): TaskOutcome {
  const now = Date.now();
  const runId = randomUUID();
  // Label the run with the agent's own backend. In a multi-runtime room the
  // session's runtime is the leader's, so using it here made a failed external
  // task look like it had run on builtin.
  const failedAgent = getAgent(ctx.db, agentId);
  ctx.db.runs.createRun({
    id: runId,
    sessionId: session.id,
    runtime: failedAgent ? backendFor(failedAgent) : session.runtime,
    model: null,
    prompt: task.prompt,
    status: 'failed',
    taskId: task.id,
    trigger: 'user',
    agentId,
    threadId,
    turnId: task.turn_id,
  });
  ctx.db.runs.updateRun(runId, { status: 'failed', endedAt: now, error });
  ctx.db.turns.updateTask(task.id, {
    status: 'failed',
    runId,
    startedAt: now,
    endedAt: now,
    error,
  });
  deps.publish(session.id, task.id, agentId, {
    runId,
    seq: 1,
    event: { type: 'error', code: 'task_failed', message: error, terminal: true },
  });
  return { taskId: task.id, agentId, status: 'failed', messageId: null, error };
}

/** One leader turn may summon at most this many supplements (11-router §B4). */
export const MAX_SUMMONS = 3;

/** At most this many leader replies can be created under one turn. */
export const MAX_LEADER_REPLIES = 3;

/** Hard cap across every task in one turn (leader, mentions, summons, replies). */
export const MAX_TASKS_PER_TURN = 8;

/**
 * Create bounded follow-up tasks after an answer commits.
 *
 * Allowed edges, depth 2 at most:
 *   user/leader_default → leader summons members (`summon`, ≤3)
 *   member (`summon`, parent not a summon) → member replies once to the leader
 *     (`reply`) **and/or** summons one member who has not spoken this turn
 *   second-level summon (parent is a summon) → terminal
 *
 * The parent-source check is the loop breaker: leader→member→member is the
 * full chain, and both follow-ups still count against {@link MAX_TASKS_PER_TURN}.
 */
function summonSupplements(
  ctx: AppContext,
  deps: TaskRunnerDeps,
  input: {
    session: SessionRow;
    workspace: WorkspaceRow;
    task: AgentTaskRow;
    agent: Agent;
    replyText: string;
    readOnly?: boolean;
    followUps?: Promise<TaskOutcome>[];
  },
): void {
  const text = input.replyText.trim();
  if (!text) return;
  // A remote agent only speaks as a member: a peer leader must not summon
  // local agents, and an explicitly addressed peer is a terminal answer. A
  // peer summoned by the leader may still reply once — the local leader's run
  // stays local, so this cannot make the remote machine drive our room.
  if (input.agent.kind === 'peer' && input.task.source !== 'summon') return;
  if (input.task.source === 'summon') {
    const parent = input.task.parent_task_id
      ? ctx.db.turns.getTask(input.task.parent_task_id)
      : undefined;
    // Depth 2 is terminal: a second-level summon may not reply or summon again.
    if (!parent || parent.source === 'summon') return;
    replyToLeader(ctx, deps, input, text);
    summonSecondLevel(ctx, deps, input, text);
    return;
  }
  if (input.task.source !== 'leader_default') return;
  const leader = getLeader(ctx.db, input.session.id);
  if (!leader || leader.id !== input.agent.id) return;
  if (!ctx.db.sessions.getSession(input.session.id)) return;

  // Nobody who is already answering this turn, and nobody who cannot run.
  const turnTasks = ctx.db.turns.listTasksByTurn(input.task.turn_id);
  const budget = MAX_TASKS_PER_TURN - turnTasks.length;
  if (budget <= 0) return;
  const already = new Set(turnTasks.map((task) => task.agent_id));
  const members = listSessionAgents(ctx.db, input.session.id)
    .map((row) => row.agent)
    .filter(
      (member) =>
        member.id !== input.agent.id &&
        member.systemRole !== 'space_manager' &&
        !already.has(member.id) &&
        canRunAgent(ctx, member),
    );
  const chosen = findSummonMentions(text, members).slice(0, Math.min(MAX_SUMMONS, budget));
  if (chosen.length === 0) return;

  // Created after the leader's answer is committed, so the supplement's
  // projection includes it (invariant I25). The task prompt must therefore be
  // a small instruction, not the leader's whole answer: otherwise the same
  // text arrives once as prompt and once inside <room-context>.
  const snapshotSeq = ctx.db.messages.maxCommittedSeq(input.session.id);
  const now = Date.now();
  const summons: AgentTaskRow[] = [];
  for (const target of chosen) {
    const id = `task_${randomUUID()}`;
    ctx.db.turns.createTask({
      id,
      sessionId: input.session.id,
      turnId: input.task.turn_id,
      agentId: target.id,
      source: 'summon',
      parentTaskId: input.task.id,
      prompt: '请根据房间上下文中主答者的请求补充你负责的部分。',
      // A peer writes on its own machine; it never takes this room's write slot.
      needsWrite: target.kind === 'peer' ? false : !target.readOnly,
      snapshotSeq,
      now,
    });
    const created = ctx.db.turns.getTask(id);
    if (created) summons.push(created);
  }
  if (summons.length === 0) return;

  log.info(
    `turn ${input.task.turn_id}: ${input.agent.name} summoned ${summons.map((task) => task.agent_id).join(', ')}`,
  );
  for (const summon of summons) {
    const promise = runTask(ctx, deps, {
      session: input.session,
      workspace: input.workspace,
      task: summon,
      readOnly: input.readOnly,
      followUps: input.followUps,
    })
      .then((outcome) => {
        ctx.db.turns.finishTurnIfSettled(summon.turn_id, Date.now());
        return outcome;
      })
      .catch((error): TaskOutcome => {
        log.warn(`summon task ${summon.id} crashed`, error);
        ctx.db.turns.finishTurnIfSettled(summon.turn_id, Date.now());
        return {
          taskId: summon.id,
          agentId: summon.agent_id,
          status: 'failed',
          messageId: null,
          error: error instanceof Error ? error.message : String(error),
        };
      });
    input.followUps?.push(promise);
    void promise;
  }
}

/**
 * A leader-summoned member may bring in at most one member who has not spoken
 * in this turn. The new task's parent is a `summon`, so it is depth 2 and
 * terminal: its own `@` lines create nothing.
 */
function summonSecondLevel(
  ctx: AppContext,
  deps: TaskRunnerDeps,
  input: {
    session: SessionRow;
    workspace: WorkspaceRow;
    task: AgentTaskRow;
    agent: Agent;
    readOnly?: boolean;
    followUps?: Promise<TaskOutcome>[];
  },
  text: string,
): void {
  const tasks = ctx.db.turns.listTasksByTurn(input.task.turn_id);
  if (tasks.length >= MAX_TASKS_PER_TURN) return;
  // One second-level handoff per summoned answer.
  if (
    tasks.some(
      (task) => task.source === 'summon' && task.parent_task_id === input.task.id,
    )
  ) {
    return;
  }
  const already = new Set(tasks.map((task) => task.agent_id));
  const members = listSessionAgents(ctx.db, input.session.id)
    .map((row) => row.agent)
    .filter(
      (member) =>
        member.id !== input.agent.id &&
        member.systemRole !== 'space_manager' &&
        !already.has(member.id) &&
        canRunAgent(ctx, member),
    );
  const target = findSummonMentions(text, members)[0];
  if (!target) return;

  const snapshotSeq = ctx.db.messages.maxCommittedSeq(input.session.id);
  const now = Date.now();
  const id = `task_${randomUUID()}`;
  ctx.db.turns.createTask({
    id,
    sessionId: input.session.id,
    turnId: input.task.turn_id,
    agentId: target.id,
    source: 'summon',
    parentTaskId: input.task.id,
    prompt: `请根据房间上下文中 ${input.agent.name} 的请求补充你负责的部分。`,
    needsWrite: target.kind === 'peer' ? false : !target.readOnly,
    snapshotSeq,
    now,
  });
  const created = ctx.db.turns.getTask(id);
  if (!created) return;
  log.info(
    `turn ${input.task.turn_id}: ${input.agent.name} handed off to ${target.name} (depth 2)`,
  );
  const promise = runTask(ctx, deps, {
    session: input.session,
    workspace: input.workspace,
    task: created,
    readOnly: input.readOnly,
    followUps: input.followUps,
  })
    .then((outcome) => {
      ctx.db.turns.finishTurnIfSettled(created.turn_id, Date.now());
      return outcome;
    })
    .catch((error): TaskOutcome => {
      log.warn(`second-level summon task ${created.id} crashed`, error);
      ctx.db.turns.finishTurnIfSettled(created.turn_id, Date.now());
      return {
        taskId: created.id,
        agentId: created.agent_id,
        status: 'failed',
        messageId: null,
        error: error instanceof Error ? error.message : String(error),
      };
    });
  input.followUps?.push(promise);
  void promise;
}

/**
 * Let a summoned member notify the leader once.
 *
 * The leader is the only valid recipient. `reply` tasks are terminal in the
 * follow-up graph, so even a leader answer that contains another `@` cannot
 * start another task and oscillate forever.
 */
function replyToLeader(
  ctx: AppContext,
  deps: TaskRunnerDeps,
  input: {
    session: SessionRow;
    workspace: WorkspaceRow;
    task: AgentTaskRow;
    agent: Agent;
    replyText: string;
    readOnly?: boolean;
    followUps?: Promise<TaskOutcome>[];
  },
  text: string,
): void {
  if (input.task.source !== 'summon') return;
  const leader = getLeader(ctx.db, input.session.id);
  if (!leader || leader.id === input.agent.id || !canRunAgent(ctx, leader)) return;
  if (!ctx.db.sessions.getSession(input.session.id)) return;

  const tasks = ctx.db.turns.listTasksByTurn(input.task.turn_id);
  if (tasks.length >= MAX_TASKS_PER_TURN) return;
  if (tasks.some((task) => task.source === 'reply' && task.parent_task_id === input.task.id)) {
    return;
  }
  if (tasks.filter((task) => task.source === 'reply').length >= MAX_LEADER_REPLIES) return;

  // `@主答` is the UI alias for an implicit leader; accept the real configured
  // leader name too. findSummonMentions keeps the same line-start/Markdown rules.
  const alias: Agent = leader.name === '主答' ? leader : { ...leader, name: '主答' };
  const mentioned = findSummonMentions(text, [leader, alias]);
  if (!mentioned.some((agent) => agent.id === leader.id)) return;

  const snapshotSeq = ctx.db.messages.maxCommittedSeq(input.session.id);
  const now = Date.now();
  const id = `task_${randomUUID()}`;
  ctx.db.turns.createTask({
    id,
    sessionId: input.session.id,
    turnId: input.task.turn_id,
    agentId: leader.id,
    source: 'reply',
    parentTaskId: input.task.id,
    prompt: '主答在房间上下文中回应了你的补充；请根据上下文给出最终答复。',
    needsWrite: !leader.readOnly,
    snapshotSeq,
    now,
  });
  const created = ctx.db.turns.getTask(id);
  if (!created) return;
  log.info(`turn ${input.task.turn_id}: ${input.agent.name} replied back to ${leader.name}`);

  const promise = runTask(ctx, deps, {
    session: input.session,
    workspace: input.workspace,
    task: created,
    readOnly: input.readOnly,
    followUps: input.followUps,
  })
    .then((outcome) => {
      ctx.db.turns.finishTurnIfSettled(created.turn_id, Date.now());
      return outcome;
    })
    .catch((error): TaskOutcome => {
      log.warn(`leader reply task ${created.id} crashed`, error);
      ctx.db.turns.finishTurnIfSettled(created.turn_id, Date.now());
      return {
        taskId: created.id,
        agentId: created.agent_id,
        status: 'failed',
        messageId: null,
        error: error instanceof Error ? error.message : String(error),
      };
    });
  input.followUps?.push(promise);
  void promise;
}

/** Whether a member can actually take a run right now (same rule routing uses). */
function canRunAgent(ctx: AppContext, agent: Agent): boolean {
  if (!agent.enabled) return false;
  if (agent.kind === 'peer') {
    // A peer has no local driver; it is runnable while its outbound connection
    // is fresh. This is the same 5-minute window the roster uses, so the leader
    // cannot summon a peer the `@` picker would already show as offline.
    const peer = agent.peerId ? ctx.db.peers.getPeer(agent.peerId) : undefined;
    return Boolean(
      peer &&
        peer.direction === 'out' &&
        peer.token_cipher &&
        peer.last_seen_at !== null &&
        Date.now() - peer.last_seen_at < 5 * 60 * 1000,
    );
  }
  const backend = backendFor(agent);
  const driver = ctx.registry.driver(backend);
  if (!driver || driver.internal) return false;
  const detection = ctx.registry.detection(backend);
  return detection ? detection.available !== false : true;
}

/** Read a frame's payload back into the event the client expects. */
export function roomFrame(sessionId: string, row: { room_seq: number; payload: string }): SseFrame & { roomSeq: number } {
  const event = JSON.parse(row.payload) as NormalizedEvent;
  return { runId: '', seq: row.room_seq, roomSeq: row.room_seq, event } as SseFrame & { roomSeq: number };
}
