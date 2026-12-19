import type { AppContext } from '../app/context.js';
import { log } from '../platform/log.js';
import type { NativeSessionRef } from '../runtimes/RuntimeDriver.js';

/** A runtime conversation owned by a paboot session that is being deleted. */
export interface OwnedNativeSession extends NativeSessionRef {
  runtime: string;
}

/**
 * Every runtime conversation a session owns: the legacy single-agent handle on
 * the session row plus each room member's thread. Read before the DB rows go.
 */
export function collectNativeSessions(ctx: AppContext, sessionId: string): OwnedNativeSession[] {
  const out = new Map<string, OwnedNativeSession>();
  const add = (runtime: string, id: string | null, cwd: string): void => {
    if (!id) return;
    out.set(`${runtime}\u0000${id}`, { runtime, nativeSessionId: id, cwd });
  };
  const session = ctx.db.sessions.getSession(sessionId);
  if (session) add(session.runtime, session.native_session_id, session.cwd);
  for (const thread of ctx.db.agents.listAgentThreads(sessionId)) {
    add(thread.backend, thread.native_session_id, thread.cwd);
    add(thread.backend, thread.native_thread_id, thread.cwd);
  }
  return [...out.values()];
}

/**
 * The runtime conversation(s) one agent holds in one session: its thread's
 * native id, plus the session-row mirror when the agent leads the room. Read
 * before a context reset / backend switch clears them.
 */
export function collectAgentNativeSessions(ctx: AppContext, sessionId: string, agentId: string): OwnedNativeSession[] {
  const out = new Map<string, OwnedNativeSession>();
  const add = (runtime: string, id: string | null, cwd: string): void => {
    if (!id) return;
    out.set(`${runtime}\u0000${id}`, { runtime, nativeSessionId: id, cwd });
  };
  const thread = ctx.db.agents.getAgentThread(sessionId, agentId);
  if (thread) {
    add(thread.backend, thread.native_session_id, thread.cwd);
    add(thread.backend, thread.native_thread_id, thread.cwd);
  }
  const session = ctx.db.sessions.getSession(sessionId);
  if (session && ctx.db.agents.getSessionLeader(sessionId)?.agent_id === agentId) {
    add(session.runtime, session.native_session_id, session.cwd);
  }
  return [...out.values()];
}

/** How long to wait for cancelled runs to exit before deleting their conversations. */
const RUN_EXIT_WAIT_MS = 30_000;
/**
 * Upper bound for one queued job (run-exit wait + every delete in it). A hung
 * CLI (e.g. a close that never returns) must not stall every later cleanup;
 * the stuck delete keeps running detached but the queue moves on.
 */
const JOB_TIMEOUT_MS = 3 * 60_000;

// One cleanup at a time: deleting a workspace can enqueue dozens of sessions,
// and each Codex/ACP delete spawns a CLI process.
let queue: Promise<void> = Promise.resolve();

/**
 * Delete runtime-side conversations in the background, after the paboot rows
 * are committed. Best-effort and never rejects:
 *   - waits (bounded, 30s) for the session's cancelled runs to exit first, so a
 *     dying CLI does not rewrite the transcript after it was removed and a live
 *     Codex thread is not rejected as busy. This is best-effort only: once the
 *     wait times out the delete proceeds anyway, and a CLI that is still
 *     alive could write its transcript back;
 *   - skips ids another session still references;
 *   - runtimes without `deleteNativeSession` (builtin: already in the DB,
 *     peer, internal) are skipped silently;
 *   - each job is capped at JOB_TIMEOUT_MS so one hung delete cannot block
 *     the queue.
 */
export function cleanupNativeSessions(
  ctx: AppContext,
  refs: readonly OwnedNativeSession[],
  runsExited: readonly Promise<unknown>[] = [],
): Promise<void> {
  if (refs.length === 0) return queue;
  const job = queue.then(() => withTimeout(runJob(ctx, refs, runsExited), JOB_TIMEOUT_MS, refs));
  queue = job.catch(() => undefined);
  return queue;
}

async function runJob(
  ctx: AppContext,
  refs: readonly OwnedNativeSession[],
  runsExited: readonly Promise<unknown>[],
): Promise<void> {
  await waitBounded(runsExited, RUN_EXIT_WAIT_MS);
  for (const ref of refs) {
    const driver = ctx.registry?.driver(ref.runtime);
    if (!driver?.deleteNativeSession) continue;
    if (ctx.db.sessions.isNativeSessionReferenced(ref.nativeSessionId)) continue;
    try {
      const result = await driver.deleteNativeSession({ nativeSessionId: ref.nativeSessionId, cwd: ref.cwd });
      if (result === 'unsupported') {
        log.info(`${ref.runtime} has no session delete; kept native session ${ref.nativeSessionId}`);
      } else {
        log.info(`${result} ${ref.runtime} native session ${ref.nativeSessionId}`);
      }
    } catch (err) {
      log.warn(`failed to delete ${ref.runtime} native session ${ref.nativeSessionId}: ${String(err)}`);
    }
  }
}

async function withTimeout(work: Promise<void>, ms: number, refs: readonly OwnedNativeSession[]): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      const ids = refs.map((ref) => `${ref.runtime}:${ref.nativeSessionId}`).join(', ');
      log.warn(`native session cleanup timed out after ${ms}ms; moving on (${ids})`);
      resolve();
    }, ms);
    timer.unref?.();
  });
  try {
    await Promise.race([work.catch(() => undefined), timedOut]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function waitBounded(promises: readonly Promise<unknown>[], ms: number): Promise<void> {
  if (promises.length === 0) return;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    Promise.allSettled(promises),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
      timer.unref?.();
    }),
  ]);
  if (timer) clearTimeout(timer);
}
