import type { DatabaseSync } from 'node:sqlite';
import type { Db } from '../db.js';
import { serializeModelParameters } from '../model-selection.js';
import type { PermissionGrantRow, SessionRow } from '../rows/index.js';
import { DbRepo } from './base.js';
import {
  queryChildSessionsPage,
  queryRecentUserSessionsForRuntimeRanking,
  queryWorkspaceSessionsPage,
  queryWorkspaceSessionTitles,
  type RecentUserSessionRuntimeRow,
  type WorkspaceSessionTitleCursor,
} from './session-queries.js';

export class SessionRepo extends DbRepo {
  constructor(
    readonly root: Db,
    db: DatabaseSync,
  ) {
    super(db);
  }

  // ---- sessions ----

  createSession(input: {
    id: string;
    runtime: string;
    workspaceId: string;
    permissionMode: string;
    cwd: string;
    model?: string | null;
    modelParameters?: Record<string, string> | null;
    native_session_id?: string | null;
    title?: string | null;
    /** Hidden command-task sessions use `command`; visible chat sessions use `chat`. */
    kind?: 'chat' | 'command';
    /** `task_config` marks the reusable AI authoring chat; `peer` hides remote runs. */
    purpose?: 'task_config' | 'peer' | 'cabinet' | null;
    /** Non-null locks this session to a 1:1 direct chat with the given Bot. */
    directAgentId?: string | null;
    /** Implementation session bound to a plan document. */
    planId?: string | null;
    /** Parent session that delegated this child session. */
    parentSessionId?: string | null;
    /** Delegation batch identifier grouping sibling child sessions. */
    delegationBatchId?: string | null;
  }): SessionRow {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO sessions (id, runtime, native_session_id, workspace_id, permission_mode, model, model_parameters, cwd, title, kind, purpose, direct_agent_id, plan_id, parent_session_id, delegation_batch_id, created_at, last_active_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.runtime,
        input.native_session_id ?? null,
        input.workspaceId,
        input.permissionMode,
        input.model ?? null,
        serializeModelParameters(input.modelParameters ?? null),
        input.cwd,
        input.title ?? null,
        input.kind ?? 'chat',
        input.purpose ?? null,
        input.directAgentId ?? null,
        input.planId ?? null,
        input.parentSessionId ?? null,
        input.delegationBatchId ?? null,
        now,
        now,
      );
    // Shadow rows (P0): give a brand-new session its leader and thread right
    // away, so the shadow tables stay complete without waiting for a backfill
    // run. Nothing reads them yet.
    this.ensureShadowSessionRows(input.id);
    return this.getSession(input.id) as SessionRow;
  }

  /**
   * Create the (leader, thread) pair for a session if it is missing.
   *
   * Idempotent and failure-tolerant: P0's shadow tables must never fail a user
   * request, so anything unexpected here is swallowed.
   */
  ensureShadowSessionRows(sessionId: string): void {
    try {
      const session = this.getSession(sessionId);
      if (!session) return;
      if (session.kind !== 'chat' && session.kind !== 'command') return;
      const workspaceId = session.workspace_id;
      if (!workspaceId || !this.root.workspaces.getWorkspace(workspaceId)) return;
      const agent = this.root.agents.ensureImplicitAgent(workspaceId, session.runtime);
      this.db
        .prepare(
          `INSERT OR IGNORE INTO session_agents (session_id, agent_id, role, added_by, joined_at)
           VALUES (?, ?, 'leader', NULL, ?)`,
        )
        .run(sessionId, agent.id, session.created_at);
      this.db
        .prepare(
          `INSERT OR IGNORE INTO agent_threads
             (id, session_id, agent_id, backend, native_session_id, cwd,
              agent_version, status, last_seen_seq, created_at, last_used_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, 'idle', 0, ?, ?)`,
        )
        .run(
          `th_${sessionId}`,
          sessionId,
          agent.id,
          session.runtime,
          session.native_session_id,
          session.cwd,
          session.created_at,
          session.last_active_at,
        );
    } catch {
      // Shadow-only: never block or fail session creation.
    }
  }

  getSession(id: string): SessionRow | undefined {
    return this.db.prepare(`SELECT * FROM sessions WHERE id = ?`).get(id) as unknown as SessionRow | undefined;
  }

  /** Latest implementation session bound to a plan in this workspace. */
  findSessionByPlanId(workspaceId: string, planId: string): SessionRow | undefined {
    return this.db
      .prepare(
        `SELECT * FROM sessions WHERE workspace_id = ? AND plan_id = ? AND kind = 'chat'
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(workspaceId, planId) as unknown as SessionRow | undefined;
  }

  /** Visible sessions for clients. Hidden command-task sessions are excluded. */
  listSessions(workspaceId?: string): SessionRow[] {
    if (workspaceId) {
      return this.db
        .prepare(
          `SELECT * FROM sessions WHERE workspace_id = ? AND kind = 'chat'
             AND (purpose IS NULL OR purpose <> 'peer')
           ORDER BY last_active_at DESC`,
        )
        .all(workspaceId) as unknown as SessionRow[];
    }
    return this.db
      .prepare(
        `SELECT * FROM sessions WHERE kind = 'chat' AND (purpose IS NULL OR purpose <> 'peer')
         ORDER BY last_active_at DESC`,
      )
      .all() as unknown as SessionRow[];
  }

  /** Child sessions delegated from a parent session, newest first. */
  listChildSessions(parentSessionId: string): SessionRow[] {
    return this.db
      .prepare(
        `SELECT * FROM sessions
         WHERE parent_session_id = ? AND kind = 'chat'
         ORDER BY last_active_at DESC, created_at DESC`,
      )
      .all(parentSessionId) as unknown as SessionRow[];
  }

  /** Bounded slice of child sessions delegated from a parent session, newest first. */
  listChildSessionsPage(
    parentSessionId: string,
    limit: number,
    offset = 0,
  ): { sessions: SessionRow[]; total: number; hasMore: boolean } {
    return queryChildSessionsPage(this.db, parentSessionId, limit, offset);
  }

  /** Bounded SQL title search inside one workspace (excludes hidden command & peer sessions). */
  searchWorkspaceSessionTitles(
    workspaceId: string,
    query: string,
    options: {
      excludeSessionId?: string;
      limit: number;
      beforeLastActiveAt?: number;
      beforeId?: string;
    },
  ): {
    sessions: SessionRow[];
    hasMore: boolean;
    nextTitleCursor: WorkspaceSessionTitleCursor | null;
  } {
    return queryWorkspaceSessionTitles(this.db, workspaceId, query, options);
  }

  setSessionDelegationBatch(sessionId: string, batchId: string | null): void {
    this.db
      .prepare(`UPDATE sessions SET delegation_batch_id = ? WHERE id = ?`)
      .run(batchId, sessionId);
  }

  /** Count visible chat sessions inside one workspace (excludes hidden command & peer sessions). */
  countVisibleSessions(workspaceId: string): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM sessions
         WHERE workspace_id = ? AND kind = 'chat'
           AND (purpose IS NULL OR purpose <> 'peer')`,
      )
      .get(workspaceId) as unknown as { cnt: number } | undefined;
    return Number(row?.cnt ?? 0);
  }

  /** Paginated visible chat sessions inside one workspace with SQL-level Bot filter. */
  listWorkspaceSessionsPage(
    workspaceId: string,
    options: {
      excludeSessionId?: string;
      agentId?: string;
      limit?: number;
      offset?: number;
    } = {},
  ): { total: number; sessions: SessionRow[] } {
    return queryWorkspaceSessionsPage(this.db, workspaceId, options);
  }

  /** Recent user-initiated chat sessions for automatic delegated runtime ranking. */
  listRecentUserSessionsForRuntimeRanking(
    workspaceId: string,
    limit = 7,
  ): RecentUserSessionRuntimeRow[] {
    return queryRecentUserSessionsForRuntimeRanking(this.db, workspaceId, limit);
  }

  /** Hidden sessions a remote peer is driving (`purpose='peer'`), newest first. */
  listPeerSessions(workspaceId?: string): SessionRow[] {
    if (workspaceId) {
      return this.db
        .prepare(
          `SELECT * FROM sessions WHERE workspace_id = ? AND kind = 'chat' AND purpose = 'peer'
           ORDER BY last_active_at DESC`,
        )
        .all(workspaceId) as unknown as SessionRow[];
    }
    return this.db
      .prepare(
        `SELECT * FROM sessions WHERE kind = 'chat' AND purpose = 'peer'
         ORDER BY last_active_at DESC`,
      )
      .all() as unknown as SessionRow[];
  }

  /** Internal cleanup view: includes hidden command sessions. */
  listAllSessions(workspaceId?: string): SessionRow[] {
    if (workspaceId) {
      return this.db
        .prepare(`SELECT * FROM sessions WHERE workspace_id = ? ORDER BY last_active_at DESC`)
        .all(workspaceId) as unknown as SessionRow[];
    }
    return this.db
      .prepare(`SELECT * FROM sessions ORDER BY last_active_at DESC`)
      .all() as unknown as SessionRow[];
  }

  /** All 1:1 direct-bot chat sessions across workspaces. */
  listDirectBotSessions(): SessionRow[] {
    return this.db
      .prepare(
        `SELECT * FROM sessions WHERE kind = 'chat' AND direct_agent_id IS NOT NULL
         ORDER BY last_active_at DESC`,
      )
      .all() as unknown as SessionRow[];
  }

  /** Latest permanent 1:1 chat session for a (workspace, Bot) pair, if any. */
  findDirectBotSession(workspaceId: string, directAgentId: string): SessionRow | undefined {
    return this.db
      .prepare(
        `SELECT * FROM sessions
         WHERE kind = 'chat' AND workspace_id = ? AND direct_agent_id = ?
         ORDER BY last_active_at DESC LIMIT 1`,
      )
      .get(workspaceId, directAgentId) as unknown as SessionRow | undefined;
  }

  /**
   * Prune historical records wholly older than `cutoffMs` inside one session
   * while leaving active/running work, cross-boundary turns, and the session
   * shell itself intact.
   */
  pruneSessionHistoryBefore(
    sessionId: string,
    cutoffMs: number,
  ): { prunedMessages: number; prunedRuns: number } {
    return this.root.transaction(() => {
      // Identify settled turns that finished wholly before `cutoffMs` so a turn
      // spanning the cutoff boundary is never split into an orphaned answer.
      // Each correlated EXISTS filters by `(session_id, turn_id)` to hit the
      // composite indexes in O(log n).
      const expiredTurnIds = (
        this.db
          .prepare(
            `SELECT t.id
             FROM session_turns t
             WHERE t.session_id = ?
               AND t.status <> 'running'
               AND t.created_at < ?
               AND NOT EXISTS (
                 SELECT 1 FROM agent_tasks k
                 WHERE k.session_id = t.session_id AND k.turn_id = t.id
                   AND (k.status IN ('queued', 'running') OR COALESCE(k.ended_at, k.started_at, k.created_at) >= ?)
               )
               AND NOT EXISTS (
                 SELECT 1 FROM runs r
                 WHERE r.session_id = t.session_id AND r.turn_id = t.id
                   AND (r.status = 'running' OR COALESCE(r.ended_at, r.started_at) >= ?)
               )
               AND NOT EXISTS (
                 SELECT 1 FROM messages m
                 WHERE m.session_id = t.session_id AND m.turn_id = t.id AND m.created_at >= ?
               )`,
          )
          .all(sessionId, cutoffMs, cutoffMs, cutoffMs, cutoffMs) as unknown as { id: string }[]
      ).map((row) => row.id);

      const expiredStandaloneRuns = (
        this.db
          .prepare(
            `SELECT id FROM runs
             WHERE session_id = ? AND turn_id IS NULL
               AND status <> 'running'
               AND COALESCE(ended_at, started_at) < ?`,
          )
          .all(sessionId, cutoffMs) as unknown as { id: string }[]
      ).map((row) => row.id);

      const expiredStandaloneMsgCount = Number(
        (
          this.db
            .prepare(
              `SELECT COUNT(*) AS cnt FROM messages
               WHERE session_id = ? AND turn_id IS NULL AND created_at < ?`,
            )
            .get(sessionId, cutoffMs) as unknown as { cnt: number } | undefined
        )?.cnt ?? 0,
      );

      const expiredOrphanEventCount = Number(
        (
          this.db
            .prepare(
              `SELECT COUNT(*) AS cnt FROM events
               WHERE session_id = ? AND created_at < ?
                 AND (run_id IS NULL OR NOT EXISTS (SELECT 1 FROM runs r WHERE r.id = events.run_id))`,
            )
            .get(sessionId, cutoffMs) as unknown as { cnt: number } | undefined
        )?.cnt ?? 0,
      );

      if (
        expiredTurnIds.length === 0 &&
        expiredStandaloneRuns.length === 0 &&
        expiredStandaloneMsgCount === 0 &&
        expiredOrphanEventCount === 0
      ) {
        return { prunedMessages: 0, prunedRuns: 0 };
      }

      // Preserve monotonic high-water marks before deleting rows so room_seq
      // and committed_seq never wrap back below open clients or thread cursors.
      const currentRoomFloor = this.maxRoomSeq(sessionId);
      const currentCommittedFloor = this.root.messages.maxCommittedSeq(sessionId);
      if (currentRoomFloor > 0 || currentCommittedFloor > 0) {
        this.db
          .prepare(
            `UPDATE sessions
             SET room_seq_floor = MAX(COALESCE(room_seq_floor, 0), ?),
                 committed_seq_floor = MAX(COALESCE(committed_seq_floor, 0), ?)
             WHERE id = ?`,
          )
          .run(currentRoomFloor, currentCommittedFloor, sessionId);
      }

      let prunedRuns = 0;
      let prunedMessages = 0;
      const CHUNK = 200;

      // Batch-delete expired turns in chunks to stay well under SQLite's bind
      // parameter limit while avoiding per-turn round trips.
      for (let i = 0; i < expiredTurnIds.length; i += CHUNK) {
        const batch = expiredTurnIds.slice(i, i + CHUNK);
        const ph = batch.map(() => '?').join(', ');
        const turnRunIds = (
          this.db
            .prepare(`SELECT id FROM runs WHERE session_id = ? AND turn_id IN (${ph})`)
            .all(sessionId, ...batch) as unknown as { id: string }[]
        ).map((row) => row.id);
        for (let j = 0; j < turnRunIds.length; j += CHUNK) {
          const runBatch = turnRunIds.slice(j, j + CHUNK);
          const runPh = runBatch.map(() => '?').join(', ');
          this.db.prepare(`DELETE FROM events WHERE run_id IN (${runPh})`).run(...runBatch);
        }
        const runInfo = this.db
          .prepare(`DELETE FROM runs WHERE session_id = ? AND turn_id IN (${ph})`)
          .run(sessionId, ...batch);
        prunedRuns += Number(runInfo.changes ?? 0);
        this.db
          .prepare(`DELETE FROM agent_tasks WHERE session_id = ? AND turn_id IN (${ph})`)
          .run(sessionId, ...batch);
        const msgInfo = this.db
          .prepare(`DELETE FROM messages WHERE session_id = ? AND turn_id IN (${ph})`)
          .run(sessionId, ...batch);
        prunedMessages += Number(msgInfo.changes ?? 0);
        this.db.prepare(`DELETE FROM session_turns WHERE id IN (${ph})`).run(...batch);
      }

      for (let i = 0; i < expiredStandaloneRuns.length; i += CHUNK) {
        const runBatch = expiredStandaloneRuns.slice(i, i + CHUNK);
        const runPh = runBatch.map(() => '?').join(', ');
        this.db.prepare(`DELETE FROM events WHERE run_id IN (${runPh})`).run(...runBatch);
        const runInfo = this.db.prepare(`DELETE FROM runs WHERE id IN (${runPh})`).run(...runBatch);
        prunedRuns += Number(runInfo.changes ?? 0);
      }

      if (expiredStandaloneMsgCount > 0) {
        const msgInfo = this.db
          .prepare(`DELETE FROM messages WHERE session_id = ? AND turn_id IS NULL AND created_at < ?`)
          .run(sessionId, cutoffMs);
        prunedMessages += Number(msgInfo.changes ?? 0);
      }

      // Clean up any orphaned events (no run_id, or run_id whose run row no
      // longer exists) that predate cutoffMs without touching retained runs or
      // room-level events belonging to a retained cross-boundary turn.
      const oldestRetainedTurnRow = this.db
        .prepare(`SELECT MIN(created_at) AS min_at FROM session_turns WHERE session_id = ?`)
        .get(sessionId) as { min_at: number | null } | undefined;
      const orphanRoomCutoff =
        oldestRetainedTurnRow?.min_at != null
          ? Math.min(cutoffMs, oldestRetainedTurnRow.min_at)
          : cutoffMs;
      this.db
        .prepare(
          `DELETE FROM events
           WHERE session_id = ?
             AND (
               (run_id IS NULL AND created_at < ?)
               OR (run_id IS NOT NULL AND created_at < ? AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.id = events.run_id))
             )`,
        )
        .run(sessionId, orphanRoomCutoff, cutoffMs);

      return { prunedMessages, prunedRuns };
    });
  }

  /**
   * Clear all display history, settled runs/events/turns, and native session
   * bindings in-place inside a single atomic transaction while preserving the
   * permanent session shell, monotonic sequence floors, membership, and grants.
   */
  clearSessionHistory(sessionId: string): {
    prunedMessages: number;
    prunedRuns: number;
    attachmentIds: string[];
  } {
    return this.root.transaction(() => {
      const currentRoomFloor = this.maxRoomSeq(sessionId);
      const currentCommittedFloor = this.root.messages.maxCommittedSeq(sessionId);
      const now = Date.now();
      this.db
        .prepare(
          `UPDATE sessions
           SET room_seq_floor = MAX(COALESCE(room_seq_floor, 0), ?),
               committed_seq_floor = MAX(COALESCE(committed_seq_floor, 0), ?),
               native_session_id = NULL
           WHERE id = ?`,
        )
        .run(currentRoomFloor, currentCommittedFloor, sessionId);
      this.db
        .prepare(
          `UPDATE agent_threads
           SET native_session_id = NULL, native_thread_id = NULL, remote_thread_key = NULL,
               status = 'broken', last_seen_seq = MAX(last_seen_seq, ?), last_used_at = ?
           WHERE session_id = ?`,
        )
        .run(currentCommittedFloor, now, sessionId);
      this.db
        .prepare(
          `DELETE FROM native_compactions
           WHERE thread_id IN (SELECT id FROM native_threads WHERE session_id = ?)`,
        )
        .run(sessionId);
      this.db
        .prepare(
          `DELETE FROM native_messages
           WHERE thread_id IN (SELECT id FROM native_threads WHERE session_id = ?)`,
        )
        .run(sessionId);
      this.db.prepare(`DELETE FROM native_threads WHERE session_id = ?`).run(sessionId);
      const attachmentIds = (
        this.db
          .prepare(`SELECT id FROM attachments WHERE session_id = ?`)
          .all(sessionId) as unknown as { id: string }[]
      ).map((row) => row.id);
      this.db.prepare(`DELETE FROM events WHERE session_id = ?`).run(sessionId);
      this.db
        .prepare(`DELETE FROM events WHERE run_id IN (SELECT id FROM runs WHERE session_id = ?)`)
        .run(sessionId);
      const runInfo = this.db.prepare(`DELETE FROM runs WHERE session_id = ?`).run(sessionId);
      this.db.prepare(`DELETE FROM agent_tasks WHERE session_id = ?`).run(sessionId);
      this.db.prepare(`DELETE FROM session_turns WHERE session_id = ?`).run(sessionId);
      const msgInfo = this.db.prepare(`DELETE FROM messages WHERE session_id = ?`).run(sessionId);
      return {
        prunedMessages: Number(msgInfo.changes ?? 0),
        prunedRuns: Number(runInfo.changes ?? 0),
        attachmentIds,
      };
    });
  }

  updateSessionCwd(id: string, cwd: string): void {
    this.db.prepare(`UPDATE sessions SET cwd = ? WHERE id = ?`).run(cwd, id);
  }

  touchSession(id: string): void {
    this.db.prepare(`UPDATE sessions SET last_active_at = ? WHERE id = ?`).run(Date.now(), id);
  }

  /** `normal` | `no_injection` | `off`; the capture pipeline reads this. */
  setSessionMemoryMode(id: string, mode: 'normal' | 'no_injection' | 'off'): void {
    this.db.prepare(`UPDATE sessions SET memory_mode = ? WHERE id = ?`).run(mode, id);
  }

  /** Highest message id currently stored for a session (0 when empty). */
  maxMessageId(sessionId: string): number {
    const row = this.db
      .prepare(`SELECT COALESCE(MAX(id), 0) AS id FROM messages WHERE session_id = ?`)
      .get(sessionId) as { id: number } | undefined;
    return Number(row?.id ?? 0);
  }

  /** Highest room-stream sequence ever issued for a session (0 when none). */
  maxRoomSeq(sessionId: string): number {
    const eventRow = this.db
      .prepare(`SELECT COALESCE(MAX(room_seq), 0) AS seq FROM events WHERE session_id = ?`)
      .get(sessionId) as { seq: number } | undefined;
    const sessionRow = this.db
      .prepare(`SELECT COALESCE(room_seq_floor, 0) AS floor FROM sessions WHERE id = ?`)
      .get(sessionId) as { floor: number } | undefined;
    return Math.max(Number(eventRow?.seq ?? 0), Number(sessionRow?.floor ?? 0));
  }

  /** Exclude messages at/below this id from automatic memory capture. */
  setSessionMemoryCaptureAfterMessageId(id: string, messageId: number): void {
    this.db
      .prepare(`UPDATE sessions SET memory_capture_after_message_id = ? WHERE id = ?`)
      .run(Math.max(0, Math.trunc(messageId)), id);
  }

  setSessionTitle(id: string, title: string): void {
    this.db.prepare(`UPDATE sessions SET title = ? WHERE id = ?`).run(title, id);
  }

  /**
   * Mirror the leader's backend onto the session row.
   *
   * `sessions.runtime` predates agents and is still what older clients read and
   * what the scheduler looks up. Keeping it equal to the leader's backend means
   * that old read path stays correct without changing those callers.
   */
  setSessionRuntime(id: string, runtime: string): void {
    this.db.prepare(`UPDATE sessions SET runtime = ? WHERE id = ?`).run(runtime, id);
  }

  setSessionModelSelection(
    id: string,
    model: string | null,
    modelParameters: Record<string, string> | null,
  ): void {
    this.db
      .prepare(`UPDATE sessions SET model = ?, model_parameters = ? WHERE id = ?`)
      .run(model, serializeModelParameters(modelParameters), id);
  }

  setNativeSessionId(id: string, nativeSessionId: string): void {
    this.db.prepare(`UPDATE sessions SET native_session_id = ? WHERE id = ?`).run(nativeSessionId, id);
    // Legacy mirror: keep the session's own column in step for readers that
    // have not moved to threads yet. The authoritative per-agent write is
    // `setAgentThreadNativeId` — this one must not touch other agents' threads.
    this.db
      .prepare(
        `UPDATE agent_threads SET native_session_id = ?, last_used_at = ?
         WHERE session_id = ? AND agent_id = (
           SELECT agent_id FROM session_agents WHERE session_id = ? AND role = 'leader'
         )`,
      )
      .run(nativeSessionId, Date.now(), id, id);
  }

  /**
   * Record the provider's handle on one specific thread.
   *
   * `sessions.native_session_id` mirrors the leader's conversation for readers
   * that predate agents (and for the scheduler, which looks the session up by
   * runtime), so it is kept in step whenever the leader's thread is written.
   * Other agents' threads never touch it — that is what stops one agent's
   * conversation from being handed to its room-mates.
   */
  setAgentThreadNativeId(threadId: string, nativeSessionId: string): void {
    const row = this.db
      .prepare(`SELECT session_id AS sessionId, agent_id AS agentId FROM agent_threads WHERE id = ?`)
      .get(threadId) as unknown as { sessionId: string; agentId: string } | undefined;
    this.db
      .prepare(`UPDATE agent_threads SET native_session_id = ?, status = 'idle', last_used_at = ? WHERE id = ?`)
      .run(nativeSessionId, Date.now(), threadId);
    if (!row) return;
    const leader = this.root.agents.getSessionLeader(row.sessionId);
    if (leader?.agent_id === row.agentId) {
      this.db
        .prepare(`UPDATE sessions SET native_session_id = ? WHERE id = ?`)
        .run(nativeSessionId, row.sessionId);
    }
  }

  /** Forget a native id the runtime no longer recognizes; the next run starts fresh. */
  clearNativeSessionId(id: string): void {
    this.db.prepare(`UPDATE sessions SET native_session_id = NULL WHERE id = ?`).run(id);
    this.db
      .prepare(
        `UPDATE agent_threads SET native_session_id = NULL
         WHERE session_id = ? AND agent_id = (
           SELECT agent_id FROM session_agents WHERE session_id = ? AND role = 'leader'
         )`,
      )
      .run(id, id);
  }

  setSessionPermissionMode(id: string, mode: string): void {
    this.db.prepare(`UPDATE sessions SET permission_mode = ? WHERE id = ?`).run(mode, id);
  }

  /** Drop one run's persisted events. */
  deleteEventsForRun(runId: string): void {
    this.db.prepare(`DELETE FROM events WHERE run_id = ?`).run(runId);
  }

  /**
   * Whether any session or room thread still points at this runtime
   * conversation id; such a conversation must survive another session's delete.
   */
  isNativeSessionReferenced(nativeSessionId: string): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 FROM sessions WHERE native_session_id = ?
         UNION ALL
         SELECT 1 FROM agent_threads WHERE native_session_id = ? OR native_thread_id = ?
         LIMIT 1`,
      )
      .get(nativeSessionId, nativeSessionId, nativeSessionId);
    return row !== undefined;
  }

  /**
   * Delete a session and every row whose lifetime is bound to it, atomically.
   *
   * DB rows only: in-flight runs, room streams, pending approvals, spill files
   * and attachment files are owned by `destroySession` (runs/session-destroy.ts), which
   * every caller outside db/ should use instead of this method.
   *
   * Do not wrap this in an outer transaction that may roll back: the call joins
   * it, so a rollback would restore the rows while `destroySession` has already
   * scheduled irreversible work (attachment files, runtime-side conversations).
   */
  deleteSession(id: string): void {
    this.root.transaction(() => this.deleteSessionRows(id));
    this.root.runs.clearRoomSeqCache(id);
  }

  private deleteSessionRows(id: string): void {
    // A task is meaningless without its bound session: delete it together with
    // the session instead of leaving a broken row in the task list.
    this.root.scheduledTasks.deleteScheduledTasksForSession(id);
    const runs = this.root.runs.listRuns(id);
    for (const run of runs) {
      this.deleteEventsForRun(run.id);
    }
    // Room-only events use a synthetic run id (session notices), so clearing by
    // event owner is not enough. session_id is the actual lifetime boundary.
    this.db.prepare(`DELETE FROM events WHERE session_id = ?`).run(id);
    this.db.prepare(`DELETE FROM runs WHERE session_id = ?`).run(id);
    this.db.prepare(`DELETE FROM messages WHERE session_id = ?`).run(id);
    this.db.prepare(`DELETE FROM session_permission_grants WHERE session_id = ?`).run(id);
    this.db.prepare(`DELETE FROM session_overview_items WHERE session_id = ?`).run(id);
    // Multi-agent rows have no foreign keys. A deleted session must not leave
    // turns/tasks/memberships/threads behind for roster and reconcile queries.
    this.db.prepare(`DELETE FROM agent_tasks WHERE session_id = ?`).run(id);
    this.db.prepare(`DELETE FROM session_turns WHERE session_id = ?`).run(id);
    this.db.prepare(`DELETE FROM session_agents WHERE session_id = ?`).run(id);
    this.db.prepare(`DELETE FROM agent_threads WHERE session_id = ?`).run(id);
    this.db
      .prepare(
        `DELETE FROM native_compactions WHERE thread_id IN
           (SELECT id FROM native_threads WHERE session_id = ?)`,
      )
      .run(id);
    this.db
      .prepare(
        `DELETE FROM native_messages WHERE thread_id IN
           (SELECT id FROM native_threads WHERE session_id = ?)`,
      )
      .run(id);
    this.db.prepare(`DELETE FROM native_threads WHERE session_id = ?`).run(id);
    // Detach delegated children so they keep their work as normal standalone
    // sessions rather than carrying a dangling `parent_session_id` reference.
    this.db
      .prepare(
        `UPDATE sessions
         SET parent_session_id = NULL, delegation_batch_id = NULL
         WHERE parent_session_id = ?`,
      )
      .run(id);
    // A peer thread mapped to this hidden session is recreated on the next
    // remote call (peer/runs.ts), so a dangling mapping has no value.
    this.db.prepare(`DELETE FROM peer_threads WHERE session_id = ?`).run(id);
    this.root.quickPrompts.deleteByScope('session', id);
    // A cabinet meeting and its ephemeral members die with the room. Bench
    // templates saved from those members keep their content but drop the now
    // dangling source link, so the next save can adopt them by name/legacy.
    const panel = this.root.turns.getPanelBySession(id);
    if (panel) {
      this.db
        .prepare(
          `UPDATE advisor_templates SET source_agent_id = NULL
           WHERE source_agent_id IN (SELECT id FROM agents WHERE panel_id = ?)`,
        )
        .run(panel.id);
      this.db.prepare(`DELETE FROM agents WHERE panel_id = ?`).run(panel.id);
      this.db.prepare(`DELETE FROM panels WHERE id = ?`).run(panel.id);
    }
    this.db.prepare(`DELETE FROM sessions WHERE id = ?`).run(id);
  }

  // ---- session permission grants ----

  listPermissionGrants(sessionId: string): PermissionGrantRow[] {
    return this.db
      .prepare(`SELECT * FROM session_permission_grants WHERE session_id = ? ORDER BY tool_name ASC`)
      .all(sessionId) as unknown as PermissionGrantRow[];
  }

  hasPermissionGrant(sessionId: string, toolName: string): boolean {
    const row = this.db
      .prepare(`SELECT 1 AS ok FROM session_permission_grants WHERE session_id = ? AND tool_name = ? LIMIT 1`)
      .get(sessionId, toolName) as unknown as { ok: number } | undefined;
    return row !== undefined;
  }

  addPermissionGrant(sessionId: string, toolName: string): void {
    this.db
      .prepare(
        `INSERT INTO session_permission_grants (session_id, tool_name, created_at)
         VALUES (?, ?, ?)
         ON CONFLICT(session_id, tool_name) DO NOTHING`,
      )
      .run(sessionId, toolName, Date.now());
  }

  deletePermissionGrant(sessionId: string, toolName: string): void {
    this.db
      .prepare(`DELETE FROM session_permission_grants WHERE session_id = ? AND tool_name = ?`)
      .run(sessionId, toolName);
  }

  deletePermissionGrants(sessionId: string): void {
    this.db.prepare(`DELETE FROM session_permission_grants WHERE session_id = ?`).run(sessionId);
  }
}
