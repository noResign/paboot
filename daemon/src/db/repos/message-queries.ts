import type { DatabaseSync } from 'node:sqlite';
import type { MessageRow, RunRow } from '../rows/index.js';

const VISIBLE_MESSAGE_CLAUSE = `(role IN ('user', 'assistant') OR (role = 'system' AND content = 'context_reset'))`;
const MAX_TURN_ALIGNMENT_EXTRA = 20;

export interface SessionMessagesWindow {
  messages: MessageRow[];
  hasMore: boolean;
  nextBeforeSeq: number | null;
  /** True when the session predates `committed_seq` and fell back to full legacy rows. */
  isLegacy: boolean;
  pageMinSeq: number | null;
  pageMaxSeq: number | null;
  /** `created_at` of the oldest message immediately after this page (used for legacy uncommitted runs). */
  upperBoundCreatedAt: number | null;
}

export interface SessionPageRunsResult {
  runs: RunRow[];
  taskByRun: Map<string, string>;
  committedByTask: Map<string, number>;
}

/**
 * Fetch one contiguous `committed_seq` page of visible chat messages for a
 * session, ordered oldest-first (`committed_seq ASC`).
 *
 * When `beforeSeq` is omitted, returns the newest window. If the oldest row in
 * the page belongs to a multi-message turn (`turn_id` non-null) that started
 * earlier, extends the window back to the start of that turn (up to
 * {@link MAX_TURN_ALIGNMENT_EXTRA} extra rows) so normal turns stay intact
 * while preserving a strictly contiguous `committed_seq` cursor.
 */
export function querySessionMessagesWindow(
  db: DatabaseSync,
  sessionId: string,
  options: { limit: number; beforeSeq?: number },
): SessionMessagesWindow {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(options.limit)));
  const beforeSeq = options.beforeSeq;

  let rowsDesc: MessageRow[];
  let upperBoundCreatedAt: number | null = null;

  if (beforeSeq === undefined) {
    rowsDesc = db
      .prepare(
        `SELECT * FROM messages
         WHERE session_id = ? AND committed_seq IS NOT NULL AND ${VISIBLE_MESSAGE_CLAUSE}
         ORDER BY committed_seq DESC
         LIMIT ?`,
      )
      .all(sessionId, safeLimit + 1) as unknown as MessageRow[];

    if (rowsDesc.length === 0) {
      const legacyRows = db
        .prepare(`SELECT * FROM messages WHERE session_id = ? ORDER BY id ASC`)
        .all(sessionId) as unknown as MessageRow[];
      if (legacyRows.length > 0) {
        return {
          messages: legacyRows,
          hasMore: false,
          nextBeforeSeq: null,
          isLegacy: true,
          pageMinSeq: null,
          pageMaxSeq: null,
          upperBoundCreatedAt: null,
        };
      }
      return {
        messages: [],
        hasMore: false,
        nextBeforeSeq: null,
        isLegacy: false,
        pageMinSeq: null,
        pageMaxSeq: null,
        upperBoundCreatedAt: null,
      };
    }
  } else {
    rowsDesc = db
      .prepare(
        `SELECT * FROM messages
         WHERE session_id = ? AND committed_seq IS NOT NULL AND committed_seq < ?
           AND ${VISIBLE_MESSAGE_CLAUSE}
         ORDER BY committed_seq DESC
         LIMIT ?`,
      )
      .all(sessionId, beforeSeq, safeLimit + 1) as unknown as MessageRow[];

    const upperRow = db
      .prepare(
        `SELECT created_at FROM messages
         WHERE session_id = ? AND committed_seq IS NOT NULL AND committed_seq >= ?
           AND ${VISIBLE_MESSAGE_CLAUSE}
         ORDER BY committed_seq ASC
         LIMIT 1`,
      )
      .get(sessionId, beforeSeq) as unknown as { created_at: number } | undefined;
    upperBoundCreatedAt = upperRow?.created_at ?? null;
  }

  const rawHasMore = rowsDesc.length > safeLimit;
  const pageDesc = rawHasMore ? rowsDesc.slice(0, safeLimit) : rowsDesc;
  if (pageDesc.length === 0) {
    return {
      messages: [],
      hasMore: false,
      nextBeforeSeq: null,
      isLegacy: false,
      pageMinSeq: null,
      pageMaxSeq: null,
      upperBoundCreatedAt,
    };
  }

  let oldest = pageDesc[pageDesc.length - 1]!;
  let minSeq = oldest.committed_seq!;

  if (rawHasMore && oldest.turn_id) {
    const turnMinRow = db
      .prepare(
        `SELECT MIN(committed_seq) AS seq FROM messages
         WHERE session_id = ? AND turn_id = ? AND committed_seq IS NOT NULL
           AND committed_seq < ? AND ${VISIBLE_MESSAGE_CLAUSE}`,
      )
      .get(sessionId, oldest.turn_id, minSeq) as unknown as { seq: number | null } | undefined;
    if (turnMinRow?.seq !== null && turnMinRow?.seq !== undefined) {
      const extraDesc = db
        .prepare(
          `SELECT * FROM messages
           WHERE session_id = ? AND committed_seq IS NOT NULL
             AND committed_seq >= ? AND committed_seq < ?
             AND ${VISIBLE_MESSAGE_CLAUSE}
           ORDER BY committed_seq DESC
           LIMIT ?`,
        )
        .all(
          sessionId,
          turnMinRow.seq,
          minSeq,
          MAX_TURN_ALIGNMENT_EXTRA + 1,
        ) as unknown as MessageRow[];
      if (extraDesc.length > 0 && extraDesc.length <= MAX_TURN_ALIGNMENT_EXTRA) {
        pageDesc.push(...extraDesc);
        oldest = pageDesc[pageDesc.length - 1]!;
        minSeq = oldest.committed_seq!;
      }
    }
  }

  const olderRow = db
    .prepare(
      `SELECT 1 AS has_more FROM messages
       WHERE session_id = ? AND committed_seq IS NOT NULL AND committed_seq < ?
         AND ${VISIBLE_MESSAGE_CLAUSE}
       LIMIT 1`,
    )
    .get(sessionId, minSeq) as unknown as { has_more: number } | undefined;
  const hasMore = olderRow !== undefined;
  const messages = [...pageDesc].reverse();
  const pageMaxSeq = messages[messages.length - 1]!.committed_seq!;

  return {
    messages,
    hasMore,
    nextBeforeSeq: hasMore ? minSeq : null,
    isLegacy: false,
    pageMinSeq: minSeq,
    pageMaxSeq,
    upperBoundCreatedAt,
  };
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ');
}

function loadTaskByRunIds(db: DatabaseSync, runIds: readonly string[]): Map<string, string> {
  const map = new Map<string, string>();
  if (runIds.length === 0) return map;
  const rows = db
    .prepare(
      `SELECT id, run_id FROM agent_tasks WHERE run_id IN (${placeholders(runIds.length)})`,
    )
    .all(...runIds) as unknown as Array<{ id: string; run_id: string }>;
  for (const row of rows) {
    map.set(row.run_id, row.id);
  }
  return map;
}

function loadCommittedSeqByTaskIds(
  db: DatabaseSync,
  sessionId: string,
  taskIds: readonly string[],
): Map<string, number> {
  const map = new Map<string, number>();
  if (taskIds.length === 0) return map;
  const rows = db
    .prepare(
      `SELECT task_id, committed_seq FROM messages
       WHERE session_id = ? AND role = 'assistant'
         AND committed_seq IS NOT NULL AND task_id IN (${placeholders(taskIds.length)})`,
    )
    .all(sessionId, ...taskIds) as unknown as Array<{ task_id: string; committed_seq: number }>;
  for (const row of rows) {
    map.set(row.task_id, row.committed_seq);
  }
  return map;
}

/**
 * Query only the runs belonging to one message page in O(pageSize) SQL without
 * scanning the full session's runs or messages:
 * - Active (`running`) runs belong only to the initial page (`includeActive: true`).
 * - Committed runs belong only to the page containing their committed assistant message.
 * - Uncommitted terminal runs with a `turn_id` belong to the page holding that turn's user message.
 * - Uncommitted terminal runs without a `turn_id` are assigned by timestamp window.
 */
export function queryRunsForSessionPage(
  db: DatabaseSync,
  sessionId: string,
  page: SessionMessagesWindow,
  options: { includeActive: boolean },
): SessionPageRunsResult {
  if (page.isLegacy) {
    const runs = db
      .prepare(`SELECT * FROM runs WHERE session_id = ? ORDER BY started_at ASC, rowid ASC`)
      .all(sessionId) as unknown as RunRow[];
    const taskByRun = loadTaskByRunIds(db, runs.map((r) => r.id));
    const committedByTask = new Map(
      page.messages
        .filter((row) => row.role === 'assistant' && row.task_id && row.committed_seq !== null)
        .map((row) => [row.task_id!, row.committed_seq!] as const),
    );
    return { runs, taskByRun, committedByTask };
  }

  type RunWithRowId = RunRow & { _rowid: number };
  const selectedById = new Map<string, RunWithRowId>();
  const taskByRun = new Map<string, string>();
  const committedByTask = new Map<string, number>();

  const pageAssistantTaskIds: string[] = [];
  const pageUserTurnIds: string[] = [];
  const seenTaskIds = new Set<string>();
  const seenTurnIds = new Set<string>();

  for (const msg of page.messages) {
    if (msg.role === 'assistant' && msg.task_id) {
      if (typeof msg.committed_seq === 'number') committedByTask.set(msg.task_id, msg.committed_seq);
      if (!seenTaskIds.has(msg.task_id)) {
        seenTaskIds.add(msg.task_id);
        pageAssistantTaskIds.push(msg.task_id);
      }
    }
    if (msg.role === 'user' && msg.turn_id && !seenTurnIds.has(msg.turn_id)) {
      seenTurnIds.add(msg.turn_id);
      pageUserTurnIds.push(msg.turn_id);
    }
  }

  // 1. Active runs (initial page only).
  if (options.includeActive) {
    const activeRuns = db
      .prepare(
        `SELECT r.*, r.rowid AS _rowid FROM runs r
         WHERE r.session_id = ? AND r.status = 'running'`,
      )
      .all(sessionId) as unknown as RunWithRowId[];
    for (const run of activeRuns) selectedById.set(run.id, run);
  }

  // 2. Committed runs referenced by assistant messages on this page.
  if (pageAssistantTaskIds.length > 0) {
    const taskRows = db
      .prepare(
        `SELECT id, run_id FROM agent_tasks
         WHERE id IN (${placeholders(pageAssistantTaskIds.length)}) AND run_id IS NOT NULL`,
      )
      .all(...pageAssistantTaskIds) as unknown as Array<{ id: string; run_id: string }>;
    const linkedRunIds: string[] = [];
    for (const row of taskRows) {
      taskByRun.set(row.run_id, row.id);
      linkedRunIds.push(row.run_id);
    }
    const clauses = [`r.task_id IN (${placeholders(pageAssistantTaskIds.length)})`];
    const params: (string | number)[] = [sessionId, ...pageAssistantTaskIds];
    if (linkedRunIds.length > 0) {
      clauses.push(`r.id IN (${placeholders(linkedRunIds.length)})`);
      params.push(...linkedRunIds);
    }
    const committedRuns = db
      .prepare(
        `SELECT r.*, r.rowid AS _rowid FROM runs r
         WHERE r.session_id = ? AND (${clauses.join(' OR ')})`,
      )
      .all(...params) as unknown as RunWithRowId[];
    for (const run of committedRuns) selectedById.set(run.id, run);
  }

  // 3. Uncommitted terminal runs belonging to user turns on this page
  //    (plus standalone / turn-less runs inside this page's timestamp window).
  const candidateUncommitted: RunWithRowId[] = [];
  if (pageUserTurnIds.length > 0) {
    const turnRuns = db
      .prepare(
        `SELECT r.*, r.rowid AS _rowid FROM runs r
         WHERE r.session_id = ? AND r.status <> 'running'
           AND r.turn_id IN (${placeholders(pageUserTurnIds.length)})`,
      )
      .all(sessionId, ...pageUserTurnIds) as unknown as RunWithRowId[];
    for (const run of turnRuns) {
      if (!selectedById.has(run.id)) candidateUncommitted.push(run);
    }
  }

  const pageFirstCreatedAt = page.messages[0]?.created_at ?? null;
  if (page.messages.length === 0) {
    if (options.includeActive) {
      const standalone = db
        .prepare(
          `SELECT r.*, r.rowid AS _rowid FROM runs r
           WHERE r.session_id = ? AND r.status <> 'running'`,
        )
        .all(sessionId) as unknown as RunWithRowId[];
      for (const run of standalone) {
        if (!selectedById.has(run.id)) candidateUncommitted.push(run);
      }
    }
  } else {
    const winClauses = [`r.session_id = ?`, `r.status <> 'running'`, `r.turn_id IS NULL`];
    const winParams: (string | number)[] = [sessionId];
    if (!options.includeActive && page.upperBoundCreatedAt !== null) {
      winClauses.push(`r.started_at < ?`);
      winParams.push(page.upperBoundCreatedAt);
    }
    if (page.hasMore && pageFirstCreatedAt !== null) {
      winClauses.push(`r.started_at >= ?`);
      winParams.push(pageFirstCreatedAt);
    }
    const standalone = db
      .prepare(
        `SELECT r.*, r.rowid AS _rowid FROM runs r
         WHERE ${winClauses.join(' AND ')}`,
      )
      .all(...winParams) as unknown as RunWithRowId[];
    for (const run of standalone) {
      if (!selectedById.has(run.id)) candidateUncommitted.push(run);
    }
  }

  // Filter candidate uncommitted runs so a run whose assistant message already
  // committed on a DIFFERENT page is never duplicated onto this page.
  if (candidateUncommitted.length > 0) {
    const candidateIds = candidateUncommitted.map((r) => r.id);
    const candidateTaskByRun = loadTaskByRunIds(db, candidateIds);
    for (const [runId, taskId] of candidateTaskByRun) taskByRun.set(runId, taskId);

    const candidateTaskIds: string[] = [];
    for (const run of candidateUncommitted) {
      const tid = run.task_id ?? taskByRun.get(run.id) ?? null;
      if (tid) candidateTaskIds.push(tid);
    }
    const committedElsewhere = loadCommittedSeqByTaskIds(db, sessionId, [...new Set(candidateTaskIds)]);

    for (const run of candidateUncommitted) {
      const tid = run.task_id ?? taskByRun.get(run.id) ?? null;
      const answerSeq = tid ? (committedElsewhere.get(tid) ?? null) : null;
      if (answerSeq === null) {
        selectedById.set(run.id, run);
      } else if (
        page.pageMinSeq !== null &&
        page.pageMaxSeq !== null &&
        answerSeq >= page.pageMinSeq &&
        answerSeq <= page.pageMaxSeq
      ) {
        if (tid) committedByTask.set(tid, answerSeq);
        selectedById.set(run.id, run);
      }
    }
  }

  // Populate taskByRun for any selected runs that don't yet have an entry (e.g. active runs).
  const missingTaskLookupIds = [...selectedById.values()]
    .filter((r) => !r.task_id && !taskByRun.has(r.id))
    .map((r) => r.id);
  if (missingTaskLookupIds.length > 0) {
    for (const [runId, taskId] of loadTaskByRunIds(db, missingTaskLookupIds)) {
      taskByRun.set(runId, taskId);
    }
  }

  const runs = [...selectedById.values()]
    .sort((a, b) => (a.started_at !== b.started_at ? a.started_at - b.started_at : a._rowid - b._rowid))
    .map(({ _rowid: _ignored, ...rest }) => rest as RunRow);

  return { runs, taskByRun, committedByTask };
}
