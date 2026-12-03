import { randomUUID } from 'node:crypto';
import { getAgent, runTask, type TaskOutcome } from '../agents/index.js';
import type { AppContext } from '../app/context.js';
import type { AgentTaskRow, PanelRow, SessionRow, WorkspaceRow } from '../db/db.js';
import { log } from '../platform/log.js';
import { taskRunnerDeps } from '../rooms/session-events.js';
import { getActiveRun } from '../runtimes/active-runs.js';
import { CRITIQUE_PROMPT, DIVERGE_PROMPT, SCOUT_PROMPT, SYNTH_PROMPT } from './prompts.js';
import type { PanelConfig } from './types.js';

export interface PanelRunDeps {
  /** Injected by tests; production uses the normal room task runner. */
  runTask?: (input: {
    session: SessionRow;
    workspace: WorkspaceRow;
    task: AgentTaskRow;
  }) => Promise<TaskOutcome>;
}

function parseConfig(panel: PanelRow): PanelConfig | null {
  if (!panel.config_json) return null;
  try {
    const parsed = JSON.parse(panel.config_json) as Partial<PanelConfig>;
    if (
      typeof parsed.hostAgentId !== 'string' ||
      !Array.isArray(parsed.advisorIds) ||
      typeof parsed.maxRounds !== 'number'
    ) {
      return null;
    }
    return {
      mode: 'generated',
      generatedFromIdea: true,
      hostAgentId: parsed.hostAgentId,
      advisorIds: parsed.advisorIds.filter((id): id is string => typeof id === 'string'),
      advisorSnapshots: parsed.advisorSnapshots ?? [],
      maxRounds: parsed.maxRounds,
      budget: {
        wallClockMs:
          typeof parsed.budget?.wallClockMs === 'number' && parsed.budget.wallClockMs > 0
            ? parsed.budget.wallClockMs
            : 20 * 60 * 1000,
      },
    };
  } catch {
    return null;
  }
}

function takeNotes(ctx: AppContext, panelId: string): string {
  const panel = ctx.db.getPanel(panelId);
  if (!panel) return '';
  let notes: string[] = [];
  try {
    const parsed = JSON.parse(panel.pending_notes) as unknown;
    if (Array.isArray(parsed)) {
      notes = parsed
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter(Boolean);
    }
  } catch {
    notes = [];
  }
  if (notes.length === 0) return '';
  ctx.db.updatePanel(panelId, { pendingNotes: '[]' });
  return `## 用户补充要求\n${notes.map((note) => `- ${note}`).join('\n')}`;
}

function block(title: string, text: string | null | undefined): string {
  const value = text?.trim();
  return value ? `## ${title}\n${value}` : '';
}

function positionsSection(
  title: string,
  positions: { text: string; omitted: number },
): string {
  if (!positions.text) return '';
  const note = positions.omitted > 0 ? `（更早的 ${positions.omitted} 条已省略）\n` : '';
  return block(title, `${note}${positions.text}`);
}

/** Budget for positions handed to the host; each member is also capped. */
const POSITIONS_MAX_CHARS = 48_000;
const POSITION_MAX_CHARS = 6_000;

/**
 * The host's synthesis context must not depend on the room projection's
 * newest-six window. Gather panel positions, newest rounds first so the cap
 * drops the oldest drafts instead of the latest revisions.
 */
function positionsText(
  ctx: AppContext,
  panelId: string,
  turnId: string,
  upToRound?: number,
): { text: string; omitted: number } {
  const tasks = ctx.db
    .listTasksByTurn(turnId)
    .filter(
      (task) =>
        task.panel_id === panelId &&
        (task.panel_phase === 'diverge' || task.panel_phase === 'critique') &&
        (upToRound === undefined || (task.panel_round ?? 0) <= upToRound),
    );
  const ordered = [...tasks].sort(
    (a, b) => (b.panel_round ?? 0) - (a.panel_round ?? 0) || b.created_at - a.created_at,
  );
  const parts: string[] = [];
  let used = 0;
  let omitted = 0;
  for (const task of ordered) {
    const message = ctx.db.getTaskMessage(task.id)?.content?.trim();
    if (!message) continue;
    const agent = getAgent(ctx.db, task.agent_id);
    const header = `### ${agent?.name ?? task.agent_id}（第 ${task.panel_round ?? '?'} 轮）\n`;
    const body =
      message.length > POSITION_MAX_CHARS
        ? `${message.slice(0, POSITION_MAX_CHARS)}\n…（本条观点过长，后文已省略）`
        : message;
    const text = `${header}${body}`;
    if (used + text.length > POSITIONS_MAX_CHARS) {
      omitted += 1;
      continue;
    }
    parts.push(text);
    used += text.length;
  }
  if (parts.length === 0) return { text: '', omitted };
  // Restore chronological order for the model, with the omission notice up top.
  return { text: parts.reverse().join('\n\n'), omitted };
}

/**
 * Drive one cabinet meeting: scout → diverge → critique → synth.
 *
 * The session is an ordinary room, so all timeline/message mechanics stay in
 * the room path. This function only decides who speaks when: it creates panel
 * tasks directly (no user messages, no summon/reply relay) and waits a round
 * before starting the next one.
 */
export async function runPanel(
  ctx: AppContext,
  panelId: string,
  deps: PanelRunDeps = {},
): Promise<void> {
  const panel = ctx.db.getPanel(panelId);
  if (!panel) return;
  if (panel.status === 'cancelled' || panel.status === 'done' || panel.status === 'failed') return;

  const config = parseConfig(panel);
  const session = ctx.db.getSession(panel.session_id);
  const workspace = session ? ctx.db.getWorkspace(panel.workspace_id) : undefined;
  const host = config ? getAgent(ctx.db, config.hostAgentId) : null;
  const advisors = config
    ? config.advisorIds.map((id) => getAgent(ctx.db, id)).filter((agent) => agent !== null)
    : [];
  const turnId = panel.turn_id;
  if (!config || !session || !workspace || !host || !turnId) {
    ctx.db.updatePanel(panelId, {
      status: 'failed',
      error: 'panel is missing its session, host, or turn',
    });
    return;
  }

  const runner =
    deps.runTask ??
    ((input: { session: SessionRow; workspace: WorkspaceRow; task: AgentTaskRow }) =>
      runTask(ctx, taskRunnerDeps(ctx), input));
  const startedAt = Date.now();

  const finish = (): void => {
    ctx.db.finishTurnIfSettled(turnId, Date.now());
  };
  const cancelled = (): boolean => {
    const current = ctx.db.getPanel(panelId);
    if (!current || current.status === 'cancelled') {
      finish();
      return true;
    }
    return false;
  };
  const createTask = (
    agentId: string,
    phase: string,
    round: number,
    prompt: string,
  ): AgentTaskRow => {
    const id = `task_${randomUUID()}`;
    const now = Date.now();
    ctx.db.createTask({
      id,
      sessionId: session.id,
      turnId,
      agentId,
      source: 'panel',
      prompt,
      needsWrite: false,
      snapshotSeq: ctx.db.maxCommittedSeq(session.id),
      now,
      panelId,
      panelPhase: phase,
      panelRound: round,
    });
    return ctx.db.getTask(id)!;
  };
  const timedOut = (task: AgentTaskRow, error: string): TaskOutcome => ({
    taskId: task.id,
    agentId: task.agent_id,
    status: 'failed',
    messageId: null,
    error,
  });

  const cancelTaskRun = (taskId: string, reason: string): void => {
    const runId = ctx.db.getTask(taskId)?.run_id;
    if (runId) getActiveRun(runId)?.cancel(reason);
  };

  /**
   * A round awaits every member. Without a deadline a single stuck run — e.g.
   * an external runtime waiting on an approval nobody is watching — would hang
   * the whole meeting, since the wall-clock check only runs between rounds.
   */
  const runWithDeadline = async (task: AgentTaskRow): Promise<TaskOutcome> => {
    const ms = config.budget.wallClockMs - (Date.now() - startedAt);
    if (ms <= 0) {
      cancelTaskRun(task.id, 'panel wall clock exceeded');
      return timedOut(task, 'panel wall clock exceeded');
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<TaskOutcome>((resolve) => {
      timer = setTimeout(() => {
        cancelTaskRun(task.id, 'panel task timed out');
        resolve(timedOut(task, 'panel task timed out'));
      }, ms);
      timer.unref?.();
    });
    try {
      return await Promise.race([runner({ session, workspace, task }), timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  const runAll = async (tasks: AgentTaskRow[]): Promise<TaskOutcome[]> =>
    Promise.all(tasks.map(runWithDeadline));

  const fail = (message: string): void => {
    log.warn(`panel ${panelId} failed: ${message}`);
    ctx.db.updatePanel(panelId, { status: 'failed', error: message });
    finish();
  };

  try {
    // Scout: one read-only survey by the host. A meeting without facts would
    // only converge on the idea itself, so a failed survey fails the meeting.
    ctx.db.updatePanel(panelId, { status: 'scouting', phase: 'scout', round: 0, error: null });
    const scoutTask = createTask(
      host.id,
      'scout',
      0,
      [SCOUT_PROMPT, block('想法', panel.idea)].filter(Boolean).join('\n\n'),
    );
    const [scoutOutcome] = await runAll([scoutTask]);
    if (cancelled()) return;
    log.info(`panel ${panelId}: scout ${scoutOutcome?.status ?? 'failed'}`);
    if (scoutOutcome?.status !== 'done') {
      fail(scoutOutcome?.error ?? 'the host failed to survey the workspace');
      return;
    }
    const scoutText = ctx.db.getTaskMessage(scoutTask.id)?.content ?? '';

    // Diverge (round 1) then critique/revision (rounds 2..N).
    for (let round = 1; round <= config.maxRounds; round += 1) {
      if (cancelled()) return;
      if (Date.now() - startedAt > config.budget.wallClockMs) {
        log.warn(`panel ${panelId}: wall clock exceeded; converging with current positions`);
        break;
      }
      const phase = round === 1 ? 'diverge' : 'critique';
      ctx.db.updatePanel(panelId, { status: 'debating', phase, round });
      const notes = takeNotes(ctx, panelId);
      const previous =
        round > 1
          ? positionsSection('上一轮观点', positionsText(ctx, panelId, turnId, round - 1))
          : '';
      const prompt = [
        round === 1 ? DIVERGE_PROMPT : CRITIQUE_PROMPT,
        block('想法', panel.idea),
        block('勘察简报', scoutText),
        previous,
        notes,
      ]
        .filter(Boolean)
        .join('\n\n');
      const tasks = advisors.map((advisor) => createTask(advisor!.id, phase, round, prompt));
      const outcomes = await runAll(tasks);
      if (cancelled()) return;
      const done = outcomes.filter((outcome) => outcome.status === 'done').length;
      log.info(`panel ${panelId}: round ${round} ${phase}, ${done}/${outcomes.length} done`);
      if (done === 0) {
        fail(`no advisor completed round ${round}`);
        return;
      }
    }

    // Synthesize; the host must call save_plan, which links the panel.
    if (cancelled()) return;
    ctx.db.updatePanel(panelId, { status: 'synthesizing', phase: 'synth' });
    const notes = takeNotes(ctx, panelId);
    const positions = positionsText(ctx, panelId, turnId);
    const synthPrompt = [
      SYNTH_PROMPT,
      block('想法', panel.idea),
      block('勘察简报', scoutText),
      positionsSection('各方观点（权威版）', positions),
      notes,
    ]
      .filter(Boolean)
      .join('\n\n');
    const runSynth = async (round: number): Promise<TaskOutcome | null> => {
      const task = createTask(host.id, 'synth', round, synthPrompt);
      const [outcome] = await runAll([task]);
      return outcome ?? null;
    };

    let synthOutcome = await runSynth(config.maxRounds + 1);
    if (cancelled()) return;
    // One retry, and only when the failed attempt did not already save a plan.
    if (synthOutcome?.status !== 'done' && !ctx.db.getPanel(panelId)?.plan_doc_id) {
      log.warn(`panel ${panelId}: synthesis failed; retrying once`);
      synthOutcome = await runSynth(config.maxRounds + 2);
      if (cancelled()) return;
    }

    const latest = ctx.db.getPanel(panelId);
    if (latest?.plan_doc_id) {
      ctx.db.updatePanel(panelId, { status: 'done', error: null });
      log.info(`panel ${panelId}: done -> ${latest.plan_doc_id}`);
    } else if (synthOutcome?.status !== 'done') {
      fail(synthOutcome?.error ?? 'the host failed to synthesize');
      return;
    } else {
      fail('the host finished without calling save_plan');
      return;
    }
    finish();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.warn(`panel ${panelId} failed: ${message}`);
    ctx.db.updatePanel(panelId, { status: 'failed', error: message });
    finish();
  }
}
