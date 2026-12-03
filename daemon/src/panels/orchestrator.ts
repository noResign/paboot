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

/**
 * The host's synthesis context must not depend on the room projection's
 * newest-six window. Gather every panel position, capped so a large cabinet
 * cannot flood the model.
 */
function positionsBlock(ctx: AppContext, panelId: string, turnId: string): string {
  const tasks = ctx.db
    .listTasksByTurn(turnId)
    .filter(
      (task) =>
        task.panel_id === panelId &&
        (task.panel_phase === 'diverge' || task.panel_phase === 'critique'),
    );
  // Newest rounds first: when the cap bites, drop the oldest positions, not the
  // latest revisions the host most needs to converge on.
  const ordered = [...tasks].sort(
    (a, b) => (b.panel_round ?? 0) - (a.panel_round ?? 0) || b.created_at - a.created_at,
  );
  const parts: string[] = [];
  let used = 0;
  let omitted = false;
  const maxChars = 24_000;
  for (const task of ordered) {
    const message = ctx.db.getTaskMessage(task.id)?.content?.trim();
    if (!message) continue;
    const agent = getAgent(ctx.db, task.agent_id);
    const text = `### ${agent?.name ?? task.agent_id}（第 ${task.panel_round ?? '?'} 轮）\n${message}`;
    if (used + text.length > maxChars) {
      omitted = true;
      break;
    }
    parts.push(text);
    used += text.length;
  }
  if (parts.length === 0) return '';
  // Restore chronological order for the model, with the omission notice up top.
  const chronological = parts.reverse();
  return `## 各方观点\n${omitted ? '（更早的观点已省略）\n' : ''}${chronological.join('\n\n')}`;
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

  try {
    // Scout: one read-only survey by the host.
    ctx.db.updatePanel(panelId, { status: 'scouting', phase: 'scout', round: 0, error: null });
    const scoutTask = createTask(
      host.id,
      'scout',
      0,
      [SCOUT_PROMPT, block('想法', panel.idea)].filter(Boolean).join('\n\n'),
    );
    const [scoutOutcome] = await runAll([scoutTask]);
    if (cancelled()) return;
    const scoutText =
      scoutOutcome?.status === 'done' ? (ctx.db.getTaskMessage(scoutTask.id)?.content ?? '') : '';
    log.info(`panel ${panelId}: scout ${scoutOutcome?.status ?? 'failed'}`);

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
      const prompt = [
        round === 1 ? DIVERGE_PROMPT : CRITIQUE_PROMPT,
        block('想法', panel.idea),
        block('勘察简报', scoutText),
        notes,
      ]
        .filter(Boolean)
        .join('\n\n');
      const tasks = advisors.map((advisor) => createTask(advisor!.id, phase, round, prompt));
      const outcomes = await runAll(tasks);
      if (cancelled()) return;
      log.info(
        `panel ${panelId}: round ${round} ${phase}, ` +
          outcomes.map((outcome) => outcome.status).join(','),
      );
    }

    // Synthesize; the host must call save_plan, which links the panel.
    if (cancelled()) return;
    ctx.db.updatePanel(panelId, { status: 'synthesizing', phase: 'synth' });
    const notes = takeNotes(ctx, panelId);
    const positions = positionsBlock(ctx, panelId, turnId);
    const synthTask = createTask(
      host.id,
      'synth',
      config.maxRounds + 1,
      [SYNTH_PROMPT, block('想法', panel.idea), block('勘察简报', scoutText), positions, notes]
        .filter(Boolean)
        .join('\n\n'),
    );
    const [synthOutcome] = await runAll([synthTask]);
    if (cancelled()) return;

    const latest = ctx.db.getPanel(panelId);
    if (synthOutcome?.status !== 'done') {
      ctx.db.updatePanel(panelId, {
        status: 'failed',
        error: synthOutcome?.error ?? 'the host failed to synthesize',
      });
    } else if (!latest?.plan_doc_id) {
      ctx.db.updatePanel(panelId, {
        status: 'failed',
        error: 'the host finished without calling save_plan',
      });
    } else {
      ctx.db.updatePanel(panelId, { status: 'done', error: null });
      log.info(`panel ${panelId}: done -> ${latest.plan_doc_id}`);
    }
    finish();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.warn(`panel ${panelId} failed: ${message}`);
    ctx.db.updatePanel(panelId, { status: 'failed', error: message });
    finish();
  }
}
