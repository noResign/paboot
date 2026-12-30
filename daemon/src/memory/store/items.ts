import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type {
  MemoryCategory,
  MemoryItem,
  MemoryItemEvidence,
  MemoryItemEvidenceInput,
  MemoryItemStatus,
  MemoryScope,
  MemorySessionSnapshot,
  MemoryShareClass,
  UpdateMemoryItemInput,
  UpsertMemoryItemInput,
} from '../types.js';
import { ITEM_COLUMNS } from './shared.js';
import {
  mapItem,
  mapSessionSnapshot,
  normalizeKeywords,
  normalizeTopicKey,
  type RawItem,
  type RawSessionSnapshot,
} from './mappers.js';
import type { MemoryStore } from './index.js';

export const DEFAULT_UNUSED_DERIVED_TTL_MS = 30 * 86_400_000;
export const DEFAULT_CONTEXT_DERIVED_TTL_MS = 14 * 86_400_000;
export const DEFAULT_DORMANT_DERIVED_TTL_MS = 90 * 86_400_000;

export interface PruneStaleDerivedOptions {
  now?: number;
  unusedTtlMs?: number;
  contextTtlMs?: number;
  dormantTtlMs?: number;
  scope?: MemoryScope;
}

/** L2 topic-keyed semantic memory items + L1 session-frozen profile snapshots. */
export class MemoryItemRepo {
  constructor(private readonly root: MemoryStore) {}

  private get sql(): DatabaseSync {
    return this.root.sql;
  }

  /**
   * Insert or consolidate an item within `(scope, category, topic_key)`.
   *
   * - Background (`derived`) writes respect topic tombstones and never overwrite
   *   `user_confirmed` wording.
   * - Explicit (`user_confirmed`) writes clear any prior topic tombstone so a
   *   deliberately re-saved fact takes effect immediately.
   */
  upsertItem(
    input: UpsertMemoryItemInput,
    evidence: readonly MemoryItemEvidenceInput[] = [],
  ): MemoryItem | null {
    const content = input.content.trim();
    if (content === '') return null;

    const topicKey = normalizeTopicKey(input.topicKey, content);
    const authority = input.authority ?? 'derived';
    const keywords = normalizeKeywords(input.keywords);
    const agentId = input.scope === 'user' ? null : (input.agentId ?? null);

    if (authority === 'user_confirmed') {
      this.root.sources.removeTopicTombstone(input.scope, topicKey);
    } else if (this.root.sources.hasTopicTombstone(input.scope, topicKey)) {
      return null;
    }

    const byTarget =
      input.targetId
        ? this.getItem(input.targetId)
        : undefined;
    const validTarget =
      byTarget &&
      byTarget.scope === input.scope &&
      byTarget.status === 'active' &&
      byTarget.agentId === agentId
        ? byTarget
        : undefined;
    const byTopic = this.findActiveByTopic(input.scope, input.category, topicKey, agentId);
    const existing = validTarget ?? byTopic;

    const now = Date.now();
    this.sql.exec('BEGIN');
    try {
      if (existing) {
        // If `targetId` changed category/topicKey and collided with another
        // active row on the destination key, archive the colliding row first.
        if (byTopic && byTopic.id !== existing.id) {
          this.archiveDuplicateInto(byTopic.id, existing.id, now);
        }
        this.attachEvidence(existing.id, evidence);
        const mergedKeywords = normalizeKeywords([...existing.keywords, ...keywords]);

        if (existing.authority === 'user_confirmed' && authority !== 'user_confirmed') {
          // Never overwrite operator-confirmed content from background extraction;
          // only enrich search keywords and evidence.
          this.sql
            .prepare(`UPDATE mem_items SET keywords_json = ?, updated_at = ? WHERE id = ?`)
            .run(JSON.stringify(mergedKeywords), now, existing.id);
        } else {
          const nextAuthority =
            existing.authority === 'user_confirmed' || authority === 'user_confirmed'
              ? 'user_confirmed'
              : 'derived';
          const shareClass =
            input.scope === 'user'
              ? (input.shareClass ?? existing.shareClass ?? 'portable')
              : null;
          this.sql
            .prepare(
              `UPDATE mem_items
                  SET category = ?, topic_key = ?, content = ?, keywords_json = ?,
                      authority = ?, share_class = ?, confidence = ?, importance = ?,
                      sensitivity = ?, updated_at = ?
                WHERE id = ?`,
            )
            .run(
              input.category,
              topicKey,
              content,
              JSON.stringify(mergedKeywords),
              nextAuthority,
              shareClass,
              nextAuthority === 'user_confirmed'
                ? 1.0
                : clamp(input.confidence ?? existing.confidence, 0, 1),
              clamp(input.importance ?? existing.importance, 0, 1),
              input.sensitivity ?? existing.sensitivity,
              now,
              existing.id,
            );
        }

        const updated = this.getItem(existing.id)!;
        this.root.search.refreshItemIndex(updated);
        this.root.sources.recordOp({
          batchKey: `item-update:${existing.id}:${now}`,
          opIndex: 0,
          op: 'update',
          targetType: 'item',
          targetId: existing.id,
          payload: { topicKey, category: input.category, authority },
        });
        this.sql.exec('COMMIT');
        return updated;
      }

      const id = input.id ?? randomUUID();
      const shareClass =
        input.scope === 'user' ? (input.shareClass ?? 'portable') : null;
      this.sql
        .prepare(
          `INSERT INTO mem_items
             (id, scope, end_id, agent_id, category, topic_key, content, keywords_json,
              authority, share_class, promoted_from, confidence, importance,
              sensitivity, status, hit_count, last_used_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)`,
        )
        .run(
          id,
          input.scope,
          input.endId ?? null,
          agentId,
          input.category,
          topicKey,
          content,
          JSON.stringify(keywords),
          authority,
          shareClass,
          input.promotedFrom ?? null,
          authority === 'user_confirmed' ? 1.0 : clamp(input.confidence ?? 0.8, 0, 1),
          clamp(input.importance ?? 0.6, 0, 1),
          input.sensitivity ?? 'normal',
          input.status ?? 'active',
          now,
          now,
        );
      this.attachEvidence(id, evidence);
      const created = this.getItem(id);
      if (!created) throw new Error('failed to read back memory item');
      this.root.search.refreshItemIndex(created);
      this.root.sources.recordOp({
        batchKey: `item-add:${id}`,
        opIndex: 0,
        op: 'add',
        targetType: 'item',
        targetId: id,
        payload: { topicKey, category: input.category, authority },
      });
      this.sql.exec('COMMIT');
      return created;
    } catch (err) {
      this.sql.exec('ROLLBACK');
      throw err;
    }
  }

  getItem(id: string): MemoryItem | undefined {
    const row = this.sql
      .prepare(`SELECT ${ITEM_COLUMNS} FROM mem_items WHERE id = ?`)
      .get(id) as unknown as RawItem | undefined;
    return row ? mapItem(row) : undefined;
  }

  findActiveByTopic(
    scope: MemoryScope,
    category: MemoryCategory,
    topicKey: string,
    agentId: string | null = null,
  ): MemoryItem | undefined {
    const row = this.sql
      .prepare(
        `SELECT ${ITEM_COLUMNS} FROM mem_items
          WHERE scope = ? AND COALESCE(agent_id, '') = ? AND category = ? AND topic_key = ? AND status = 'active'
          LIMIT 1`,
      )
      .get(scope, agentId ?? '', category, topicKey) as unknown as RawItem | undefined;
    return row ? mapItem(row) : undefined;
  }

  listItems(scope: MemoryScope, status: MemoryItemStatus = 'active'): MemoryItem[] {
    const rows = this.sql
      .prepare(
        `SELECT ${ITEM_COLUMNS} FROM mem_items
          WHERE scope = ? AND status = ?
          ORDER BY (authority = 'user_confirmed') DESC, updated_at DESC`,
      )
      .all(scope, status) as unknown as RawItem[];
    return rows.map(mapItem);
  }

  /**
   * Operator edit (`confirm: true` by default) or internal metadata update.
   * Handles `(scope, category, topic_key)` collisions cleanly by archiving any
   * pre-existing duplicate row on the destination topic key.
   */
  updateItem(
    id: string,
    patch: UpdateMemoryItemInput,
    options: { confirm?: boolean } = {},
  ): MemoryItem | undefined {
    const current = this.getItem(id);
    if (!current) return undefined;
    const confirm = options.confirm ?? true;
    const nextCategory = patch.category ?? current.category;
    const nextContent = patch.content !== undefined ? patch.content.trim() : current.content;
    if (nextContent === '') return current;
    const nextTopicKey =
      patch.topicKey !== undefined
        ? normalizeTopicKey(patch.topicKey, nextContent)
        : current.topicKey;
    const nextKeywords =
      patch.keywords !== undefined ? normalizeKeywords(patch.keywords) : current.keywords;
    const nextSensitivity = patch.sensitivity ?? current.sensitivity;
    const nextStatus = patch.status ?? current.status;
    const nextImportance =
      patch.importance !== undefined ? clamp(patch.importance, 0, 1) : current.importance;
    const nextConfidence = confirm
      ? 1.0
      : patch.confidence !== undefined
        ? clamp(patch.confidence, 0, 1)
        : current.confidence;
    const nextAuthority = confirm ? 'user_confirmed' : current.authority;
    const now = Date.now();

    this.sql.exec('BEGIN');
    try {
      if (nextStatus === 'active') {
        const collision = this.findActiveByTopic(
          current.scope,
          nextCategory,
          nextTopicKey,
          current.agentId,
        );
        if (collision && collision.id !== id) {
          this.archiveDuplicateInto(collision.id, id, now);
        }
      }
      if (confirm) {
        this.root.sources.removeTopicTombstone(current.scope, nextTopicKey);
      }
      this.sql
        .prepare(
          `UPDATE mem_items
              SET category = ?, topic_key = ?, content = ?, keywords_json = ?,
                  authority = ?, confidence = ?, importance = ?, sensitivity = ?,
                  status = ?, updated_at = ?
            WHERE id = ?`,
        )
        .run(
          nextCategory,
          nextTopicKey,
          nextContent,
          JSON.stringify(nextKeywords),
          nextAuthority,
          nextConfidence,
          nextImportance,
          nextSensitivity,
          nextStatus,
          now,
          id,
        );
      const updated = this.getItem(id)!;
      this.root.search.refreshItemIndex(updated);
      this.sql.exec('COMMIT');
      return updated;
    } catch (err) {
      this.sql.exec('ROLLBACK');
      throw err;
    }
  }

  /**
   * Soft-archive an item and tombstone both its `topic_key` and its evidence
   * source hashes so background extraction will not resurrect it.
   */
  forgetItem(id: string, reason = 'forget'): boolean {
    const item = this.getItem(id);
    if (!item || item.status === 'archived') return false;
    const evidence = this.itemEvidence(id);
    const now = Date.now();

    this.sql.exec('BEGIN');
    try {
      this.root.sources.addTombstone({
        scope: item.scope,
        endId: item.endId,
        topicKey: item.topicKey,
        reason,
      });
      for (const entry of evidence) {
        const source = this.root.sources.getSource(entry.sourceId);
        if (source && source.kind === 'message') {
          this.root.sources.addTombstone({
            scope: item.scope,
            endId: item.endId,
            contentHash: source.contentHash,
            reason,
          });
        }
      }
      this.sql
        .prepare(`UPDATE mem_items SET status = 'archived', updated_at = ? WHERE id = ?`)
        .run(now, id);
      this.root.search.removeSearch('item', id);
      this.root.sources.recordOp({
        batchKey: `forget:${id}:${now}`,
        opIndex: 0,
        op: 'archive',
        targetType: 'item',
        targetId: id,
        payload: { topicKey: item.topicKey, reason },
      });
      this.sql.exec('COMMIT');
      return true;
    } catch (err) {
      this.sql.exec('ROLLBACK');
      throw err;
    }
  }

  /**
   * Natural forgetting GC for background-derived workspace items:
   * - Never touches `user_confirmed` items or promoted `user` scope items.
   * - Archives `hit_count = 0` derived items after `unusedTtlMs` (30d, or 14d
   *   for ephemeral `context`), and dormant items unused for `dormantTtlMs` (90d).
   * - Does NOT write tombstones so naturally faded topics can be re-learned if
   *   they become relevant again later.
   */
  pruneStaleDerivedItems(options: PruneStaleDerivedOptions = {}): number {
    const now = options.now ?? Date.now();
    const unusedCutoff = now - (options.unusedTtlMs ?? DEFAULT_UNUSED_DERIVED_TTL_MS);
    const contextCutoff = now - (options.contextTtlMs ?? DEFAULT_CONTEXT_DERIVED_TTL_MS);
    const dormantCutoff = now - (options.dormantTtlMs ?? DEFAULT_DORMANT_DERIVED_TTL_MS);

    const scopeClause = options.scope ? 'AND scope = ?' : '';
    const params: (string | number)[] = [contextCutoff, unusedCutoff, dormantCutoff];
    if (options.scope) params.push(options.scope);

    const stale = this.sql
      .prepare(
        `SELECT id, category, topic_key AS topicKey
           FROM mem_items
          WHERE status = 'active'
            AND authority = 'derived'
            AND scope <> 'user'
            AND (
              (hit_count = 0 AND category = 'context' AND updated_at <= ?)
              OR (hit_count = 0 AND category <> 'context' AND updated_at <= ?)
              OR (hit_count > 0 AND MAX(updated_at, COALESCE(last_used_at, 0)) <= ?)
            )
            ${scopeClause}`,
      )
      .all(...params) as unknown as { id: string; category: string; topicKey: string }[];

    if (stale.length === 0) return 0;

    this.sql.exec('BEGIN');
    try {
      const archiveStmt = this.sql.prepare(
        `UPDATE mem_items SET status = 'archived', updated_at = ? WHERE id = ?`,
      );
      for (const row of stale) {
        archiveStmt.run(now, row.id);
        this.root.search.removeSearch('item', row.id);
        this.root.sources.recordOp({
          batchKey: `decay:${row.id}:${now}`,
          opIndex: 0,
          op: 'decay_archive',
          targetType: 'item',
          targetId: row.id,
          payload: { topicKey: row.topicKey, category: row.category },
        });
      }
      this.sql.exec('COMMIT');
      return stale.length;
    } catch (err) {
      this.sql.exec('ROLLBACK');
      throw err;
    }
  }

  /** Promote a workspace item to `user` scope (`portable | personal | life_only`). */
  promoteItem(id: string, shareClass: MemoryShareClass = 'portable'): MemoryItem | null {
    const source = this.getItem(id);
    if (!source || source.scope === 'user' || source.status !== 'active') return null;
    const promoted = this.upsertItem(
      {
        scope: 'user',
        endId: null,
        category: source.category,
        topicKey: source.topicKey,
        content: source.content,
        keywords: source.keywords,
        authority: 'user_confirmed',
        shareClass,
        promotedFrom: source.id,
        confidence: 1.0,
        importance: Math.max(source.importance, 0.8),
        sensitivity: source.sensitivity,
      },
      this.itemEvidence(source.id),
    );
    if (!promoted) return null;
    this.root.sources.recordOp({
      batchKey: `promote:${source.id}:${Date.now()}`,
      opIndex: 0,
      op: 'promote',
      targetType: 'item',
      targetId: promoted.id,
      payload: { from: source.id, shareClass },
    });
    return promoted;
  }

  itemEvidence(itemId: string): MemoryItemEvidence[] {
    return this.sql
      .prepare(`SELECT source_id AS sourceId, quote FROM mem_item_evidence WHERE item_id = ?`)
      .all(itemId) as unknown as MemoryItemEvidence[];
  }

  recordHits(itemIds: readonly string[], now = Date.now()): void {
    if (itemIds.length === 0) return;
    const placeholders = itemIds.map(() => '?').join(', ');
    this.sql
      .prepare(
        `UPDATE mem_items
            SET hit_count = hit_count + 1, last_used_at = ?
          WHERE id IN (${placeholders})`,
      )
      .run(now, ...itemIds);
  }

  /**
   * Items whose evidence comes *only* from `sessionId` (echo prevention).
   * Items without evidence (manual UI creation / direct `memory_save` without
   * message source) are preserved.
   */
  itemsOnlyFromSession(itemIds: readonly string[], sessionId: string): Set<string> {
    const only = new Set<string>();
    if (itemIds.length === 0 || sessionId === '') return only;
    const placeholders = itemIds.map(() => '?').join(', ');
    const rows = this.sql
      .prepare(
        `SELECT e.item_id AS itemId,
                COUNT(DISTINCT COALESCE(s.session_id, '')) AS sessionCount,
                MAX(COALESCE(s.session_id, '')) AS lastSession
           FROM mem_item_evidence e
           JOIN mem_sources s ON s.id = e.source_id
          WHERE e.item_id IN (${placeholders})
          GROUP BY e.item_id`,
      )
      .all(...itemIds) as unknown as {
      itemId: string;
      sessionCount: number;
      lastSession: string;
    }[];
    for (const row of rows) {
      if (Number(row.sessionCount) === 1 && row.lastSession === sessionId) {
        only.add(row.itemId);
      }
    }
    return only;
  }

  /**
   * Release all memories attributed to a deleted Bot by clearing `agent_id` so
   * they become workspace-wide memories and naturally follow the existing decay
   * / GC lifecycle. Preserves `updated_at` so ageing derived items are not
   * artificially refreshed. When clearing `agent_id` collides with an existing
   * active workspace-wide item on `(scope, category, topic_key)`, disambiguates
   * the released row's `topic_key` with a short id suffix.
   */
  releaseAgentItems(agentId: string): number {
    if (!agentId) return 0;
    const rows = this.sql
      .prepare(`SELECT ${ITEM_COLUMNS} FROM mem_items WHERE agent_id = ?`)
      .all(agentId) as unknown as RawItem[];
    const items = rows.map(mapItem);

    this.sql.exec('BEGIN');
    try {
      const clearSimple = this.sql.prepare(`UPDATE mem_items SET agent_id = NULL WHERE id = ?`);
      const clearWithTopic = this.sql.prepare(
        `UPDATE mem_items SET agent_id = NULL, topic_key = ? WHERE id = ?`,
      );
      for (const item of items) {
        if (item.status !== 'active') {
          clearSimple.run(item.id);
          continue;
        }
        const collision = this.findActiveByTopic(item.scope, item.category, item.topicKey, null);
        if (!collision || collision.id === item.id) {
          clearSimple.run(item.id);
        } else {
          const suffix = item.id.replace(/-/g, '').slice(0, 6);
          let candidate = `${item.topicKey.slice(0, 57)}-${suffix}`;
          let counter = 1;
          while (this.findActiveByTopic(item.scope, item.category, candidate, null)) {
            candidate = `${item.topicKey.slice(0, 54)}-${suffix}${counter}`;
            counter += 1;
          }
          clearWithTopic.run(candidate, item.id);
          const refreshed = this.getItem(item.id);
          if (refreshed) this.root.search.refreshItemIndex(refreshed);
        }
      }
      this.sql.prepare(`DELETE FROM mem_session_snapshots WHERE agent_id = ?`).run(agentId);
      this.sql.exec('COMMIT');
      return items.length;
    } catch (err) {
      this.sql.exec('ROLLBACK');
      throw err;
    }
  }

  getSessionSnapshot(
    sessionId: string,
    agentId: string | null = null,
  ): MemorySessionSnapshot | undefined {
    const key = agentId ?? '';
    const row = this.sql
      .prepare(
        `SELECT session_id AS sessionId, agent_id AS agentId, scope, markdown,
                item_ids_json AS itemIdsJson, truncated, created_at AS createdAt
           FROM mem_session_snapshots WHERE session_id = ? AND agent_id = ?`,
      )
      .get(sessionId, key) as unknown as RawSessionSnapshot | undefined;
    return row ? mapSessionSnapshot(row) : undefined;
  }

  saveSessionSnapshot(
    snapshot: Omit<MemorySessionSnapshot, 'agentId'> & { agentId?: string | null },
  ): void {
    const agentKey = snapshot.agentId ?? '';
    this.sql
      .prepare(
        `INSERT INTO mem_session_snapshots
           (session_id, agent_id, scope, markdown, item_ids_json, truncated, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id, agent_id) DO UPDATE SET
           scope = excluded.scope,
           markdown = excluded.markdown,
           item_ids_json = excluded.item_ids_json,
           truncated = excluded.truncated,
           created_at = excluded.created_at`,
      )
      .run(
        snapshot.sessionId,
        agentKey,
        snapshot.scope,
        snapshot.markdown,
        JSON.stringify(snapshot.itemIds),
        snapshot.truncated ? 1 : 0,
        snapshot.createdAt,
      );
  }

  clearSessionSnapshot(sessionId: string): void {
    this.sql.prepare(`DELETE FROM mem_session_snapshots WHERE session_id = ?`).run(sessionId);
  }

  private attachEvidence(itemId: string, evidence: readonly MemoryItemEvidenceInput[]): void {
    for (const entry of evidence) {
      this.sql
        .prepare(
          `INSERT OR IGNORE INTO mem_item_evidence (item_id, source_id, quote)
           VALUES (?, ?, ?)`,
        )
        .run(itemId, entry.sourceId, entry.quote ?? null);
    }
  }

  private archiveDuplicateInto(duplicateId: string, keepId: string, now: number): void {
    this.sql
      .prepare(
        `INSERT OR IGNORE INTO mem_item_evidence (item_id, source_id, quote)
         SELECT ?, source_id, quote FROM mem_item_evidence WHERE item_id = ?`,
      )
      .run(keepId, duplicateId);
    this.sql.prepare(`DELETE FROM mem_item_evidence WHERE item_id = ?`).run(duplicateId);
    this.sql
      .prepare(`UPDATE mem_items SET status = 'archived', updated_at = ? WHERE id = ?`)
      .run(now, duplicateId);
    this.root.search.removeSearch('item', duplicateId);
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
