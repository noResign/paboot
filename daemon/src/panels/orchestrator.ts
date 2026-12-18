import { randomUUID } from 'node:crypto';
import { getAgent, runTask, type TaskOutcome } from '../agents/index.js';
import type { AppContext } from '../app/context.js';
import type { AgentTaskRow, PanelRow, SessionRow, WorkspaceRow } from '../db/db.js';
import { log } from '../platform/log.js';
import { taskRunnerDeps } from '../rooms/session-events.js';
import { getActiveRun } from '../runtimes/active-runs.js';
import {
  consumeControl,
  consumeNotesForAdvisees,
  consumeRemainingNotes,
  consumeReruns,
} from './ops.js';
import {
  CONTINUE_PROMPT,
  CRITIQUE_PROMPT,
  DIGEST_PROMPT,
  DIVERGE_PROMPT,
  SCOUT_PROMPT,
  SYNTH_LOCKED_NOTE,
  SYNTH_PROMPT,
} from './prompts.js';
import { buildPanelRounds } from './rounds.js';
import { updatePanelWithHint } from './serialize.js';
import { extendRoundCap, type PanelConfig } from './types.js';

export interface PanelContinuation {
  /** User's new viewpoint / follow-up prompt driving the reopened debate. */
  prompt: string;
  /** First debate round number to execute (continues after previous rounds). */
  startRound: number;
  /** Reuse the prior completed scout brief when available. */
  skipScout: boolean;
}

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
      digest: parsed.digest !== false,
    };
  } catch {
    return null;
  }
}

function notesSection(notes: { text: string }[]): string {
  const texts = notes.map((note) => note.text.trim()).filter(Boolean);
  if (texts.length === 0) return '';
  return `## 用户补充要求\n${texts.map((note) => `- ${note}`).join('\n')}`;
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

/** Prompt budgets; keeps combined scout + plan + positions safe for smaller context windows. */
const POSITIONS_MAX_CHARS = 48_000;
const CONTINUE_POSITIONS_WITH_PLAN_CHARS = 16_000;
const CONTINUE_POSITIONS_NO_PLAN_CHARS = 32_000;
const CONTINUE_SYNTH_WITH_PLAN_CHARS = 24_000;
const POSITION_MAX_CHARS = 6_000;
const EXISTING_PLAN_MAX_CHARS = 12_000;
const SCOUT_MAX_CHARS = 12_000;

function trimToBudget(text: string, maxChars: number, note = '…（后文已省略）'): string {
  const value = text.trim();
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}\n${note}`;
}

/**
 * The host's synthesis context must not depend on the room projection's
 * newest-six window. Gather panel positions across all turns of the panel,
 * newest rounds first so the cap drops the oldest drafts instead of the latest revisions.
 */
function positionsText(
  ctx: AppContext,
  panelId: string,
  upToRound?: number,
  fromRound?: number,
  maxChars = POSITIONS_MAX_CHARS,
): { text: string; omitted: number } {
  const tasks = ctx.db
    .turns.listTasksByPanel(panelId)
    .filter(
      (task) =>
        task.panel_id === panelId &&
        (task.panel_phase === 'diverge' || task.panel_phase === 'critique') &&
        (upToRound === undefined || (task.panel_round ?? 0) <= upToRound) &&
        (fromRound === undefined || (task.panel_round ?? 0) >= fromRound),
    );
  const ordered = [...tasks].sort(
    (a, b) => (b.panel_round ?? 0) - (a.panel_round ?? 0) || b.created_at - a.created_at,
  );
  const parts: string[] = [];
  let used = 0;
  let omitted = 0;
  for (const task of ordered) {
    const message = ctx.db.turns.getTaskMessage(task.id)?.content?.trim();
    if (!message) continue;
    const agent = getAgent(ctx.db, task.agent_id);
    const header = `### ${agent?.name ?? task.agent_id}（第 ${task.panel_round ?? '?'} 轮）\n`;
    const body = trimToBudget(message, POSITION_MAX_CHARS, '…（本条观点过长，后文已省略）');
    const text = `${header}${body}`;
    if (used + text.length > maxChars) {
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

/** Persist a durable meeting record; a failure must not change the meeting outcome. */
function writeMeetingMinutes(
  ctx: AppContext,
  input: {
    panel: PanelRow;
    session: SessionRow;
    workspace: WorkspaceRow;
    host: { name: string };
    advisors: { name: string }[];
    turnId: string;
    planDocId: string;
  },
): void {
  try {
    const rounds = buildPanelRounds({
      panelId: input.panel.id,
      tasks: ctx.db.turns.listTasksByPanel(input.panel.id),
      messageFor: (taskId) => ctx.db.turns.getTaskMessage(taskId),
      agentName: (agentId) => getAgent(ctx.db, agentId)?.name ?? agentId,
    }).rounds;
    let planTitle = input.planDocId;
    try {
      planTitle = ctx.knowledge.get(input.workspace.id, input.planDocId).title;
    } catch {
      // Keep the id as the best available reference.
    }
    const roundLines: string[] = [];
    for (const round of rounds) {
      if (!round.summary) continue;
      const label =
        round.round === 0
          ? '勘察'
          : round.phase === 'diverge'
            ? `第 ${round.round} 轮 · 独立提案`
            : `第 ${round.round} 轮 · 互评`;
      const failed = round.failed > 0 ? `（${round.failed} 人未完成）` : '';
      roundLines.push(`### ${label}${failed}`, round.summary, '');
    }
    const body = [
      `# 会议纪要 · ${input.panel.idea}`,
      '',
      `- 想法：${input.panel.idea}`,
      `- 主持人：${input.host.name}`,
      `- 阁员：${input.advisors.map((advisor) => advisor.name).join('、')}`,
      `- 方案：${planTitle}`,
      '',
      '## 每轮小结',
      roundLines.length > 0 ? roundLines.join('\n').trimEnd() : '（本次会议未开启每轮摘要）',
      '',
      '## 时间线',
      `会话：${input.session.title ?? input.panel.idea}（${input.session.id}）`,
    ].join('\n');
    const title = `会议纪要 · ${input.panel.idea.slice(0, 80)}`;
    const sessionMarker = `（${input.session.id}）`;
    const existingMinutes = ctx.knowledge
      .list(input.workspace.id, { kind: 'note' })
      .find((doc) => {
        if (!doc.title.startsWith('会议纪要 · ')) return false;
        try {
          return ctx.knowledge.get(input.workspace.id, doc.id).body.includes(sessionMarker);
        } catch {
          return false;
        }
      });
    if (existingMinutes) {
      ctx.knowledge.updateAgentDocument(input.workspace.id, existingMinutes.id, { title, body });
    } else {
      ctx.knowledge.createAgentDocument(input.workspace.id, {
        title,
        body,
        kind: 'note',
      });
    }
    try {
      ctx.knowledgeIndex?.syncWorkspace(input.workspace.id);
    } catch (err) {
      log.warn(`knowledge index sync failed after meeting minutes for ${input.panel.id}`, err);
    }
  } catch (err) {
    log.warn(`panel ${input.panel.id}: failed to write meeting minutes`, err);
  }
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
  continuation?: PanelContinuation,
): Promise<void> {
  const panel = ctx.db.turns.getPanel(panelId);
  if (!panel) return;
  if (panel.status === 'cancelled' || panel.status === 'done' || panel.status === 'failed') return;

  const config = parseConfig(panel);
  const session = ctx.db.sessions.getSession(panel.session_id);
  const workspace = session ? ctx.db.workspaces.getWorkspace(panel.workspace_id) : undefined;
  const host = config ? getAgent(ctx.db, config.hostAgentId) : null;
  const advisors = config
    ? config.advisorIds.map((id) => getAgent(ctx.db, id)).filter((agent) => agent !== null)
    : [];
  const turnId = panel.turn_id;
  if (!config || !session || !workspace || !host || !turnId) {
    updatePanelWithHint(ctx, panelId, {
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
    ctx.db.turns.finishTurnIfSettled(turnId, Date.now());
  };
  const cancelled = (): boolean => {
    const current = ctx.db.turns.getPanel(panelId);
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
    ctx.db.turns.createTask({
      id,
      sessionId: session.id,
      turnId,
      agentId,
      source: 'panel',
      prompt,
      needsWrite: false,
      snapshotSeq: ctx.db.messages.maxCommittedSeq(session.id),
      now,
      panelId,
      panelPhase: phase,
      panelRound: round,
    });
    return ctx.db.turns.getTask(id)!;
  };
  const timedOut = (task: AgentTaskRow, error: string): TaskOutcome => ({
    taskId: task.id,
    agentId: task.agent_id,
    status: 'failed',
    messageId: null,
    error,
  });

  const cancelTaskRun = (taskId: string, reason: string): void => {
    const runId = ctx.db.turns.getTask(taskId)?.run_id;
    if (runId) getActiveRun(runId)?.cancel(reason);
  };

  /**
   * A round awaits every member. Without a deadline a single stuck run — e.g.
   * an external runtime waiting on an approval nobody is watching — would hang
   * the whole meeting, since the wall-clock check only runs between rounds.
   */
  const runWithDeadline = async (
    task: AgentTaskRow,
    timeoutOverride?: number,
  ): Promise<TaskOutcome> => {
    const remaining = config.budget.wallClockMs - (Date.now() - startedAt);
    const ms = Math.min(remaining, timeoutOverride ?? remaining);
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
  const runAll = async (
    tasks: AgentTaskRow[],
    timeoutOverride?: number,
  ): Promise<TaskOutcome[]> =>
    Promise.all(tasks.map((task) => runWithDeadline(task, timeoutOverride)));

  /** Host's per-round summary; failure is cosmetic and must not fail the meeting. */
  const digestRound = async (round: number, outcomes: TaskOutcome[]): Promise<void> => {
    const failedNames = outcomes
      .filter((outcome) => outcome.status !== 'done')
      .map((outcome) => getAgent(ctx.db, outcome.agentId)?.name ?? outcome.agentId);
    const prompt = [
      DIGEST_PROMPT,
      block('想法', panel.idea),
      continuation ? block('用户新观点', continuation.prompt) : '',
      positionsSection('本轮观点', positionsText(ctx, panelId, round, round)),
      failedNames.length ? `## 本轮失败\n${failedNames.join('、')} 未完成` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    const task = createTask(host.id, 'digest', round, prompt);
    const [outcome] = await runAll([task], 60_000);
    if (outcome?.status !== 'done') {
      log.warn(`panel ${panelId}: round ${round} digest failed; continuing without a summary`);
    }
  };

  const fail = (message: string): void => {
    log.warn(`panel ${panelId} failed: ${message}`);
    updatePanelWithHint(ctx, panelId, { status: 'failed', error: message });
    finish();
  };

  try {
    // Load the prior plan (if any) when continuing a finished meeting so
    // advisors can critique it directly against the user's new viewpoint.
    let existingPlanText = '';
    let existingPlanLocked = false;
    if (continuation && panel.plan_doc_id) {
      try {
        const doc = ctx.knowledge?.get(workspace.id, panel.plan_doc_id);
        if (doc) {
          existingPlanLocked = (doc.planStatus ?? 'draft') !== 'draft';
          existingPlanText = trimToBudget(doc.body ?? '', EXISTING_PLAN_MAX_CHARS);
        }
      } catch {
        // Plan doc may have been deleted; continue cleanly without it.
      }
    }

    // Scout: reuse the completed round-0 survey when continuing, otherwise run it.
    let scoutText = '';
    if (continuation?.skipScout) {
      const priorScout = [...ctx.db.turns.listTasksByPanel(panelId)]
        .reverse()
        .find((task) => task.panel_phase === 'scout' && task.status === 'done');
      scoutText = priorScout ? (ctx.db.turns.getTaskMessage(priorScout.id)?.content ?? '') : '';
    }
    if (!scoutText) {
      updatePanelWithHint(ctx, panelId, { status: 'scouting', phase: 'scout', round: 0, error: null });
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
      scoutText = ctx.db.turns.getTaskMessage(scoutTask.id)?.content ?? '';
    }
    const boundedScoutText = trimToBudget(scoutText, SCOUT_MAX_CHARS);

    // Diverge (round 1) then critique/revision (rounds 2..N), or continuation
    // critique rounds starting at `continuation.startRound`.
    const startRound = continuation?.startRound ?? 1;
    const advisorIds = new Set(advisors.map((advisor) => advisor!.id));
    let lastDebate: { round: number; phase: string; prompt: string } | null = null;
    for (let round = startRound; ; round += 1) {
      if (cancelled()) return;
      const currentMax = ctx.db.turns.getPanel(panelId)?.max_rounds ?? config.maxRounds;
      if (round > currentMax) break;
      if (Date.now() - startedAt > config.budget.wallClockMs) {
        log.warn(`panel ${panelId}: wall clock exceeded; converging with current positions`);
        break;
      }
      const isInitialDiverge = !continuation && round === 1;
      const isFirstContinueRound = Boolean(continuation && round === startRound);
      const phase = isInitialDiverge ? 'diverge' : 'critique';
      updatePanelWithHint(ctx, panelId, { status: 'debating', phase, round });
      const roundNotes = consumeNotesForAdvisees(ctx.db, panelId, advisorIds);
      const globalNotes = roundNotes.filter((note) => note.agentId === null);
      const notesFor = (agentId: string): string =>
        notesSection([...globalNotes, ...roundNotes.filter((note) => note.agentId === agentId)]);
      const continuePositionsBudget = existingPlanText
        ? CONTINUE_POSITIONS_WITH_PLAN_CHARS
        : CONTINUE_POSITIONS_NO_PLAN_CHARS;
      const previous = isInitialDiverge
        ? ''
        : isFirstContinueRound
          ? positionsSection(
              '前序讨论观点',
              positionsText(ctx, panelId, round - 1, undefined, continuePositionsBudget),
            )
          : positionsSection('上一轮观点', positionsText(ctx, panelId, round - 1, round - 1));
      const basePrompt = [
        isInitialDiverge
          ? DIVERGE_PROMPT
          : isFirstContinueRound
            ? CONTINUE_PROMPT
            : CRITIQUE_PROMPT,
        block('想法', panel.idea),
        block('勘察简报', boundedScoutText),
        continuation ? block('当前方案', existingPlanText) : '',
        previous,
        continuation ? block('用户新观点（本轮再议焦点）', continuation.prompt) : '',
      ]
        .filter(Boolean)
        .join('\n\n');
      const tasks = advisors.map((advisor) =>
        createTask(advisor!.id, phase, round, [basePrompt, notesFor(advisor!.id)].filter(Boolean).join('\n\n')),
      );
      lastDebate = { round, phase, prompt: basePrompt };
      const outcomes = await runAll(tasks);
      if (cancelled()) return;
      const done = outcomes.filter((outcome) => outcome.status === 'done').length;
      log.info(`panel ${panelId}: round ${round} ${phase}, ${done}/${outcomes.length} done`);
      if (done === 0) {
        fail(`no advisor completed round ${round}`);
        return;
      }
      // Round-boundary controls: a converge wins over an extend queued together.
      // Checked before the digest so "stop after this round" is not delayed by a
      // summary call the user no longer wants.
      const control = consumeControl(ctx.db, panelId);
      if (control.converge) {
        log.info(`panel ${panelId}: converging early after round ${round}`);
        break;
      }
      if (control.extendCount > 0) {
        const max = ctx.db.turns.getPanel(panelId)?.max_rounds ?? currentMax;
        const next = Math.min(extendRoundCap(round), max + control.extendCount);
        if (next > max) {
          updatePanelWithHint(ctx, panelId, { maxRounds: next });
          log.info(`panel ${panelId}: user extended the meeting to ${next} rounds`);
        }
      }
      if (config.digest) {
        await digestRound(round, outcomes);
        if (cancelled()) return;
      }
    }

    // Synthesize; the host must call save_plan (unless an existing plan is locked).
    if (cancelled()) return;
    updatePanelWithHint(ctx, panelId, { status: 'synthesizing', phase: 'synth' });
    const reruns = consumeReruns(ctx.db, panelId);
    const debate = lastDebate;
    if (reruns.length > 0 && debate) {
      const targets = advisors.filter((advisor) => reruns.includes(advisor!.id));
      const rerunTasks = targets.map((advisor) =>
        createTask(advisor!.id, debate.phase, debate.round, debate.prompt),
      );
      log.info(`panel ${panelId}: rerunning ${rerunTasks.length} advisor(s) before synthesis`);
      const outcomes = await runAll(rerunTasks);
      if (cancelled()) return;
      const done = outcomes.filter((outcome) => outcome.status === 'done').length;
      log.info(`panel ${panelId}: rerun ${done}/${outcomes.length} done; continuing`);
    }
    const notes = notesSection(consumeRemainingNotes(ctx.db, panelId));
    const synthPositionsBudget =
      continuation && existingPlanText ? CONTINUE_SYNTH_WITH_PLAN_CHARS : POSITIONS_MAX_CHARS;
    const positions = positionsText(ctx, panelId, undefined, undefined, synthPositionsBudget);
    const synthPrompt = [
      SYNTH_PROMPT,
      existingPlanLocked ? SYNTH_LOCKED_NOTE : '',
      block('想法', panel.idea),
      block('勘察简报', boundedScoutText),
      continuation ? block('当前方案', existingPlanText) : '',
      continuation ? block('用户新观点（再议焦点）', continuation.prompt) : '',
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

    const planSnapshot = (
      planDocId: string | null | undefined,
    ): { id: string; updatedAt: number | null; body: string } | null => {
      if (!planDocId) return null;
      try {
        const doc = ctx.knowledge?.get(workspace.id, planDocId);
        if (!doc) return { id: planDocId, updatedAt: null, body: '' };
        return { id: planDocId, updatedAt: doc.updatedAt ?? null, body: doc.body ?? '' };
      } catch {
        return { id: planDocId, updatedAt: null, body: '' };
      }
    };
    const planBefore = planSnapshot(ctx.db.turns.getPanel(panelId)?.plan_doc_id);
    const synthRound = (ctx.db.turns.getPanel(panelId)?.max_rounds ?? config.maxRounds) + 1;
    let synthOutcome = await runSynth(synthRound);
    if (cancelled()) return;
    const hasPlanUpdated = (): boolean => {
      const planAfter = planSnapshot(ctx.db.turns.getPanel(panelId)?.plan_doc_id);
      if (!planAfter) return false;
      return (
        planBefore === null ||
        planAfter.id !== planBefore.id ||
        planAfter.updatedAt !== planBefore.updatedAt ||
        planAfter.body !== planBefore.body
      );
    };
    let planUpdated = hasPlanUpdated();
    // One retry, and only when the failed attempt did not create or update the plan.
    if (synthOutcome?.status !== 'done' && !planUpdated) {
      log.warn(`panel ${panelId}: synthesis failed; retrying once`);
      synthOutcome = await runSynth(synthRound + 1);
      if (cancelled()) return;
      planUpdated = hasPlanUpdated();
    }

    const latest = ctx.db.turns.getPanel(panelId);
    if (latest?.plan_doc_id && (synthOutcome?.status === 'done' || !continuation || planUpdated)) {
      writeMeetingMinutes(ctx, {
        panel,
        session,
        workspace,
        host,
        advisors,
        turnId,
        planDocId: latest.plan_doc_id,
      });
      updatePanelWithHint(ctx, panelId, { status: 'done', error: null });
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
    updatePanelWithHint(ctx, panelId, { status: 'failed', error: message });
    finish();
  }
}
