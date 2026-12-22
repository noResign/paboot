import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { CreateSourceInput, MemoryScope, MemorySource, SourceStatus } from '../types.js';
import { SOURCE_COLUMNS } from './shared.js';
import { hashContent } from './mappers.js';
import { purgedWatermarkKey } from './gc.js';
import type { MemoryStore } from '../store/index.js';

/** Captured L0 sources, op log (audit + replay idempotency) and tombstones. */
export class MemorySourceRepo {
  constructor(private readonly root: MemoryStore) {}

  private get sql(): DatabaseSync {
    return this.root.sql;
  }

  /**
   * Idempotent insert. The unique key is
   * `scope + end + session + source_table + message_id|content_hash`.
   */
  insertSource(input: CreateSourceInput): { source: MemorySource; created: boolean } {
    const content = input.content;
    if (content.trim() === '') throw new Error('memory source content is empty');
    const contentHash = hashContent(content);
    const id = randomUUID();
    const result = this.sql
      .prepare(
        `INSERT OR IGNORE INTO mem_sources
           (id, scope, workspace_id, end_id, kind, source_table, session_id, run_id,
            message_id, occurred_at, content, content_hash, meta_json, sensitivity,
            status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.scope,
        input.workspaceId ?? null,
        input.endId ?? null,
        input.kind,
        input.sourceTable ?? null,
        input.sessionId ?? null,
        input.runId ?? null,
        input.messageId ?? null,
        input.occurredAt,
        content,
        contentHash,
        JSON.stringify(input.meta ?? {}),
        input.sensitivity ?? 'normal',
        input.status ?? 'pending',
        Date.now(),
      );
    const source = this.findSourceByKey(input, contentHash);
    if (!source) throw new Error('failed to read back memory source');
    if (Number(result.changes) > 0 && source.sensitivity !== 'secret') {
      this.root.search.indexSearch({
        scope: source.scope,
        endId: source.endId,
        kind: 'source',
        refId: source.id,
        authority: null,
        text: source.content,
      });
    }
    return { source, created: Number(result.changes) > 0 };
  }

  getSource(id: string): MemorySource | undefined {
    return this.sql
      .prepare(`SELECT ${SOURCE_COLUMNS} FROM mem_sources WHERE id = ?`)
      .get(id) as unknown as MemorySource | undefined;
  }

  findSourceForRun(scope: MemoryScope, runId: string): MemorySource | undefined {
    return this.sql
      .prepare(
        `SELECT ${SOURCE_COLUMNS} FROM mem_sources
         WHERE scope = ? AND run_id = ? ORDER BY rowid ASC LIMIT 1`,
      )
      .get(scope, runId) as unknown as MemorySource | undefined;
  }

  listSources(scope: MemoryScope): MemorySource[] {
    return this.sql
      .prepare(`SELECT ${SOURCE_COLUMNS} FROM mem_sources WHERE scope = ? ORDER BY rowid ASC`)
      .all(scope) as unknown as MemorySource[];
  }

  listPendingSources(limit = 20, scope?: MemoryScope | readonly MemoryScope[]): MemorySource[] {
    if (typeof scope === 'string') {
      return this.sql
        .prepare(
          `SELECT ${SOURCE_COLUMNS} FROM mem_sources
           WHERE scope = ? AND status = 'pending' ORDER BY rowid ASC LIMIT ?`,
        )
        .all(scope, limit) as unknown as MemorySource[];
    }
    if (scope !== undefined) {
      if (scope.length === 0) return [];
      const placeholders = scope.map(() => '?').join(', ');
      return this.sql
        .prepare(
          `SELECT ${SOURCE_COLUMNS} FROM mem_sources
           WHERE status = 'pending' AND scope IN (${placeholders}) ORDER BY rowid ASC LIMIT ?`,
        )
        .all(...scope, limit) as unknown as MemorySource[];
    }
    return this.sql
      .prepare(
        `SELECT ${SOURCE_COLUMNS} FROM mem_sources
         WHERE status = 'pending' ORDER BY rowid ASC LIMIT ?`,
      )
      .all(limit) as unknown as MemorySource[];
  }

  /**
   * Fetch up to `limit` pending sources restricted to specific ready sessions
   * before applying `LIMIT`, so older unready sessions in the same scope can
   * never starve ready sessions.
   */
  listPendingSourcesForSessions(
    sessions: readonly { scope: MemoryScope; endId: string | null; sessionId: string | null }[],
    limit = 20,
  ): MemorySource[] {
    if (sessions.length === 0 || limit <= 0) return [];
    const stmt = this.sql.prepare(
      `SELECT ${SOURCE_COLUMNS} FROM mem_sources
        WHERE scope = ?
          AND COALESCE(end_id, '') = ?
          AND COALESCE(session_id, '') = ?
          AND status = 'pending'
        ORDER BY rowid ASC
        LIMIT ?`,
    );
    const out: MemorySource[] = [];
    for (const session of sessions) {
      const remaining = limit - out.length;
      if (remaining <= 0) break;
      const rows = stmt.all(
        session.scope,
        session.endId ?? '',
        session.sessionId ?? '',
        remaining,
      ) as unknown as MemorySource[];
      out.push(...rows);
    }
    return out.sort((a, b) => a.rowId - b.rowId);
  }

  /** Pending counts per session, for threshold/debounce decisions. */
  pendingSessionStats(): {
    scope: MemoryScope;
    endId: string | null;
    sessionId: string | null;
    count: number;
    lastCreatedAt: number;
  }[] {
    const rows = this.sql
      .prepare(
        `SELECT scope, end_id AS endId, session_id AS sessionId,
                COUNT(*) AS count, MAX(created_at) AS lastCreatedAt
         FROM mem_sources
         WHERE status = 'pending'
         GROUP BY scope, COALESCE(end_id, ''), COALESCE(session_id, '')
         ORDER BY MIN(rowid) ASC`,
      )
      .all() as unknown as {
      scope: MemoryScope;
      endId: string | null;
      sessionId: string | null;
      count: number;
      lastCreatedAt: number;
    }[];
    return rows.map((row) => ({
      scope: row.scope,
      endId: row.endId,
      sessionId: row.sessionId,
      count: Number(row.count),
      lastCreatedAt: Number(row.lastCreatedAt),
    }));
  }

  /** The last `limit` captured sources before a pending turn, oldest first. */
  listSessionSourcesBefore(
    scope: MemoryScope,
    sessionId: string,
    rowId: number,
    limit: number,
  ): MemorySource[] {
    const rows = this.sql
      .prepare(
        `SELECT ${SOURCE_COLUMNS} FROM mem_sources
         WHERE scope = ? AND session_id = ? AND rowid < ?
         ORDER BY rowid DESC LIMIT ?`,
      )
      .all(scope, sessionId, rowId, limit) as unknown as MemorySource[];
    return rows.reverse();
  }

  setSourceStatus(id: string, status: SourceStatus): void {
    this.sql.prepare(`UPDATE mem_sources SET status = ? WHERE id = ?`).run(status, id);
    if (status === 'excluded') {
      this.sql.prepare(`DELETE FROM mem_search WHERE kind = 'source' AND ref_id = ?`).run(id);
    }
  }

  /** Highest `messages.id` physically purged for `(scope, sessionId)` by storage GC. */
  purgedMessageWatermark(scope: MemoryScope, sessionId: string): number {
    const raw = this.root.getState(purgedWatermarkKey(scope, sessionId));
    const parsed = Number(raw ?? 0);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }

  /** Message ids already captured from the main `messages` table. */
  capturedMessageIds(scope: MemoryScope, sessionId: string): Set<number> {
    const rows = this.sql
      .prepare(
        `SELECT message_id AS messageId FROM mem_sources
         WHERE scope = ? AND session_id = ? AND source_table = 'messages'
           AND message_id IS NOT NULL`,
      )
      .all(scope, sessionId) as unknown as { messageId: number }[];
    return new Set(rows.map((row) => Number(row.messageId)));
  }

  countSources(status: SourceStatus, scope?: MemoryScope): number {
    const row = scope
      ? (this.sql
          .prepare(`SELECT COUNT(*) AS count FROM mem_sources WHERE scope = ? AND status = ?`)
          .get(scope, status) as { count: number })
      : (this.sql
          .prepare(`SELECT COUNT(*) AS count FROM mem_sources WHERE status = ?`)
          .get(status) as { count: number });
    return Number(row.count);
  }

  recordOp(input: {
    batchKey: string;
    opIndex: number;
    op: string;
    targetType: string;
    targetId: string;
    payload: Record<string, unknown>;
  }): void {
    const id = createHash('sha256').update(`${input.batchKey}|${input.opIndex}`, 'utf8').digest('hex');
    this.sql
      .prepare(
        `INSERT OR IGNORE INTO mem_ops
           (id, batch_key, op, target_type, target_id, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.batchKey,
        input.op,
        input.targetType,
        input.targetId,
        JSON.stringify(input.payload),
        Date.now(),
      );
  }

  addTombstone(input: {
    scope: MemoryScope;
    endId?: string | null;
    contentHash?: string | null;
    topicKey?: string | null;
    reason?: string | null;
  }): void {
    if (!input.contentHash && !input.topicKey) return;
    this.sql
      .prepare(
        `INSERT INTO mem_tombstones (id, scope, end_id, content_hash, topic_key, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        input.scope,
        input.endId ?? null,
        input.contentHash ?? null,
        input.topicKey ?? null,
        input.reason ?? null,
        Date.now(),
      );
  }

  removeTopicTombstone(scope: MemoryScope, topicKey: string): void {
    this.sql
      .prepare(`DELETE FROM mem_tombstones WHERE scope = ? AND topic_key = ?`)
      .run(scope, topicKey);
  }

  hasTombstone(scope: MemoryScope, endId: string | null, contentHash: string): boolean {
    const row = this.sql
      .prepare(
        `SELECT 1 AS hit FROM mem_tombstones
         WHERE scope = ? AND (end_id IS NULL OR COALESCE(end_id, '') = ?)
           AND content_hash = ? LIMIT 1`,
      )
      .get(scope, endId ?? '', contentHash);
    return row !== undefined;
  }

  hasTopicTombstone(scope: MemoryScope, topicKey: string): boolean {
    const row = this.sql
      .prepare(
        `SELECT 1 AS hit FROM mem_tombstones
         WHERE scope = ? AND topic_key = ? LIMIT 1`,
      )
      .get(scope, topicKey);
    return row !== undefined;
  }

  private findSourceByKey(input: CreateSourceInput, contentHash: string): MemorySource | undefined {
    return this.sql
      .prepare(
        `SELECT ${SOURCE_COLUMNS} FROM mem_sources
         WHERE scope = ? AND COALESCE(end_id, '') = ? AND COALESCE(session_id, '') = ?
           AND COALESCE(source_table, '') = ?
           AND COALESCE(CAST(message_id AS TEXT), content_hash) = ?`,
      )
      .get(
        input.scope,
        input.endId ?? '',
        input.sessionId ?? '',
        input.sourceTable ?? '',
        input.messageId !== null && input.messageId !== undefined ? String(input.messageId) : contentHash,
      ) as unknown as MemorySource | undefined;
  }
}
