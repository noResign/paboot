import type { MemoryScope } from '../types.js';
import type { MemoryStore } from './index.js';

export const DEFAULT_ARCHIVED_ITEM_RETENTION_MS = 30 * 86_400_000;
export const DEFAULT_SOURCE_RETENTION_MS = 90 * 86_400_000;
export const DEFAULT_OPS_RETENTION_MS = 90 * 86_400_000;
export const DEFAULT_SNAPSHOT_RETENTION_MS = 90 * 86_400_000;

export interface PurgeExpiredStorageOptions {
  now?: number;
  archivedItemRetentionMs?: number;
  sourceRetentionMs?: number;
  opsRetentionMs?: number;
  snapshotRetentionMs?: number;
  /** Override automatic VACUUM decision (defaults to true when >= 100 items/sources purged). */
  vacuum?: boolean;
}

export interface PurgeExpiredStorageResult {
  archivedItems: number;
  sources: number;
  ops: number;
  snapshots: number;
  vacuumed: boolean;
}

export function purgedWatermarkKey(scope: MemoryScope, sessionId: string): string {
  return `purged_msg_watermark:${scope}:${sessionId}`;
}

/**
 * Physical storage GC for `memory.db` to prevent unbounded disk growth:
 *
 * 1. Physically delete `archived` `mem_items` (and their `mem_item_evidence`)
 *    older than `archivedItemRetentionMs` (default 30d). Tombstones stay intact.
 * 2. Physically delete processed (`extracted` / `skipped` / `excluded`)
 *    `mem_sources` older than `sourceRetentionMs` (default 90d) that are no
 *    longer referenced by any `mem_item_evidence`, along with their FTS5
 *    `mem_search(kind='source')` rows. Advances per-session purged message
 *    watermarks in `mem_state` so purged messages are never re-captured.
 * 3. Roll `mem_ops` audit rows older than `opsRetentionMs` (default 90d).
 * 4. Delete stale `mem_session_snapshots` older than `snapshotRetentionMs` (90d).
 * 5. Checkpoint WAL / VACUUM when a meaningful batch was reclaimed.
 */
export function purgeExpiredStorage(
  store: MemoryStore,
  options: PurgeExpiredStorageOptions = {},
): PurgeExpiredStorageResult {
  const now = options.now ?? Date.now();
  const archivedCutoff = now - (options.archivedItemRetentionMs ?? DEFAULT_ARCHIVED_ITEM_RETENTION_MS);
  const sourceCutoff = now - (options.sourceRetentionMs ?? DEFAULT_SOURCE_RETENTION_MS);
  const opsCutoff = now - (options.opsRetentionMs ?? DEFAULT_OPS_RETENTION_MS);
  const snapshotCutoff = now - (options.snapshotRetentionMs ?? DEFAULT_SNAPSHOT_RETENTION_MS);

  const sql = store.sql;
  let archivedItems = 0;
  let sources = 0;
  let ops = 0;
  let snapshots = 0;

  sql.exec('BEGIN');
  try {
    // 1. Purge expired archived items and their evidence.
    const expiredItems = sql
      .prepare(
        `SELECT id FROM mem_items
          WHERE status = 'archived' AND updated_at <= ?`,
      )
      .all(archivedCutoff) as unknown as { id: string }[];

    if (expiredItems.length > 0) {
      const delEvidence = sql.prepare(`DELETE FROM mem_item_evidence WHERE item_id = ?`);
      const delItemSearch = sql.prepare(`DELETE FROM mem_search WHERE kind = 'item' AND ref_id = ?`);
      const delItem = sql.prepare(`DELETE FROM mem_items WHERE id = ?`);
      for (const row of expiredItems) {
        delEvidence.run(row.id);
        delItemSearch.run(row.id);
        delItem.run(row.id);
      }
      archivedItems = expiredItems.length;
    }

    // 2. Purge old processed sources that have no remaining evidence links and
    //    do not leapfrog an older still-pending message in the same session.
    const expiredSources = sql
      .prepare(
        `SELECT s.id, s.scope, s.session_id AS sessionId,
                s.source_table AS sourceTable, s.message_id AS messageId
           FROM mem_sources s
          WHERE s.status IN ('extracted', 'skipped', 'excluded')
            AND s.created_at <= ?
            AND NOT EXISTS (
              SELECT 1 FROM mem_item_evidence e WHERE e.source_id = s.id
            )
            AND (
              s.source_table <> 'messages'
              OR s.session_id IS NULL
              OR s.message_id IS NULL
              OR NOT EXISTS (
                SELECT 1 FROM mem_sources p
                 WHERE p.scope = s.scope
                   AND p.session_id = s.session_id
                   AND p.status = 'pending'
                   AND p.message_id IS NOT NULL
                   AND p.message_id < s.message_id
              )
            )`,
      )
      .all(sourceCutoff) as unknown as {
      id: string;
      scope: MemoryScope;
      sessionId: string | null;
      sourceTable: string | null;
      messageId: number | null;
    }[];

    if (expiredSources.length > 0) {
      const watermarks = new Map<string, number>();
      const delSourceSearch = sql.prepare(
        `DELETE FROM mem_search WHERE kind = 'source' AND ref_id = ?`,
      );
      const delSource = sql.prepare(`DELETE FROM mem_sources WHERE id = ?`);
      const delState = sql.prepare(`DELETE FROM mem_state WHERE key = ?`);

      for (const row of expiredSources) {
        if (row.sourceTable === 'messages' && row.sessionId && row.messageId !== null) {
          const key = purgedWatermarkKey(row.scope, row.sessionId);
          const msgId = Number(row.messageId);
          const prev = watermarks.get(key) ?? Number(store.getState(key) ?? 0);
          if (msgId > prev) watermarks.set(key, msgId);
        }
        delSourceSearch.run(row.id);
        delSource.run(row.id);
        delState.run(`extract_failures:${row.id}`);
        delState.run(`extract_last_error:${row.id}`);
        delState.run(`extract_dead:${row.id}`);
      }

      for (const [key, watermark] of watermarks) {
        store.setState(key, String(watermark));
      }
      sources = expiredSources.length;
    }

    // 3. Roll old audit ops.
    const opsResult = sql.prepare(`DELETE FROM mem_ops WHERE created_at <= ?`).run(opsCutoff);
    ops = Number(opsResult.changes ?? 0);

    // 4. Clean expired session snapshots.
    const snapResult = sql
      .prepare(`DELETE FROM mem_session_snapshots WHERE created_at <= ?`)
      .run(snapshotCutoff);
    snapshots = Number(snapResult.changes ?? 0);

    sql.exec('COMMIT');
  } catch (err) {
    sql.exec('ROLLBACK');
    throw err;
  }

  let vacuumed = false;
  const totalPurged = archivedItems + sources + ops + snapshots;
  if (totalPurged > 0) {
    const shouldVacuum = options.vacuum ?? (sources >= 100 || archivedItems >= 100);
    try {
      if (shouldVacuum) {
        sql.exec('VACUUM');
        vacuumed = true;
      } else {
        sql.exec('PRAGMA wal_checkpoint(PASSIVE)');
      }
    } catch {
      // Best-effort space reclamation; never fail GC if WAL/VACUUM is busy.
    }
  }

  return { archivedItems, sources, ops, snapshots, vacuumed };
}
