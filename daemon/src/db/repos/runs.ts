import type { DatabaseSync, StatementSync } from 'node:sqlite';
import type { QuestionAnswers } from '../../types/api.js';
import type { Db } from '../db.js';
import { serializeModelParameters } from '../model-selection.js';
import type { EventRow, RunRow, RunUsage } from '../rows/index.js';
import { DbRepo } from './base.js';

function firstNumber(record: Record<string, unknown>, keys: readonly string[]): number | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return null;
}

export class RunRepo extends DbRepo {
  private readonly roomSeqHighWater = new Map<string, number>();
  private insertEventStmt: StatementSync | null = null;
  private updateRoomEventStmt: StatementSync | null = null;

  constructor(
    readonly root: Db,
    db: DatabaseSync,
  ) {
    super(db);
  }

  private getInsertEventStmt(): StatementSync {
    if (!this.insertEventStmt) {
      this.insertEventStmt = this.db.prepare(
        `INSERT INTO events (run_id, seq, type, payload, session_id, room_seq, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
    }
    return this.insertEventStmt;
  }

  private getUpdateRoomEventStmt(): StatementSync {
    if (!this.updateRoomEventStmt) {
      this.updateRoomEventStmt = this.db.prepare(
        `UPDATE events SET session_id = ?, room_seq = ? WHERE run_id = ? AND seq = ?`,
      );
    }
    return this.updateRoomEventStmt;
  }

  private noteRoomSeq(sessionId: string, roomSeq: number): void {
    const prev = this.roomSeqHighWater.get(sessionId) ?? 0;
    if (roomSeq > prev) this.roomSeqHighWater.set(sessionId, roomSeq);
  }

  setRunRemoteRunId(id: string, remoteRunId: string): void {
    this.db.prepare(`UPDATE runs SET remote_run_id = ? WHERE id = ?`).run(remoteRunId, id);
  }

  markRunUntrusted(id: string): void {
    this.db.prepare(`UPDATE runs SET untrusted_input = 1 WHERE id = ?`).run(id);
  }

  isRunUntrusted(id: string): boolean {
    const row = this.db
      .prepare(`SELECT untrusted_input FROM runs WHERE id = ?`)
      .get(id) as unknown as { untrusted_input?: number } | undefined;
    return row?.untrusted_input === 1;
  }

  /**
   * Next room-wide frame position for this session (read-only peek).
   *
   * One counter per session over every agent's frames. A single number is what
   * lets a reconnecting client say "I have seen up to N" instead of tracking a
   * cursor per run, which is the whole point of multiplexing the room stream.
   */
  nextRoomSeq(sessionId: string): number {
    const cached = this.roomSeqHighWater.get(sessionId) ?? 0;
    return Math.max(cached, this.root.sessions.maxRoomSeq(sessionId)) + 1;
  }

  /**
   * Allocate the next monotonic `room_seq` for a session in O(1) memory after
   * the first lookup, avoiding two `SELECT` queries per streaming delta.
   */
  allocateRoomSeq(sessionId: string): number {
    let current = this.roomSeqHighWater.get(sessionId);
    if (current === undefined) {
      current = this.root.sessions.maxRoomSeq(sessionId);
    }
    const next = current + 1;
    this.roomSeqHighWater.set(sessionId, next);
    return next;
  }

  /** Drop cached sequence state when a session is deleted. */
  clearRoomSeqCache(sessionId: string): void {
    this.roomSeqHighWater.delete(sessionId);
  }

  /** Replay a room's frames after a cursor, oldest first. */
  listRoomEvents(
    sessionId: string,
    afterRoomSeq = 0,
    limit = 500,
  ): {
    room_seq: number;
    run_id: string;
    seq: number;
    type: string;
    payload: string;
    created_at: number;
    task_id: string | null;
    agent_id: string | null;
  }[] {
    // Attribution is joined back from the run (and its task, when it has one):
    // a replayed frame must carry the same speaker a live one did, otherwise a
    // reconnecting client loses who said what for everything it missed. A
    // `/api/chat` run has no task row, so fall back to `runs.agent_id`.
    return this.db
      .prepare(
        `SELECT e.room_seq, e.run_id, e.seq, e.type, e.payload, e.created_at,
                t.id AS task_id, COALESCE(t.agent_id, r.agent_id) AS agent_id
         FROM events e
         LEFT JOIN agent_tasks t ON t.run_id = e.run_id
         LEFT JOIN runs r ON r.id = e.run_id
         WHERE e.session_id = ? AND e.room_seq > ? AND e.room_seq IS NOT NULL
         ORDER BY e.room_seq ASC LIMIT ?`,
      )
      .all(sessionId, afterRoomSeq, limit) as unknown as {
      room_seq: number;
      run_id: string;
      seq: number;
      type: string;
      payload: string;
      created_at: number;
      task_id: string | null;
      agent_id: string | null;
    }[];
  }

  // ---- runs ----

  createRun(input: {
    id: string;
    sessionId: string;
    runtime: string;
    model: string | null;
    modelParameters?: Record<string, string> | null;
    prompt: string;
    attachmentIds?: string[];
    status: string;
    commandId?: string | null;
    taskId?: string | null;
    trigger?: 'user' | 'scheduled' | 'run_now' | 'peer';
    permissionMode?: string | null;
    /** The agent that owns this run; defaults to the session leader. */
    agentId?: string | null;
    threadId?: string | null;
    turnId?: string | null;
    /** The peer this run talks to; NULL for local runs. */
    peerId?: string | null;
    /** B-side idempotency key for a peer call; unique per peer when present. */
    clientRunId?: string | null;
    /** The remote daemon's run id, used for cancel/reconciliation. */
    remoteRunId?: string | null;
  }): void {
    const shadow = this.shadowRunAttribution(input.sessionId);
    this.db
      .prepare(
        `INSERT INTO runs (id, session_id, runtime, model, model_parameters, status, prompt, attachment_ids, started_at, ended_at, exit_code, error, command_id, task_id, trigger, permission_mode, turn_id, agent_id, thread_id, peer_id, client_run_id, remote_run_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.sessionId,
        input.runtime,
        input.model,
        serializeModelParameters(input.modelParameters ?? null),
        input.status,
        input.prompt,
        JSON.stringify(input.attachmentIds ?? []),
        Date.now(),
        input.commandId ?? null,
        input.taskId ?? null,
        input.trigger ?? 'user',
        input.permissionMode ?? null,
        input.turnId ?? null,
        input.agentId ?? shadow.agentId,
        input.threadId ?? shadow.threadId,
        input.peerId ?? null,
        input.clientRunId ?? null,
        input.remoteRunId ?? null,
      );
  }

  /** Shadow-note the agent/thread a run belongs to. Never throws. */
  shadowRunAttribution(sessionId: string): { agentId: string | null; threadId: string | null } {
    try {
      const session = this.root.sessions.getSession(sessionId);
      if (!session) return { agentId: null, threadId: null };
      const leader = this.root.agents.getSessionLeader(sessionId);
      if (!leader) return { agentId: null, threadId: null };
      const thread = this.root.agents.getAgentThread(sessionId, leader.agent_id);
      return { agentId: leader.agent_id, threadId: thread?.id ?? null };
    } catch {
      // Shadow data must never break run creation.
      return { agentId: null, threadId: null };
    }
  }

  updateRun(
    id: string,
    update: { status?: string; endedAt?: number | null; exitCode?: number | null; error?: string | null },
  ): void {
    const current = this.getRun(id);
    if (!current) return;
    this.db
      .prepare(`UPDATE runs SET status = ?, ended_at = ?, exit_code = ?, error = ? WHERE id = ?`)
      .run(
        update.status ?? current.status,
        update.endedAt !== undefined ? update.endedAt : current.ended_at,
        update.exitCode !== undefined ? update.exitCode : current.exit_code,
        update.error !== undefined ? update.error : current.error,
        id,
      );
  }

  getRun(id: string): RunRow | undefined {
    return this.db.prepare(`SELECT * FROM runs WHERE id = ?`).get(id) as unknown as RunRow | undefined;
  }

  /** The run a peer already started for this idempotency key, if any. */
  getRunByPeerClientRun(peerId: string, clientRunId: string): RunRow | undefined {
    return this.db
      .prepare(`SELECT * FROM runs WHERE peer_id = ? AND client_run_id = ?`)
      .get(peerId, clientRunId) as unknown as RunRow | undefined;
  }

  /** The run a client command id already started, if any (see `createRun`). */
  getRunByCommandId(commandId: string): RunRow | undefined {
    return this.db.prepare(`SELECT * FROM runs WHERE command_id = ?`).get(commandId) as unknown as RunRow | undefined;
  }

  /**
   * Mark every run still `running` as `interrupted`, and append a terminal
   * `status` frame to each so its persisted stream stays well-formed for a
   * reconnect. Called once at boot: the in-memory active-run registry starts
   * empty, so a run the DB still calls `running` has no process behind it (the
   * daemon died mid-run) and would otherwise read as "running" forever.
   * Returns how many runs were repaired.
   */
  interruptOrphanedRuns(reason: string): number {
    const rows = this.db
      .prepare(`SELECT id FROM runs WHERE status = 'running'`)
      .all() as unknown as Array<{ id: string }>;

    const now = Date.now();
    // The process is gone, so every queued/running task is orphaned too. This
    // must run even when no run row survived (a task can die before its driver
    // starts and therefore has no run yet), otherwise roster `taskStatus` and
    // session turns stay busy forever.
    const openTasks = this.db
      .prepare(`SELECT id FROM agent_tasks WHERE status IN ('queued','running')`)
      .all() as unknown as Array<{ id: string }>;
    if (openTasks.length > 0) {
      const failTask = this.db.prepare(
        `UPDATE agent_tasks SET status = 'failed', ended_at = ?, error = ? WHERE id = ?`,
      );
      for (const task of openTasks) failTask.run(now, reason, task.id);
    }
    this.db
      .prepare(`UPDATE session_turns SET status = 'failed', ended_at = ? WHERE status = 'running'`)
      .run(now);

    if (rows.length === 0) return 0;
    const mark = this.db.prepare(
      `UPDATE runs SET status = 'interrupted', ended_at = ?, error = ? WHERE id = ?`,
    );
    const nextSeq = this.db.prepare(`SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM events WHERE run_id = ?`);
    for (const row of rows) {
      mark.run(now, reason, row.id);
      const seq = (nextSeq.get(row.id) as unknown as { seq: number }).seq;
      this.appendEvent(row.id, seq, 'status', { type: 'status', label: 'interrupted', terminal: true });
    }
    return rows.length;
  }

  /** In-flight runs: a row is `running` from creation until its outcome lands. */
  listRunningRuns(): RunRow[] {
    return this.db.prepare(`SELECT * FROM runs WHERE status = 'running'`).all() as unknown as RunRow[];
  }

  /** Fast indexed check for whether one session currently has any running run. */
  hasRunningRun(sessionId: string): boolean {
    const row = this.db
      .prepare(`SELECT 1 AS hit FROM runs WHERE session_id = ? AND status = 'running' LIMIT 1`)
      .get(sessionId) as { hit: number } | undefined;
    return row !== undefined;
  }

  /** Batch check: which of the given sessions currently have a running run. */
  listRunningSessionIds(sessionIds: readonly string[]): Set<string> {
    if (sessionIds.length === 0) return new Set();
    const placeholders = sessionIds.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT DISTINCT session_id FROM runs
         WHERE status = 'running' AND session_id IN (${placeholders})`,
      )
      .all(...sessionIds) as unknown as Array<{ session_id: string }>;
    return new Set(rows.map((r) => r.session_id));
  }

  /** Batch fetch the latest run row per session without loading full run histories. */
  getLatestRunsBySessionIds(sessionIds: readonly string[]): Map<string, RunRow> {
    const result = new Map<string, RunRow>();
    if (sessionIds.length === 0) return result;
    const placeholders = sessionIds.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT r.* FROM runs r
         JOIN (
           SELECT session_id, MAX(rowid) AS max_rowid
           FROM runs
           WHERE session_id IN (${placeholders})
           GROUP BY session_id
         ) latest ON r.rowid = latest.max_rowid`,
      )
      .all(...sessionIds) as unknown as RunRow[];
    for (const row of rows) {
      result.set(row.session_id, row);
    }
    return result;
  }

  /** Running runs for one agent in one session (the reset-context busy check). */
  listRunningRunsForAgent(sessionId: string, agentId: string): RunRow[] {
    return this.db
      .prepare(
        `SELECT * FROM runs
         WHERE session_id = ? AND agent_id = ? AND status = 'running'`,
      )
      .all(sessionId, agentId) as unknown as RunRow[];
  }

  listRuns(sessionId: string): RunRow[] {
    return this.db
      // `rowid` breaks the tie between a turn's runs: they are created in the
      // same millisecond, and clients draw the question on the first one.
      .prepare(`SELECT * FROM runs WHERE session_id = ? ORDER BY started_at ASC, rowid ASC`)
      .all(sessionId) as unknown as RunRow[];
  }

  /** Newest first, for a scheduled task's history panel. */
  listRunsByTask(taskId: string, limit = 20): RunRow[] {
    return this.db
      .prepare(`SELECT * FROM runs WHERE task_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?`)
      .all(taskId, limit) as unknown as RunRow[];
  }

  // ---- events ----

  /**
   * Append one frame to a run's event log.
   *
   * `sessionId`/`roomSeq` are the room-multiplexed coordinates: one cursor per
   * session over every agent's frames, so a client that reconnects can resume
   * with a single number instead of tracking N run cursors (07-client §1).
   */
  appendEvent(
    runId: string,
    seq: number,
    type: string,
    payload: unknown,
    room?: { sessionId: string; roomSeq: number },
  ): void {
    if (room) this.noteRoomSeq(room.sessionId, room.roomSeq);
    this.getInsertEventStmt().run(
      runId,
      seq,
      type,
      JSON.stringify(payload),
      room?.sessionId ?? null,
      room?.roomSeq ?? null,
      Date.now(),
    );
  }

  /**
   * Tag an already-persisted run frame with its room coordinates.
   *
   * `startSessionRun` writes every frame for the per-run replay; the room stream
   * is the same event, so it must *move* that row into the room rather than
   * insert a second copy — otherwise every frame is stored twice and a run
   * replay doubles. Frames with no existing row (session-level notices) are
   * inserted so replay still sees them.
   */
  appendRoomEvent(
    runId: string,
    seq: number,
    type: string,
    payload: unknown,
    sessionId: string,
    roomSeq: number,
  ): void {
    this.noteRoomSeq(sessionId, roomSeq);
    const updated = this.getUpdateRoomEventStmt().run(sessionId, roomSeq, runId, seq);
    if (Number(updated.changes) > 0) return;
    this.appendEvent(runId, seq, type, payload, { sessionId, roomSeq });
  }

  /**
   * Latest cumulative usage per run, from the persisted `usage` frames.
   *
   * Every runtime emits a final usage frame (builtin / Claude / Codex include
   * input/output tokens and cost; DeepSeek may only report cost/context). The
   * frame is cumulative, so the last non-null value wins rather than summing.
   */
  usageForRuns(runIds: readonly string[]): Map<string, RunUsage> {
    const result = new Map<string, RunUsage>();
    const unique = [...new Set(runIds)].filter(Boolean);
    if (unique.length === 0) return result;
    const placeholders = unique.map(() => '?').join(',');
    const rows = this.db
      .prepare(
        `SELECT run_id AS runId, payload FROM events
         WHERE run_id IN (${placeholders}) AND type = 'usage'
         ORDER BY run_id ASC, seq ASC`,
      )
      .all(...unique) as unknown as Array<{ runId: string; payload: string }>;
    for (const row of rows) {
      let frame: unknown;
      try {
        frame = JSON.parse(row.payload);
      } catch {
        continue;
      }
      if (!frame || typeof frame !== 'object') continue;
      const record = frame as Record<string, unknown>;
      const current = result.get(row.runId) ?? {
        inputTokens: 0,
        outputTokens: 0,
        costUsd: null,
        durationMs: null,
      };
      const usage = record['usage'];
      if (usage && typeof usage === 'object') {
        const usageRecord = usage as Record<string, unknown>;
        const input = firstNumber(usageRecord, ['input_tokens', 'inputTokens', 'prompt_tokens', 'promptTokens']);
        const output = firstNumber(usageRecord, ['output_tokens', 'outputTokens', 'completion_tokens', 'completionTokens']);
        if (input !== null) current.inputTokens = input;
        if (output !== null) current.outputTokens = output;
      }
      const cost = firstNumber(record, ['costUsd']);
      if (cost !== null) current.costUsd = cost;
      const duration = firstNumber(record, ['durationMs']);
      if (duration !== null) current.durationMs = duration;
      result.set(row.runId, current);
    }
    return result;
  }

  /**
   * Latest reported context occupancy per run from persisted `usage` events.
   * Prefers explicit `contextTokens`/`contextWindow` emitted by every runtime,
   * falling back to `usage.input_tokens` when a runtime omits `contextTokens`.
   */
  contextUsageForRuns(
    runIds: readonly string[],
  ): Map<string, { contextTokens: number | null; contextWindow: number | null }> {
    const result = new Map<string, { contextTokens: number | null; contextWindow: number | null }>();
    const unique = [...new Set(runIds)].filter(Boolean);
    if (unique.length === 0) return result;
    const placeholders = unique.map(() => '?').join(',');
    const rows = this.db
      .prepare(
        `SELECT run_id AS runId, payload FROM events
         WHERE run_id IN (${placeholders}) AND type = 'usage'
         ORDER BY run_id ASC, seq ASC`,
      )
      .all(...unique) as unknown as Array<{ runId: string; payload: string }>;
    for (const row of rows) {
      let frame: unknown;
      try {
        frame = JSON.parse(row.payload);
      } catch {
        continue;
      }
      if (!frame || typeof frame !== 'object') continue;
      const record = frame as Record<string, unknown>;
      const current = result.get(row.runId) ?? { contextTokens: null, contextWindow: null };
      const ctxTokens = firstNumber(record, ['contextTokens']);
      const ctxWindow = firstNumber(record, ['contextWindow']);
      if (ctxTokens !== null && ctxTokens > 0) {
        current.contextTokens = ctxTokens;
      } else if (current.contextTokens === null && record['usage'] && typeof record['usage'] === 'object') {
        const input = firstNumber(record['usage'] as Record<string, unknown>, [
          'input_tokens',
          'inputTokens',
          'prompt_tokens',
          'promptTokens',
        ]);
        if (input !== null && input > 0) current.contextTokens = input;
      }
      if (ctxWindow !== null && ctxWindow > 0) {
        current.contextWindow = ctxWindow;
      }
      if (current.contextTokens !== null || current.contextWindow !== null) {
        result.set(row.runId, current);
      }
    }
    return result;
  }

  listEvents(runId: string, afterSeq = 0): EventRow[] {
    return this.db
      .prepare(`SELECT * FROM events WHERE run_id = ? AND seq > ? ORDER BY seq ASC`)
      .all(runId, afterSeq) as unknown as EventRow[];
  }

  /** Tool events only (text deltas dominate long runs and are irrelevant here). */
  listToolEvents(runId: string): EventRow[] {
    return this.db
      .prepare(
        `SELECT * FROM events WHERE run_id = ? AND type IN ('tool_use', 'tool_result')
         ORDER BY seq ASC`,
      )
      .all(runId) as unknown as EventRow[];
  }

  /**
   * Events a client should replay: everything except legacy `thinking_delta`
   * rows. The filter must stay in SQL — a long run can hold >100k thinking
   * deltas, and loading them into Node just to discard them is what this exists
   * to avoid.
   */
  listReplayEvents(runId: string, afterSeq = 0): EventRow[] {
    return this.db
      .prepare(
        `SELECT id, run_id, seq, type, payload, created_at, session_id, room_seq FROM events
         WHERE run_id = ? AND seq > ? AND type != 'thinking_delta'
         ORDER BY seq ASC`,
      )
      .all(runId, afterSeq) as unknown as EventRow[];
  }

  /**
   * Batch replay events for multiple runs in a single SQLite query, excluding
   * legacy `thinking_delta` rows. Returns a map keyed by `run_id` in `seq ASC` order.
   */
  listReplayEventsByRunIds(runIds: readonly string[]): Map<string, EventRow[]> {
    const unique = [...new Set(runIds.filter((id) => id.length > 0))];
    const grouped = new Map<string, EventRow[]>();
    if (unique.length === 0) return grouped;
    for (const id of unique) grouped.set(id, []);
    const placeholders = unique.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT id, run_id, seq, type, payload, created_at, session_id, room_seq FROM events
         WHERE run_id IN (${placeholders}) AND type != 'thinking_delta'
         ORDER BY run_id ASC, seq ASC`,
      )
      .all(...unique) as unknown as EventRow[];
    for (const row of rows) {
      grouped.get(row.run_id)?.push(row);
    }
    return grouped;
  }

  /**
   * Persist a permission's final state on the events that announced it.
   *
   * Replay uses these rows to decide what still needs a human: a
   * `permission_request` keeps its `status`, and a `question` (which never
   * announces a permission_request) gets `answerStatus`, so re-opening a
   * session does not ask a question that is already settled. The update is
   * scoped by run id: `events` is the largest table, and this runs on the
   * blocking approval path.
   *
   * `answer` is what the user actually picked. Status alone answers "was it
   * answered", never "with what" — and a card that has forgotten the choice
   * forces the user to re-read the transcript to find out. Only questions have
   * an answer; a tool approval passes null.
   */
  updateEventPermissionStatus(
    runId: string,
    permissionId: string,
    status: string,
    answer?: { answers: QuestionAnswers | null; answerText: string | null } | null,
  ): void {
    // Both writes settle the same human-facing card; a crash between them would
    // leave it "answered" with no record of what was chosen.
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare(
          `UPDATE events SET payload = json_set(payload, '$.status', ?)
           WHERE run_id = ? AND type = 'permission_request'
             AND json_extract(payload, '$.permissionId') = ?`,
        )
        .run(status, runId, permissionId);
      // `json_set` with a SQL NULL writes a JSON null, which every client's
      // optional decode reads as "absent" — so leaving the answer out is safe.
      // `json(?)` is load-bearing: passing the JSON text without it stores a
      // *string*, and clients would decode `answers` as a string literal.
      this.db
        .prepare(
          `UPDATE events SET payload = json_set(
             payload,
             '$.answerStatus', ?,
             '$.answers', json(?),
             '$.answerText', ?
           )
           WHERE run_id = ? AND type = 'question'
             AND json_extract(payload, '$.permissionId') = ?`,
        )
        .run(
          status,
          answer?.answers ? JSON.stringify(answer.answers) : null,
          answer?.answerText ?? null,
          runId,
          permissionId,
        );
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
}
