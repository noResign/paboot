import type { AgentTaskRow, RunUsage } from '../db/db.js';
import type {
  PanelFailureDto,
  PanelPhase,
  PanelRoundDto,
  PanelUsageDto,
} from '../types/api.js';

export interface RoundMessage {
  id: number;
  content: string;
}

export interface BuildPanelRoundsInput {
  panelId: string;
  tasks: AgentTaskRow[];
  messageFor: (taskId: string) => RoundMessage | undefined;
  agentName: (agentId: string) => string;
  /** Cumulative usage per run; absent in tests / partial contexts. */
  runUsage?: (runId: string) => RunUsage | undefined;
}

export interface BuiltPanelRounds {
  rounds: PanelRoundDto[];
  failures: PanelFailureDto[];
}

function phaseOf(tasks: AgentTaskRow[]): PanelPhase | null {
  const task = tasks.find((item) => item.panel_phase !== 'digest');
  const phase = task?.panel_phase;
  if (
    phase === 'scout' ||
    phase === 'diverge' ||
    phase === 'critique' ||
    phase === 'synth' ||
    phase === 'digest'
  ) {
    return phase;
  }
  return null;
}

function isTerminal(task: AgentTaskRow): boolean {
  return task.status !== 'queued' && task.status !== 'running';
}

/**
 * Derive per-round summaries from panel tasks. Nothing here is persisted: the
 * task rows plus their committed messages are the source of truth, so old
 * meetings get round dividers without a migration.
 */
export function buildPanelRounds(input: BuildPanelRoundsInput): BuiltPanelRounds {
  const tasks = input.tasks.filter((task) => task.panel_id === input.panelId);
  const byRound = new Map<number, AgentTaskRow[]>();
  for (const task of tasks) {
    const round = task.panel_round;
    if (round === null || round === undefined) continue;
    const list = byRound.get(round);
    if (list) list.push(task);
    else byRound.set(round, [task]);
  }

  const rounds: PanelRoundDto[] = [];
  for (const round of [...byRound.keys()].sort((a, b) => a - b)) {
    const group = byRound.get(round)!;
    const digestTask = group.find((task) => task.panel_phase === 'digest');
    const debate = group.filter((task) => task.panel_phase !== 'digest');
    if (debate.length === 0) continue;

    let first: { messageId: number; runId: string | null } | null = null;
    for (const task of debate) {
      const message = input.messageFor(task.id);
      if (message && (first === null || message.id < first.messageId)) {
        first = { messageId: message.id, runId: task.run_id };
      }
    }
    const digestMessage = digestTask ? input.messageFor(digestTask.id) : undefined;

    const startedAt = Math.min(...group.map((task) => task.created_at));
    const allTerminal = group.every(isTerminal);
    const endedAt = allTerminal
      ? Math.max(...group.map((task) => task.ended_at ?? task.created_at))
      : null;
    // One advisor occupies one slot even after a retry: a later success makes
    // the slot done, not "one more task".
    const byAgent = new Map<string, AgentTaskRow[]>();
    for (const task of debate) {
      const list = byAgent.get(task.agent_id);
      if (list) list.push(task);
      else byAgent.set(task.agent_id, [task]);
    }
    let done = 0;
    let failed = 0;
    for (const list of byAgent.values()) {
      if (list.some((task) => task.status === 'done')) done += 1;
      else if (list.some((task) => task.status === 'failed')) failed += 1;
    }

    const usage = usageOf(group, startedAt, endedAt, input.runUsage);
    rounds.push({
      round,
      phase: phaseOf(debate) ?? 'diverge',
      firstRunId: first?.runId ?? null,
      summaryRunId: digestTask?.run_id ?? null,
      summary: digestMessage?.content?.trim() || null,
      done,
      failed,
      total: byAgent.size,
      startedAt,
      endedAt,
      ...(usage ? { usage } : {}),
    });
  }

  // Failures are reported per (round, advisor) slot, so a successful retry
  // clears the earlier error instead of leaving a stale red banner.
  const slots = new Map<string, AgentTaskRow[]>();
  for (const task of tasks) {
    if (task.panel_phase === 'digest') continue;
    const key = `${task.panel_round ?? 'none'}:${task.agent_id}`;
    const list = slots.get(key);
    if (list) list.push(task);
    else slots.set(key, [task]);
  }
  const failures: PanelFailureDto[] = [];
  for (const list of slots.values()) {
    if (list.some((task) => task.status === 'done')) continue;
    const failedTask = [...list].reverse().find((task) => task.status === 'failed');
    if (!failedTask) continue;
    failures.push({
      agentId: failedTask.agent_id,
      name: input.agentName(failedTask.agent_id),
      taskId: failedTask.id,
      error: failedTask.error?.trim() || 'task failed',
    });
  }

  return { rounds, failures };
}

function usageOf(
  tasks: AgentTaskRow[],
  startedAt: number,
  endedAt: number | null,
  runUsage: BuildPanelRoundsInput['runUsage'],
): PanelUsageDto | undefined {
  if (!runUsage) return undefined;
  const runIds = new Set(
    tasks.map((task) => task.run_id).filter((id): id is string => Boolean(id)),
  );
  if (runIds.size === 0) return undefined;
  let inputTokens = 0;
  let outputTokens = 0;
  let cost = 0;
  let hasCost = false;
  let calls = 0;
  for (const runId of runIds) {
    const usage = runUsage(runId);
    if (!usage) continue;
    calls += 1;
    inputTokens += usage.inputTokens;
    outputTokens += usage.outputTokens;
    if (usage.costUsd !== null) {
      cost += usage.costUsd;
      hasCost = true;
    }
  }
  if (calls === 0) return undefined;
  return {
    calls,
    inputTokens,
    outputTokens,
    costUsd: hasCost ? cost : null,
    ms: Math.max(0, (endedAt ?? Date.now()) - startedAt),
  };
}

/** Sum the per-round usage; undefined when no runtime reported anything. */
export function sumPanelUsage(rounds: PanelRoundDto[]): PanelUsageDto | undefined {
  let calls = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cost = 0;
  let hasCost = false;
  let ms = 0;
  let seen = false;
  for (const round of rounds) {
    const usage = round.usage;
    if (!usage) continue;
    seen = true;
    calls += usage.calls;
    inputTokens += usage.inputTokens;
    outputTokens += usage.outputTokens;
    ms += usage.ms;
    if (usage.costUsd !== null) {
      cost += usage.costUsd;
      hasCost = true;
    }
  }
  if (!seen) return undefined;
  return { calls, inputTokens, outputTokens, costUsd: hasCost ? cost : null, ms };
}
