import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AppendNativeCompactionInput, AppendNativeMessageInput, CreateNativeThreadInput, NativeCompaction, NativeMessage, NativeThread, NativeMessageSource, TranscriptContentBlock } from '../../types/transcript.js';
import type { Db } from '../db.js';
import type { MessageRow } from '../rows/index.js';
import { DbRepo } from './base.js';
import {
  queryRunsForSessionPage,
  querySessionMessagesWindow,
  type SessionMessagesWindow,
  type SessionPageRunsResult,
} from './message-queries.js';

const NATIVE_MESSAGE_COLUMNS = `
  id, thread_id AS threadId, seq, role, blocks, source, source_kind AS sourceKind,
  source_key AS sourceKey, run_id AS runId, step, provider, model, usage,
  format_version AS formatVersion, created_at AS createdAt`;

interface NativeMessageDbRow {
  id: number;
  threadId: string;
  seq: number;
  role: string;
  blocks: string;
  source: string;
  sourceKind: string;
  sourceKey: string | null;
  runId: string | null;
  step: number | null;
  provider: string | null;
  model: string | null;
  usage: string | null;
  formatVersion: number;
  createdAt: number;
}

function parseNativeMessageRow(row: NativeMessageDbRow): NativeMessage {
  return {
    id: row.id,
    threadId: row.threadId,
    seq: row.seq,
    role: row.role as NativeMessage['role'],
    blocks: JSON.parse(row.blocks) as TranscriptContentBlock[],
    source: JSON.parse(row.source) as NativeMessageSource,
    runId: row.runId,
    step: row.step,
    provider: row.provider,
    model: row.model,
    usage: row.usage === null ? null : (JSON.parse(row.usage) as unknown),
    formatVersion: row.formatVersion,
    createdAt: row.createdAt,
  };
}

export class MessageRepo extends DbRepo {
  constructor(
    readonly root: Db,
    db: DatabaseSync,
  ) {
    super(db);
  }

  // ---- builtin transcript ----

  createNativeThread(input: CreateNativeThreadInput): NativeThread {
    const id = input.id ?? randomUUID();
    const createdAt = Date.now();
    this.db
      .prepare(
        `INSERT INTO native_threads (id, session_id, agent_id, parent_thread_id, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(id, input.sessionId, input.agentId, input.parentThreadId ?? null, createdAt);
    return this.getNativeThread(id) as NativeThread;
  }

  getNativeThread(id: string): NativeThread | undefined {
    return this.db
      .prepare(
        `SELECT id, session_id AS sessionId, agent_id AS agentId,
                parent_thread_id AS parentThreadId, created_at AS createdAt
         FROM native_threads WHERE id = ?`,
      )
      .get(id) as unknown as NativeThread | undefined;
  }

  getNativeThreadForSession(sessionId: string, agentId = 'builtin'): NativeThread | undefined {
    return this.db
      .prepare(
        `SELECT id, session_id AS sessionId, agent_id AS agentId,
                parent_thread_id AS parentThreadId, created_at AS createdAt
         FROM native_threads WHERE session_id = ? AND agent_id = ?
         ORDER BY created_at ASC LIMIT 1`,
      )
      .get(sessionId, agentId) as unknown as NativeThread | undefined;
  }

  listNativeThreads(sessionId: string): NativeThread[] {
    return this.db
      .prepare(
        `SELECT id, session_id AS sessionId, agent_id AS agentId,
                parent_thread_id AS parentThreadId, created_at AS createdAt
         FROM native_threads WHERE session_id = ? ORDER BY created_at ASC`,
      )
      .all(sessionId) as unknown as NativeThread[];
  }

  deleteNativeThread(threadId: string): void {
    this.db.prepare(`DELETE FROM native_compactions WHERE thread_id = ?`).run(threadId);
    this.db.prepare(`DELETE FROM native_messages WHERE thread_id = ?`).run(threadId);
    this.db.prepare(`DELETE FROM native_threads WHERE id = ?`).run(threadId);
  }

  appendNativeMessage(input: AppendNativeMessageInput): NativeMessage {
    if (!this.getNativeThread(input.threadId)) {
      throw new Error(`native thread not found: ${input.threadId}`);
    }
    const sourceJson = JSON.stringify(input.source);
    const sourceKind = input.source.kind;
    const sourceKey = input.source.kind === 'runtime-context' ? input.source.sourceKey : null;
    const usageJson = input.usage === undefined ? null : JSON.stringify(input.usage);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const seq = (
        this.db
          .prepare(`SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM native_messages WHERE thread_id = ?`)
          .get(input.threadId) as unknown as { seq: number }
      ).seq;
      this.db
        .prepare(
          `INSERT INTO native_messages
             (thread_id, seq, role, blocks, source, source_kind, source_key, run_id, step,
              provider, model, usage, format_version, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.threadId,
          seq,
          input.role,
          JSON.stringify(input.blocks),
          sourceJson,
          sourceKind,
          sourceKey,
          input.runId ?? null,
          input.step ?? null,
          input.provider ?? null,
          input.model ?? null,
          usageJson,
          input.formatVersion ?? 1,
          Date.now(),
        );
      this.db.exec('COMMIT');
      return this.getNativeMessage(input.threadId, seq) as NativeMessage;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  listNativeMessages(threadId: string, afterSeq = 0): NativeMessage[] {
    const rows = this.db
      .prepare(
        `SELECT ${NATIVE_MESSAGE_COLUMNS} FROM native_messages
         WHERE thread_id = ? AND seq > ? ORDER BY seq ASC`,
      )
      .all(threadId, afterSeq) as unknown as NativeMessageDbRow[];
    return rows.map(parseNativeMessageRow);
  }

  latestNativeContextMessage(threadId: string): NativeMessage | null {
    const row = this.db
      .prepare(
        `SELECT ${NATIVE_MESSAGE_COLUMNS} FROM native_messages
         WHERE thread_id = ? AND source_kind = 'runtime-context'
         ORDER BY seq DESC LIMIT 1`,
      )
      .get(threadId) as unknown as NativeMessageDbRow | undefined;
    return row ? parseNativeMessageRow(row) : null;
  }

  appendNativeCompaction(input: AppendNativeCompactionInput): NativeCompaction {
    if (!this.getNativeThread(input.threadId)) {
      throw new Error(`native thread not found: ${input.threadId}`);
    }
    const id = input.id ?? randomUUID();
    this.db
      .prepare(
        `INSERT INTO native_compactions
           (id, thread_id, prev_id, summary, through_seq, tokens_before, tokens_after, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.threadId,
        input.prevId ?? null,
        input.summary,
        input.throughSeq,
        input.tokensBefore ?? null,
        input.tokensAfter ?? null,
        Date.now(),
      );
    return this.getNativeCompaction(id) as NativeCompaction;
  }

  listNativeCompactions(threadId: string): NativeCompaction[] {
    return this.db
      .prepare(
        `SELECT id, thread_id AS threadId, prev_id AS prevId, summary,
                through_seq AS throughSeq, tokens_before AS tokensBefore,
                tokens_after AS tokensAfter, created_at AS createdAt
         FROM native_compactions WHERE thread_id = ? ORDER BY through_seq ASC`,
      )
      .all(threadId) as unknown as NativeCompaction[];
  }

  getNativeMessage(threadId: string, seq: number): NativeMessage | undefined {
    const row = this.db
      .prepare(
        `SELECT ${NATIVE_MESSAGE_COLUMNS} FROM native_messages
         WHERE thread_id = ? AND seq = ?`,
      )
      .get(threadId, seq) as unknown as NativeMessageDbRow | undefined;
    return row ? parseNativeMessageRow(row) : undefined;
  }

  getNativeCompaction(id: string): NativeCompaction | undefined {
    return this.db
      .prepare(
        `SELECT id, thread_id AS threadId, prev_id AS prevId, summary,
                through_seq AS throughSeq, tokens_before AS tokensBefore,
                tokens_after AS tokensAfter, created_at AS createdAt
         FROM native_compactions WHERE id = ?`,
      )
      .get(id) as unknown as NativeCompaction | undefined;
  }

  // ---- timeline (committed_seq) ----
  //
  // `messages.id` is insertion order; `committed_seq` is the order users see.
  // They differ because a long run may start early and finish late: ordering by
  // `id` would leave its card stranded far above the conversation, so a card
  // takes its place on the timeline only when it commits.

  /** Highest timeline position in this session, respecting any preserved floor. */
  maxCommittedSeq(sessionId: string): number {
    const row = this.db
      .prepare(`SELECT MAX(committed_seq) AS seq FROM messages WHERE session_id = ?`)
      .get(sessionId) as unknown as { seq: number | null } | undefined;
    const floorRow = this.db
      .prepare(`SELECT committed_seq_floor AS floor FROM sessions WHERE id = ?`)
      .get(sessionId) as unknown as { floor: number | null } | undefined;
    return Math.max(Number(row?.seq ?? 0), Number(floorRow?.floor ?? 0));
  }

  /** Timeline position of the newest committed user message, or 0 when none. */
  latestUserCommittedSeq(sessionId: string): number {
    const row = this.db
      .prepare(
        `SELECT MAX(committed_seq) AS seq FROM messages
         WHERE session_id = ? AND role = 'user' AND committed_seq IS NOT NULL`,
      )
      .get(sessionId) as unknown as { seq: number | null } | undefined;
    return row?.seq ?? 0;
  }

  /**
   * Append a message that is already final and give it a timeline position.
   *
   * Used for completed agent turns. Streaming content never lands here: it lives
   * in the task/run until it is committed, which is what keeps the timeline from
   * reshuffling under the user.
   */
  addCommittedMessage(input: {
    sessionId: string;
    role: 'user' | 'assistant' | 'system';
    content: string;
    agentId: string | null;
    turnId: string | null;
    taskId: string | null;
  }): number {
    const seq = this.maxCommittedSeq(input.sessionId) + 1;
    const info = this.db
      .prepare(
        `INSERT INTO messages (session_id, role, content, agent_id, turn_id, task_id, committed_seq, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.sessionId,
        input.role,
        input.content,
        input.agentId,
        input.turnId,
        input.taskId,
        seq,
        Date.now(),
      );
    return Number(info.lastInsertRowid);
  }

  /**
   * Committed messages a room projection may show one agent.
   *
   * Ordered by timeline position, bounded by the task's snapshot, and without
   * the agent's own messages (its own history lives in its provider thread).
   */
  messagesForProjection(
    sessionId: string,
    afterSeq: number,
    snapshotSeq: number,
    excludeAgentId: string,
  ): {
    id: number;
    role: string;
    content: string;
    agent_id: string | null;
    committed_seq: number;
    source: string | null;
  }[] {
    return this.db
      .prepare(
        `SELECT id, role, content, agent_id, committed_seq, source FROM messages
         WHERE session_id = ? AND committed_seq IS NOT NULL
           AND role <> 'system'
           AND committed_seq > ? AND committed_seq <= ?
           AND (agent_id IS NULL OR agent_id <> ?)
         ORDER BY committed_seq ASC`,
      )
      .all(sessionId, afterSeq, snapshotSeq, excludeAgentId) as unknown as {
      id: number;
      role: string;
      content: string;
      agent_id: string | null;
      committed_seq: number;
      source: string | null;
    }[];
  }

  /** Messages in timeline order; `afterSeq` resumes a client that reconnected. */
  listCommittedMessages(
    sessionId: string,
    afterSeq = 0,
    limit = 200,
  ): { id: number; role: string; content: string; agent_id: string | null; committed_seq: number; created_at: number }[] {
    return this.db
      .prepare(
        `SELECT id, role, content, agent_id, committed_seq, created_at FROM messages
         WHERE session_id = ? AND committed_seq IS NOT NULL AND committed_seq > ?
         ORDER BY committed_seq ASC LIMIT ?`,
      )
      .all(sessionId, afterSeq, limit) as unknown as {
      id: number;
      role: string;
      content: string;
      agent_id: string | null;
      committed_seq: number;
      created_at: number;
    }[];
  }

  // ---- messages ----

  /**
   * Append one final message to a session.
   *
   * `attribution` is what makes the room's timeline legible: who said it, which
   * turn/task it answers, and — with `commit` — where it sits on the timeline.
   * Without an attribution (scheduled runs, legacy callers) the row is exactly
   * what it always was.
   */
  addMessage(
    sessionId: string,
    role: 'user' | 'assistant',
    content: string,
    attribution?: {
      agentId?: string | null;
      turnId?: string | null;
      taskId?: string | null;
      /** `'peer'` marks text returned by another daemon; memory capture skips it. */
      source?: 'peer' | null;
      /** Assign the next timeline position (a task answer is final on arrival). */
      commit?: boolean;
    },
  ): number | null {
    // Guard against a run that finishes after its session was deleted.
    if (!this.root.sessions.getSession(sessionId)) return null;
    const committedSeq = attribution?.commit ? this.maxCommittedSeq(sessionId) + 1 : null;
    const info = this.db
      .prepare(
        `INSERT INTO messages
           (session_id, role, content, agent_id, turn_id, task_id, committed_seq, source, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        sessionId,
        role,
        content,
        attribution?.agentId ?? null,
        attribution?.turnId ?? null,
        attribution?.taskId ?? null,
        committedSeq,
        attribution?.source ?? null,
        Date.now(),
      );
    return Number(info.lastInsertRowid);
  }

  listMessages(sessionId: string): MessageRow[] {
    return this.db
      .prepare(`SELECT * FROM messages WHERE session_id = ? ORDER BY id ASC`)
      .all(sessionId) as unknown as MessageRow[];
  }

  listSessionMessagesWindow(
    sessionId: string,
    options: { limit: number; beforeSeq?: number },
  ): SessionMessagesWindow {
    return querySessionMessagesWindow(this.db, sessionId, options);
  }

  listRunsForSessionPage(
    sessionId: string,
    page: SessionMessagesWindow,
    options: { includeActive: boolean },
  ): SessionPageRunsResult {
    return queryRunsForSessionPage(this.db, sessionId, page, options);
  }

  /** Count non-system messages per session in one query. */
  countMessagesBySessionIds(sessionIds: readonly string[]): Map<string, number> {
    const unique = [...new Set(sessionIds.filter((id) => id.length > 0))];
    const counts = new Map<string, number>();
    if (unique.length === 0) return counts;
    const placeholders = unique.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT session_id, COUNT(*) AS cnt FROM messages
         WHERE session_id IN (${placeholders}) AND role <> 'system'
         GROUP BY session_id`,
      )
      .all(...unique) as unknown as Array<{ session_id: string; cnt: number }>;
    for (const row of rows) {
      counts.set(row.session_id, Number(row.cnt));
    }
    return counts;
  }

  /**
   * Summarize each session's active (post-last-`context_reset`) conversation in
   * one query so the space manager can see both whether a Bot's 1:1 context is
   * currently non-empty and what topic it was last working on.
   */
  activeSessionContextSummaries(
    sessionIds: readonly string[],
  ): Map<
    string,
    { activeMessageCount: number; latestUserMessage: string | null; lastResetAt: number | null }
  > {
    const unique = [...new Set(sessionIds.filter((id) => id.length > 0))];
    const result = new Map<
      string,
      { activeMessageCount: number; latestUserMessage: string | null; lastResetAt: number | null }
    >();
    if (unique.length === 0) return result;
    const placeholders = unique.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `WITH resets AS (
           SELECT session_id, MAX(id) AS reset_id, MAX(created_at) AS reset_at
           FROM messages
           WHERE session_id IN (${placeholders}) AND role = 'system' AND content = 'context_reset'
           GROUP BY session_id
         ),
         active_msgs AS (
           SELECT m.session_id, m.id, m.role, m.content
           FROM messages m
           LEFT JOIN resets r ON r.session_id = m.session_id
           WHERE m.session_id IN (${placeholders})
             AND m.role <> 'system'
             AND m.id > COALESCE(r.reset_id, 0)
         ),
         counts AS (
           SELECT session_id, COUNT(*) AS active_count
           FROM active_msgs
           GROUP BY session_id
         ),
         latest_user AS (
           SELECT session_id, content,
                  ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY id DESC) AS rn
           FROM active_msgs
           WHERE role = 'user'
         ),
         seen AS (
           SELECT session_id FROM counts
           UNION
           SELECT session_id FROM resets
         )
         SELECT s.session_id AS session_id,
                COALESCE(c.active_count, 0) AS active_count,
                lu.content AS latest_user_content,
                r.reset_at AS last_reset_at
         FROM seen s
         LEFT JOIN counts c ON c.session_id = s.session_id
         LEFT JOIN latest_user lu ON lu.session_id = s.session_id AND lu.rn = 1
         LEFT JOIN resets r ON r.session_id = s.session_id`,
      )
      .all(...unique, ...unique) as unknown as Array<{
      session_id: string;
      active_count: number;
      latest_user_content: string | null;
      last_reset_at: number | null;
    }>;
    for (const row of rows) {
      result.set(row.session_id, {
        activeMessageCount: Number(row.active_count),
        latestUserMessage: row.latest_user_content ?? null,
        lastResetAt: row.last_reset_at ?? null,
      });
    }
    return result;
  }

  /** Paginated non-system messages for one session, oldest-first or newest-first. */
  listSessionMessagesPage(
    sessionId: string,
    options: { afterId?: number; beforeId?: number; limit?: number; order?: 'asc' | 'desc' } = {},
  ): { total: number; messages: MessageRow[] } {
    const totalRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM messages WHERE session_id = ? AND role <> 'system'`)
      .get(sessionId) as unknown as { cnt: number } | undefined;
    const total = Number(totalRow?.cnt ?? 0);
    const limit = Math.max(1, Math.min(100, options.limit ?? 30));
    const order = options.order === 'desc' ? 'DESC' : 'ASC';
    const clauses = [`session_id = ?`, `role <> 'system'`];
    const params: (string | number)[] = [sessionId];
    if (options.afterId !== undefined) {
      clauses.push(`id > ?`);
      params.push(options.afterId);
    }
    if (options.beforeId !== undefined) {
      clauses.push(`id < ?`);
      params.push(options.beforeId);
    }
    params.push(limit);
    const messages = this.db
      .prepare(
        `SELECT * FROM messages WHERE ${clauses.join(' AND ')}
         ORDER BY id ${order} LIMIT ?`,
      )
      .all(...params) as unknown as MessageRow[];
    return { total, messages };
  }

  /**
   * Search visible chat messages inside one workspace by case-insensitive
   * substring (`LIKE` with escaped wildcards), ordered strictly by `m.id DESC`
   * using the `messages` INTEGER PRIMARY KEY B-Tree (no `USE TEMP B-TREE`).
   *
   * Scans at most `maxScanRows` workspace messages per call and returns a
   * lossless `nextBeforeId` cursor + `hasMore` flag so callers can page back
   * through arbitrarily large history without blocking the event loop.
   */
  searchWorkspaceMessages(
    workspaceId: string,
    query: string,
    options: {
      excludeSessionId?: string;
      beforeId?: number;
      limit?: number;
      maxScanRows?: number;
    } = {},
  ): {
    matches: Array<{
      sessionId: string;
      sessionTitle: string | null;
      messageId: number;
      role: string;
      agentId: string | null;
      content: string;
      createdAt: number;
    }>;
    hasMore: boolean;
    nextBeforeId: number | null;
    scannedWindow: number;
  } {
    const escaped = query.replace(/[\\%_]/g, (ch) => `\\${ch}`);
    const pattern = `%${escaped}%`;
    const limit = Math.max(1, Math.min(50, options.limit ?? 20));
    const maxScanRows = Math.max(50, Math.min(20_000, options.maxScanRows ?? 5_000));
    const baseClauses = [
      `s.workspace_id = ?`,
      `s.kind = 'chat'`,
      `(s.purpose IS NULL OR s.purpose <> 'peer')`,
      `m.role <> 'system'`,
    ];
    const baseParams: (string | number)[] = [workspaceId];
    if (options.excludeSessionId) {
      baseClauses.push(`s.id <> ?`);
      baseParams.push(options.excludeSessionId);
    }
    if (options.beforeId !== undefined) {
      baseClauses.push(`m.id < ?`);
      baseParams.push(options.beforeId);
    }
    const baseWhere = baseClauses.join(' AND ');

    // Step 1: Locate the exact lower message-id bound of the scan window
    // without touching `m.content` or building a temp B-Tree.
    const boundaryRows = this.db
      .prepare(
        `SELECT m.id AS id
         FROM messages m
         CROSS JOIN sessions s ON s.id = m.session_id
         WHERE ${baseWhere}
         ORDER BY m.id DESC
         LIMIT 2 OFFSET ?`,
      )
      .all(...baseParams, maxScanRows - 1) as unknown as Array<{ id: number }>;

    const floorId = boundaryRows.length > 0 ? Number(boundaryRows[0]!.id) : null;
    const windowExhausted = boundaryRows.length < 2;

    // Step 2: Scan within `[floorId, beforeId)` in PK reverse order and stop
    // as soon as `limit + 1` matches are found.
    const matchClauses = [...baseClauses];
    const matchParams: (string | number)[] = [...baseParams];
    if (floorId !== null) {
      matchClauses.push(`m.id >= ?`);
      matchParams.push(floorId);
    }
    matchClauses.push(`LOWER(m.content) LIKE LOWER(?) ESCAPE '\\'`);
    matchParams.push(pattern);

    const rows = this.db
      .prepare(
        `SELECT s.id AS sessionId, s.title AS sessionTitle, m.id AS messageId,
                m.role AS role, m.agent_id AS agentId, m.content AS content,
                m.created_at AS createdAt
         FROM messages m
         CROSS JOIN sessions s ON s.id = m.session_id
         WHERE ${matchClauses.join(' AND ')}
         ORDER BY m.id DESC
         LIMIT ?`,
      )
      .all(...matchParams, limit + 1) as unknown as Array<{
      sessionId: string;
      sessionTitle: string | null;
      messageId: number;
      role: string;
      agentId: string | null;
      content: string;
      createdAt: number;
    }>;

    const hitMatchLimit = rows.length > limit;
    const matches = hitMatchLimit ? rows.slice(0, limit) : rows;
    if (hitMatchLimit) {
      const oldestReturned = matches[matches.length - 1]!.messageId;
      return {
        matches,
        hasMore: true,
        nextBeforeId: oldestReturned,
        scannedWindow: maxScanRows,
      };
    }
    if (!windowExhausted && floorId !== null) {
      return {
        matches,
        hasMore: true,
        nextBeforeId: floorId,
        scannedWindow: maxScanRows,
      };
    }
    return {
      matches,
      hasMore: false,
      nextBeforeId: null,
      scannedWindow: maxScanRows,
    };
  }

  /** The newest committed answer by one agent — the assistant detail's "last spoke". */
  lastCommittedMessageForAgent(
    sessionId: string,
    agentId: string,
  ): { id: number; committed_seq: number; created_at: number } | undefined {
    return this.db
      .prepare(
        `SELECT id, committed_seq, created_at FROM messages
         WHERE session_id = ? AND agent_id = ? AND role = 'assistant'
           AND committed_seq IS NOT NULL
         ORDER BY committed_seq DESC LIMIT 1`,
      )
      .get(sessionId, agentId) as
      | { id: number; committed_seq: number; created_at: number }
      | undefined;
  }

  /**
   * How much of a builtin agent's conversation paboot can actually see.
   *
   * External runtimes keep this in their own store, so callers only use this
   * for builtin threads and report null otherwise.
   */
  nativeTranscriptStats(threadId: string): {
    messageCount: number;
    compactionCount: number;
    lastCompactedAt: number | null;
  } {
    const messages = this.db
      .prepare(`SELECT COUNT(*) AS c FROM native_messages WHERE thread_id = ?`)
      .get(threadId) as { c: number };
    const compactions = this.db
      .prepare(
        `SELECT COUNT(*) AS c, MAX(created_at) AS last FROM native_compactions WHERE thread_id = ?`,
      )
      .get(threadId) as { c: number; last: number | null };
    return {
      messageCount: Number(messages.c),
      compactionCount: Number(compactions.c),
      lastCompactedAt: compactions.last ?? null,
    };
  }
}
