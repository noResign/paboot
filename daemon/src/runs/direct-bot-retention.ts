import type { AppContext } from '../app/context.js';
import { isValidHistoryRetentionDays } from '../agents/index.js';
import { log } from '../platform/log.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface DirectBotPruneSummary {
  prunedSessions: number;
  prunedMessages: number;
  prunedRuns: number;
}

const pruningInFlight = new WeakSet<object>();

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * Remove expired display history (messages, settled runs/events/turns) and
 * expired attachments from permanent 1:1 direct-bot sessions according to each
 * Bot's own `history_retention_days` setting (`null` = keep forever). Active
 * sessions are skipped, and the pass yields between sessions so large histories
 * never starve live streams.
 */
export async function pruneDirectBotHistory(
  ctx: AppContext,
  now = Date.now(),
): Promise<DirectBotPruneSummary> {
  if (pruningInFlight.has(ctx.db)) {
    return { prunedSessions: 0, prunedMessages: 0, prunedRuns: 0 };
  }
  pruningInFlight.add(ctx.db);
  try {
    const sessions = ctx.db.sessions.listDirectBotSessions();
    let prunedSessions = 0;
    let prunedMessages = 0;
    let prunedRuns = 0;

    for (let index = 0; index < sessions.length; index += 1) {
      if (index > 0) await yieldEventLoop();
      const session = sessions[index]!;
      const directAgentId = session.direct_agent_id;
      if (!directAgentId) continue;
      const agent = ctx.db.agents.getAgent(directAgentId);
      const days = agent?.history_retention_days ?? null;
      if (days === null || !isValidHistoryRetentionDays(days)) continue;

      // Re-check live runs after any yield so we never trim underneath a run
      // that started between slices.
      const isRunning = ctx.db.runs
        .listRunningRuns()
        .some((run) => run.session_id === session.id);
      if (isRunning || ctx.db.turns.listOpenTasks(session.id).length > 0) {
        continue;
      }
      const cutoffMs = now - days * DAY_MS;
      const result = ctx.db.sessions.pruneSessionHistoryBefore(session.id, cutoffMs);
      if (ctx.attachments) {
        try {
          await ctx.attachments.deleteForSessionBefore(session.id, cutoffMs);
        } catch (err: unknown) {
          log.warn(
            `direct-bot retention: failed to delete expired attachments for ${session.id}: ${String(err)}`,
          );
        }
      }
      if (result.prunedMessages > 0 || result.prunedRuns > 0) {
        prunedSessions += 1;
        prunedMessages += result.prunedMessages;
        prunedRuns += result.prunedRuns;
      }
    }

    if (prunedSessions > 0) {
      log.info(
        `direct-bot retention: pruned ${prunedMessages} message(s) and ${prunedRuns} run(s) across ${prunedSessions} session(s)`,
      );
    }
    return { prunedSessions, prunedMessages, prunedRuns };
  } finally {
    pruningInFlight.delete(ctx.db);
  }
}
