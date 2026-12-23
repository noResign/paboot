import type { DatabaseSync } from 'node:sqlite';
import type { SessionRow } from '../rows/index.js';

/** Bounded slice of child sessions delegated from a parent session, newest first. */
export function queryChildSessionsPage(
  db: DatabaseSync,
  parentSessionId: string,
  limit: number,
  offset = 0,
): { sessions: SessionRow[]; total: number; hasMore: boolean } {
  const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  const safeOffset = Math.max(0, Math.floor(offset));
  const countRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM sessions
       WHERE parent_session_id = ? AND kind = 'chat'`,
    )
    .get(parentSessionId) as unknown as { cnt: number } | undefined;
  const total = Number(countRow?.cnt ?? 0);
  const sessions = db
    .prepare(
      `SELECT * FROM sessions
       WHERE parent_session_id = ? AND kind = 'chat'
       ORDER BY last_active_at DESC, created_at DESC, id DESC
       LIMIT ? OFFSET ?`,
    )
    .all(parentSessionId, safeLimit, safeOffset) as unknown as SessionRow[];
  return { sessions, total, hasMore: total > safeOffset + sessions.length };
}

export type WorkspaceSessionTitleCursor = { lastActiveAt: number; sessionId: string };

/** Bounded SQL title search inside one workspace (excludes hidden command & peer sessions). */
export function queryWorkspaceSessionTitles(
  db: DatabaseSync,
  workspaceId: string,
  query: string,
  options: {
    excludeSessionId?: string;
    limit: number;
    beforeLastActiveAt?: number;
    beforeId?: string;
  },
): { sessions: SessionRow[]; hasMore: boolean; nextTitleCursor: WorkspaceSessionTitleCursor | null } {
  const safeLimit = Math.max(1, Math.min(30, Math.floor(options.limit)));
  const escaped = query.toLowerCase().replace(/[\\%_]/g, (ch) => `\\${ch}`);
  const likePattern = `%${escaped}%`;
  const conditions = [
    `workspace_id = ?`,
    `kind = 'chat'`,
    `(purpose IS NULL OR purpose <> 'peer')`,
    `title IS NOT NULL`,
    `LOWER(title) LIKE ? ESCAPE '\\'`,
  ];
  const params: (string | number)[] = [workspaceId, likePattern];
  if (options.excludeSessionId) {
    conditions.push(`id <> ?`);
    params.push(options.excludeSessionId);
  }
  if (options.beforeLastActiveAt !== undefined && options.beforeId !== undefined) {
    conditions.push(`(last_active_at < ? OR (last_active_at = ? AND id < ?))`);
    params.push(options.beforeLastActiveAt, options.beforeLastActiveAt, options.beforeId);
  }
  const rows = db
    .prepare(
      `SELECT * FROM sessions
       WHERE ${conditions.join(' AND ')}
       ORDER BY last_active_at DESC, id DESC
       LIMIT ?`,
    )
    .all(...params, safeLimit + 1) as unknown as SessionRow[];
  const hasMore = rows.length > safeLimit;
  const sessions = hasMore ? rows.slice(0, safeLimit) : rows;
  const last = sessions[sessions.length - 1];
  const nextTitleCursor =
    hasMore && last ? { lastActiveAt: last.last_active_at, sessionId: last.id } : null;
  return { sessions, hasMore, nextTitleCursor };
}

/**
 * Paginated visible chat sessions inside one workspace, pushing Bot filter
 * (`direct_agent_id` or `session_agents` membership) into SQL so callers
 * never scan all sessions or trigger N+1 member lookups.
 */
export function queryWorkspaceSessionsPage(
  db: DatabaseSync,
  workspaceId: string,
  options: {
    excludeSessionId?: string;
    agentId?: string;
    limit?: number;
    offset?: number;
  } = {},
): { total: number; sessions: SessionRow[] } {
  const limit = Math.max(1, Math.min(50, options.limit ?? 20));
  const offset = Math.max(0, options.offset ?? 0);
  const clauses = [
    `s.workspace_id = ?`,
    `s.kind = 'chat'`,
    `(s.purpose IS NULL OR s.purpose <> 'peer')`,
  ];
  const params: (string | number)[] = [workspaceId];
  if (options.excludeSessionId) {
    clauses.push(`s.id <> ?`);
    params.push(options.excludeSessionId);
  }
  if (options.agentId) {
    clauses.push(
      `(s.direct_agent_id = ? OR EXISTS (SELECT 1 FROM session_agents sa WHERE sa.session_id = s.id AND sa.agent_id = ?))`,
    );
    params.push(options.agentId, options.agentId);
  }
  const whereSql = clauses.join(' AND ');
  const countRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM sessions s WHERE ${whereSql}`)
    .get(...params) as unknown as { cnt: number } | undefined;
  const total = Number(countRow?.cnt ?? 0);
  const sessions = db
    .prepare(
      `SELECT s.* FROM sessions s
       WHERE ${whereSql}
       ORDER BY s.last_active_at DESC, s.id DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset) as unknown as SessionRow[];
  return { total, sessions };
}
