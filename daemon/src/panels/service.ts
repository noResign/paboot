import { createHash, randomUUID } from 'node:crypto';
import type { AppContext } from '../app/context.js';
import { destroySession } from '../runs/session-destroy.js';
import {
  addToSession,
  adoptLeader,
  AgentValidationError,
  createAgent,
  isReservedMentionName,
  type Agent,
} from '../agents/index.js';
import { getActiveRun } from '../runtimes/active-runs.js';
import { publishUserMessage } from '../rooms/session-events.js';
import { titleFromPrompt } from '../runs/session-title.js';
import { HOST_INSTRUCTIONS } from './prompts.js';
import { addOp, newOpId } from './ops.js';
import { updatePanelWithHint } from './serialize.js';
import {
  MAX_CONTINUE_ROUNDS,
  MAX_TOTAL_ROUNDS,
  PanelError,
  type ContinuedPanel,
  type ContinuePanelInput,
  type CreatePanelInput,
  type CreatedPanel,
  type PanelConfig,
} from './types.js';

const MAX_ROUNDS = 3;
const DEFAULT_ROUNDS = 2;
const MIN_ADVISORS = 2;
const MAX_ADVISORS = 5;
const MAX_IDEA_CHARS = 4_000;
const DEFAULT_WALL_CLOCK_MS = 20 * 60 * 1000;

function availableName(
  db: AppContext['db'],
  workspaceId: string,
  panelId: string,
  desired: string,
): string {
  const base = desired.trim() || '阁员';
  let name = base;
  let index = 1;
  // `@all` / `@全体` are routing keywords; a generated advisor may be named
  // either one, so bump it like any other collision instead of failing the
  // whole meeting in `createAgent`.
  while (
    db.agents.agentNameConflict(workspaceId, name, null, panelId) ||
    isReservedMentionName(name)
  ) {
    index += 1;
    name = `${base}·${index}`;
  }
  return name;
}

function promptHash(instructions: string): string {
  return `sha256:${createHash('sha256').update(instructions, 'utf8').digest('hex')}`;
}

/**
 * Create a cabinet meeting: one ordinary room (purpose='cabinet') with a host,
 * generated advisors, and the user's idea as the only user message. The
 * orchestrator is started by the route, not here, so tests can create a panel
 * without invoking a model.
 */
export function createPanel(ctx: AppContext, input: CreatePanelInput): CreatedPanel {
  const idea = input.idea.trim();
  if (!idea) throw new PanelError('idea_required', 400, 'idea is required');
  if (idea.length > MAX_IDEA_CHARS) {
    throw new PanelError('idea_too_long', 400, `idea must be at most ${MAX_IDEA_CHARS} characters`);
  }
  if (input.advisors.length < MIN_ADVISORS || input.advisors.length > MAX_ADVISORS) {
    throw new PanelError(
      'advisor_count',
      400,
      `a cabinet needs ${MIN_ADVISORS}-${MAX_ADVISORS} advisors`,
    );
  }
  for (const advisor of input.advisors) {
    if (!advisor.name.trim() || !advisor.instructions.trim()) {
      throw new PanelError('advisor_invalid', 400, 'every advisor needs a name and instructions');
    }
  }
  const driver = ctx.registry.driver('builtin');
  if (!driver || driver.internal) {
    throw new PanelError('builtin_unavailable', 400, 'the builtin runtime is not available');
  }

  const maxRounds = Number.isInteger(input.maxRounds)
    ? Math.min(MAX_ROUNDS, Math.max(1, input.maxRounds as number))
    : DEFAULT_ROUNDS;
  const panelId = `panel_${randomUUID()}`;
  const sessionId = randomUUID();
  const workspace = input.workspace;
  const createdAgents: string[] = [];

  try {
    const session = ctx.db.sessions.createSession({
      id: sessionId,
      runtime: 'builtin',
      workspaceId: workspace.id,
      permissionMode: 'readOnly',
      model: null,
      modelParameters: null,
      cwd: workspace.path,
      title: titleFromPrompt(idea),
      purpose: 'cabinet',
    });

    const host: Agent = createAgent(ctx.db, workspace, {
      workspaceId: workspace.id,
      name: availableName(ctx.db, workspace.id, panelId, '首辅'),
      summary: '主持内阁会议并收敛方案',
      kind: 'builtin',
      instructions: HOST_INSTRUCTIONS,
      readOnly: true,
      panelId,
      enabled: true,
    });
    createdAgents.push(host.id);
    adoptLeader(ctx.db, { id: session.id, workspaceId: workspace.id }, host);

    const advisors: Agent[] = [];
    for (const draft of input.advisors) {
      const runtimeId =
        draft.runtime && draft.runtime !== 'builtin' ? draft.runtime : null;
      if (runtimeId) {
        const external = ctx.registry.driver(runtimeId);
        if (!external || external.internal) {
          throw new PanelError(
            'runtime_unavailable',
            400,
            `unknown runtime: ${runtimeId}`,
          );
        }
      }
      const advisor = createAgent(ctx.db, workspace, {
        workspaceId: workspace.id,
        name: availableName(ctx.db, workspace.id, panelId, draft.name),
        summary: draft.summary ?? '',
        kind: runtimeId ? 'runtime' : 'builtin',
        runtime: runtimeId,
        instructions: draft.instructions,
        readOnly: true,
        model: draft.model ?? null,
        panelId,
        enabled: true,
      });
      createdAgents.push(advisor.id);
      addToSession(ctx.db, { id: session.id, workspaceId: workspace.id }, advisor.id);
      advisors.push(advisor);
    }

    const now = Date.now();
    const autoStart = input.autoStart !== false;
    // A pending meeting has no turn yet: its first user message creates one and
    // starts the orchestrator (see `beginPendingPanel`).
    const turnId = autoStart ? `turn_${randomUUID()}` : null;
    let userMessageId: number | null = null;
    if (turnId) {
      ctx.db.turns.createTurn({
        id: turnId,
        sessionId: session.id,
        prompt: idea,
        tokenLimit: 0,
        now,
        commandId: null,
        attachmentIds: [],
      });
      userMessageId = ctx.db.messages.addCommittedMessage({
        sessionId: session.id,
        role: 'user',
        content: idea,
        agentId: null,
        turnId,
        taskId: null,
      });
    }

    const config: PanelConfig = {
      mode: 'generated',
      generatedFromIdea: true,
      hostAgentId: host.id,
      advisorIds: advisors.map((advisor) => advisor.id),
      advisorSnapshots: advisors.map((advisor) => ({
        agentId: advisor.id,
        name: advisor.name,
        summary: advisor.summary,
        version: advisor.version,
        promptHash: promptHash(advisor.instructions),
        runtime: advisor.runtime,
      })),
      maxRounds,
      budget: { wallClockMs: DEFAULT_WALL_CLOCK_MS },
      digest: input.digest !== false,
    };
    ctx.db.turns.createPanel({
      id: panelId,
      sessionId: session.id,
      workspaceId: workspace.id,
      turnId,
      idea,
      status: autoStart ? 'scouting' : 'pending',
      phase: 'scout',
      round: 0,
      maxRounds,
      configJson: JSON.stringify(config),
      now,
    });
    if (turnId && userMessageId !== null) {
      publishUserMessage(ctx, {
        sessionId: session.id,
        messageId: userMessageId,
        turnId,
        commandId: null,
        text: idea,
        attachmentIds: [],
        createdAt: now,
      });
    }
    return { panelId, sessionId: session.id, turnId };
  } catch (err) {
    for (const id of createdAgents) {
      ctx.db.agents.deleteAgentRow(id);
    }
    void destroySession(ctx, sessionId);
    if (err instanceof AgentValidationError) {
      throw new PanelError(err.code, 400, err.message);
    }
    throw err;
  }
}

/** Pending has no work to stop, but cancelling it is still a valid outcome. */
const CANCELLABLE_STATUSES = new Set(['pending', 'scouting', 'debating', 'synthesizing']);

/**
 * Start a `pending` meeting from its first user message. The message is the
 * meeting's first turn and is queued as a supplement for round 1; the caller
 * starts the orchestrator.
 */
export function beginPendingPanel(
  ctx: AppContext,
  panelId: string,
  prompt: string,
): { turnId: string; userMessageId: number; text: string } {
  const panel = ctx.db.turns.getPanel(panelId);
  if (!panel) throw new PanelError('panel_not_found', 404, 'panel not found');
  if (panel.status !== 'pending') {
    throw new PanelError('panel_not_pending', 409, 'the meeting has already started');
  }
  const text = prompt.trim();
  if (!text) throw new PanelError('prompt_required', 400, 'prompt is required');
  if (text.length > MAX_IDEA_CHARS) {
    throw new PanelError('idea_too_long', 400, `prompt must be at most ${MAX_IDEA_CHARS} characters`);
  }
  const session = ctx.db.sessions.getSession(panel.session_id);
  if (!session) throw new PanelError('panel_not_found', 404, 'panel session not found');

  const now = Date.now();
  const turnId = `turn_${randomUUID()}`;
  ctx.db.turns.createTurn({
    id: turnId,
    sessionId: session.id,
    prompt: text,
    tokenLimit: 0,
    now,
    commandId: null,
    attachmentIds: [],
  });
  const userMessageId = ctx.db.messages.addCommittedMessage({
    sessionId: session.id,
    role: 'user',
    content: text,
    agentId: null,
    turnId,
    taskId: null,
  });
  addOp(ctx.db, panelId, {
    id: newOpId(),
    kind: 'note',
    text,
    agentId: null,
    createdAt: now,
  });
  // Flip the status synchronously so a second send cannot start it again.
  updatePanelWithHint(ctx, panelId, {
    status: 'scouting',
    phase: 'scout',
    round: 0,
    turnId,
  });
  return { turnId, userMessageId, text };
}

/** Terminal statuses from which a finished/stopped meeting may be continued. */
const CONTINUABLE_STATUSES = new Set(['done', 'cancelled', 'failed', 'interrupted']);

/**
 * Reopen a finished (or stopped) cabinet meeting for one or more additional
 * debate rounds driven by a new user viewpoint. Persists the viewpoint as a
 * normal user message in the session timeline and advances the panel's round
 * window synchronously so concurrent clicks cannot double-start it.
 */
export function continuePanel(
  ctx: AppContext,
  panelId: string,
  input: ContinuePanelInput,
): ContinuedPanel {
  const panel = ctx.db.turns.getPanel(panelId);
  if (!panel) throw new PanelError('panel_not_found', 404, 'panel not found');
  if (!CONTINUABLE_STATUSES.has(panel.status)) {
    throw new PanelError(
      'panel_already_running',
      409,
      'the meeting is still in progress; use notes or extend instead',
    );
  }
  const text = input.prompt.trim();
  if (!text) throw new PanelError('prompt_required', 400, 'prompt is required');
  if (text.length > MAX_IDEA_CHARS) {
    throw new PanelError('idea_too_long', 400, `prompt must be at most ${MAX_IDEA_CHARS} characters`);
  }
  const extraRounds = input.rounds ?? 1;
  if (!Number.isInteger(extraRounds) || extraRounds < 1 || extraRounds > MAX_CONTINUE_ROUNDS) {
    throw new PanelError(
      'invalid_rounds',
      400,
      `rounds must be an integer between 1 and ${MAX_CONTINUE_ROUNDS}`,
    );
  }
  const session = ctx.db.sessions.getSession(panel.session_id);
  if (!session) throw new PanelError('panel_not_found', 404, 'panel session not found');
  if (ctx.db.turns.listOpenTasks(session.id).length > 0) {
    throw new PanelError('session_busy', 409, 'session has active tasks; wait for them to finish');
  }

  const existingTasks = ctx.db.turns.listTasksByPanel(panel.id);
  const hasScout = existingTasks.some(
    (task) =>
      task.panel_phase === 'scout' &&
      task.status === 'done' &&
      Boolean(ctx.db.turns.getTaskMessage(task.id)?.content?.trim()),
  );
  const highestRound = existingTasks.reduce(
    (max, task) => Math.max(max, task.panel_round ?? 0),
    panel.round,
  );
  // Always advance round numbers past existing tasks so new rounds never merge
  // with prior rounds; whether round-0 scout needs to run is controlled solely
  // by `skipScout`.
  const startRound = Math.max(1, highestRound + 1);
  const endRound = startRound + extraRounds - 1;
  if (endRound > MAX_TOTAL_ROUNDS) {
    throw new PanelError(
      'round_limit',
      409,
      `the meeting cannot exceed ${MAX_TOTAL_ROUNDS} total rounds`,
    );
  }

  const now = Date.now();
  const turnId = `turn_${randomUUID()}`;
  ctx.db.turns.createTurn({
    id: turnId,
    sessionId: session.id,
    prompt: text,
    tokenLimit: 0,
    now,
    commandId: null,
    attachmentIds: [],
  });
  const userMessageId = ctx.db.messages.addCommittedMessage({
    sessionId: session.id,
    role: 'user',
    content: text,
    agentId: null,
    turnId,
    taskId: null,
  });
  publishUserMessage(ctx, {
    sessionId: session.id,
    messageId: userMessageId,
    turnId,
    commandId: null,
    text,
    attachmentIds: [],
    createdAt: now,
  });

  // Flip state synchronously and clear any stale ops left over from the prior pass.
  updatePanelWithHint(ctx, panelId, {
    status: hasScout ? 'debating' : 'scouting',
    phase: hasScout ? 'critique' : 'scout',
    round: hasScout ? startRound : 0,
    maxRounds: endRound,
    turnId,
    error: null,
    pendingNotes: '[]',
  });

  return {
    turnId,
    userMessageId,
    text,
    startRound,
    endRound,
    skipScout: hasScout,
  };
}

/** Stop a meeting and its in-flight work; the orchestrator checks the status. */
export function cancelPanel(ctx: AppContext, panelId: string): boolean {
  const panel = ctx.db.turns.getPanel(panelId);
  if (!panel) return false;
  // A finished meeting must keep its real outcome; cancelling it would hide the
  // plan it produced or overwrite a failure.
  if (!CANCELLABLE_STATUSES.has(panel.status)) return true;
  updatePanelWithHint(ctx, panelId, { status: 'cancelled', error: null });
  const session = ctx.db.sessions.getSession(panel.session_id);
  if (!session) return true;

  const now = Date.now();
  const turns = new Set<string>();
  for (const task of ctx.db.turns.listOpenTasks(session.id)) {
    turns.add(task.turn_id);
    if (task.status === 'queued' && !task.run_id) {
      ctx.db.turns.updateTask(task.id, {
        status: 'cancelled',
        endedAt: now,
        error: 'cancelled by user',
      });
    }
  }
  for (const run of ctx.db.runs.listRunningRuns()) {
    if (run.session_id !== session.id) continue;
    const active = getActiveRun(run.id);
    if (active) active.cancel('cancelled by user');
  }
  for (const turnId of turns) ctx.db.turns.finishTurnIfSettled(turnId, now);
  return true;
}
