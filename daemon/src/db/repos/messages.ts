import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AppendNativeCompactionInput, AppendNativeMessageInput, CreateNativeThreadInput, NativeCompaction, NativeMessage, NativeThread, NativeMessageSource, TranscriptContentBlock } from '../../types/transcript.js';
import type { Db } from '../db.js';
import type { MessageRow } from '../rows/index.js';
import { DbRepo } from './base.js';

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
