import type { AppContext } from '../app/context.js';
import { log } from '../platform/log.js';
import { closeSessionRoomStreams } from '../rooms/session-events.js';
import { listActiveRuns } from '../runtimes/active-runs.js';
import { cleanupNativeSessions, collectNativeSessions } from './native-session-cleanup.js';

/**
 * Tear a session down completely. Every caller outside `db/` (HTTP delete,
 * workspace cascade, rollback of a half-created room, hidden task sessions,
 * peer teardown) goes through here so none of them forgets a piece.
 *
 * Order matters:
 *   1. cancel in-flight runs so no child process is orphaned;
 *   2. close room streams and deny pending approvals;
 *   3. delete every DB row atomically (`db.sessions.deleteSession`);
 *   4. drop spill files, then attachment rows + files;
 *   5. in the background, delete the runtimes' own conversations (Claude
 *      transcript, Codex thread, ACP session) once the cancelled runs exited.
 *
 * Steps 1–4 up to the attachment cleanup run synchronously, so a caller that
 * cannot await still sees the session gone when this returns. Only the
 * attachment I/O is awaited; it is best-effort and the returned promise never
 * rejects, so `void destroySession(...)` is safe. Step 5 is fire-and-forget:
 * it can take seconds (waiting for a CLI to exit, spawning one to delete) and
 * must not hold up the HTTP response.
 */
export function destroySession(ctx: AppContext, sessionId: string, reason = 'session deleted'): Promise<void> {
  // Ids already known. A self-allocating runtime (Codex, ACP) whose first run
  // has not reported its id yet is covered by run-service: when the id arrives
  // after the session is gone, it is queued for deletion right there.
  const native = collectNativeSessions(ctx, sessionId);
  const runsExited: Promise<unknown>[] = [];
  for (const active of listActiveRuns()) {
    const row = ctx.db.runs.getRun(active.id);
    if (row && row.session_id === sessionId) {
      active.cancel(reason);
      runsExited.push(active.promise);
    }
  }
  closeSessionRoomStreams(sessionId);
  ctx.permissions.clearSession(sessionId);
  ctx.db.sessions.deleteSession(sessionId);
  try {
    ctx.spill?.removeSession(sessionId);
  } catch (err) {
    log.warn(`failed to remove spill for session ${sessionId}: ${String(err)}`);
  }
  void cleanupNativeSessions(ctx, native, runsExited);
  // Attachment rows are not part of the session transaction: their files must
  // go with them, and file I/O cannot sit inside a SQLite transaction. Doing it
  // after the DB commit means a failed delete never loses files of a session
  // that still exists; a leftover file is harmless.
  const attachments = ctx.attachments as AppContext['attachments'] | undefined;
  if (!attachments) return Promise.resolve();
  return attachments.deleteForSession(sessionId).then(
    () => undefined,
    (err: unknown) => log.warn(`failed to delete attachments for session ${sessionId}: ${String(err)}`),
  );
}
