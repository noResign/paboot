import type { DatabaseSync } from 'node:sqlite';
import type { SessionOverviewItemRow } from '../rows/index.js';
import { DbRepo } from './base.js';

export interface InsertSessionOverviewItemInput {
  id: string;
  sessionId: string;
  content: string;
  source: 'user' | 'ai';
  authorAgentId?: string | null;
  createdAt: number;
  updatedAt: number;
}

export class SessionOverviewRepo extends DbRepo {
  constructor(db: DatabaseSync) {
    super(db);
  }
  listItems(sessionId: string): SessionOverviewItemRow[] {
    return this.db
      .prepare(
        `SELECT * FROM session_overview_items
         WHERE session_id = ?
         ORDER BY updated_at DESC, created_at DESC, id DESC`,
      )
      .all(sessionId) as unknown as SessionOverviewItemRow[];
  }

  listItemsBySessionIds(sessionIds: readonly string[]): Map<string, SessionOverviewItemRow[]> {
    const out = new Map<string, SessionOverviewItemRow[]>();
    if (sessionIds.length === 0) return out;
    const uniqueIds = [...new Set(sessionIds)];
    const placeholders = uniqueIds.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT * FROM session_overview_items
         WHERE session_id IN (${placeholders})
         ORDER BY updated_at DESC, created_at DESC, id DESC`,
      )
      .all(...uniqueIds) as unknown as SessionOverviewItemRow[];
    for (const row of rows) {
      let bucket = out.get(row.session_id);
      if (!bucket) {
        bucket = [];
        out.set(row.session_id, bucket);
      }
      bucket.push(row);
    }
    return out;
  }

  getItem(sessionId: string, id: string): SessionOverviewItemRow | undefined {
    return this.db
      .prepare(`SELECT * FROM session_overview_items WHERE session_id = ? AND id = ?`)
      .get(sessionId, id) as unknown as SessionOverviewItemRow | undefined;
  }

  insertItem(input: InsertSessionOverviewItemInput): SessionOverviewItemRow {
    this.db
      .prepare(
        `INSERT INTO session_overview_items
           (id, session_id, content, source, author_agent_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.sessionId,
        input.content,
        input.source,
        input.authorAgentId ?? null,
        input.createdAt,
        input.updatedAt,
      );
    return {
      id: input.id,
      session_id: input.sessionId,
      content: input.content,
      source: input.source,
      author_agent_id: input.authorAgentId ?? null,
      created_at: input.createdAt,
      updated_at: input.updatedAt,
    };
  }

  updateItem(
    sessionId: string,
    id: string,
    fields: { content: string; source?: 'user' | 'ai'; updatedAt: number },
  ): boolean {
    const res =
      fields.source !== undefined
        ? this.db
            .prepare(
              `UPDATE session_overview_items
               SET content = ?, source = ?, updated_at = ?
               WHERE session_id = ? AND id = ?`,
            )
            .run(fields.content, fields.source, fields.updatedAt, sessionId, id)
        : this.db
            .prepare(
              `UPDATE session_overview_items
               SET content = ?, updated_at = ?
               WHERE session_id = ? AND id = ?`,
            )
            .run(fields.content, fields.updatedAt, sessionId, id);
    return Number(res.changes ?? 0) > 0;
  }

  deleteItem(sessionId: string, id: string): boolean {
    const res = this.db
      .prepare(`DELETE FROM session_overview_items WHERE session_id = ? AND id = ?`)
      .run(sessionId, id);
    return Number(res.changes ?? 0) > 0;
  }

  deleteForSession(sessionId: string): void {
    this.db.prepare(`DELETE FROM session_overview_items WHERE session_id = ?`).run(sessionId);
  }
}
