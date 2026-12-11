import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { MemoryEntity, MemoryScope, UpsertEntityInput } from '../types.js';
import {
  ENTITY_COLUMNS,
  type MemoryDisputePair,
  type MemoryEntityLinkPair,
  type EntityWithCounts,
  type MergeEntityPayload,
} from './shared.js';
import { EntityOperationError, DisputeOperationError, LinkOperationError } from './errors.js';
import { type RawEntity, mapEntity, normalizeEntityName, entityRelation } from './mappers.js';
import type { MemoryStore } from '../store/index.js';

/** Entities, aliases, merge / unmerge, entity links and disputes. */
export class MemoryEntityRepo {
  constructor(private readonly root: MemoryStore) {}

  private get sql(): DatabaseSync {
    return this.root.sql;
  }

  /**
   * Exact canonical/alias match inside the scope. Cross-scope identity stays a
   * link (`mem_entity_links`), never an implicit merge (D7 / M2).
   */
  upsertEntity(input: UpsertEntityInput): MemoryEntity {
    const canonical = normalizeEntityName(input.name);
    if (canonical === '') throw new Error('entity name is empty');
    const rows = this.sql
      .prepare(
        `SELECT ${ENTITY_COLUMNS} FROM mem_entities
         WHERE scope = ? AND kind = ? AND status = 'active'`,
      )
      .all(input.scope, input.kind) as unknown as RawEntity[];
    const match = rows
      .map(mapEntity)
      .find(
        (entity) =>
          normalizeEntityName(entity.canonicalName) === canonical ||
          entity.aliases.some((alias) => normalizeEntityName(alias) === canonical),
      );
    if (match) {
      const aliases = new Set([
        match.canonicalName,
        ...match.aliases,
        input.name,
        ...(input.aliases ?? []),
      ]);
      aliases.delete(match.canonicalName);
      this.sql
        .prepare(
          `UPDATE mem_entities SET aliases_json = ?, importance = MAX(importance, ?),
             updated_at = ? WHERE id = ?`,
        )
        .run(JSON.stringify([...aliases]), input.importance ?? match.importance, Date.now(), match.id);
      return this.getEntity(match.id)!;
    }
    const id = randomUUID();
    const now = Date.now();
    this.sql
      .prepare(
        `INSERT INTO mem_entities
           (id, scope, kind, canonical_name, aliases_json, attributes_json, importance,
            sensitivity, status, merged_into, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, '{}', ?, ?, 'active', NULL, ?, ?)`,
      )
      .run(
        id,
        input.scope,
        input.kind,
        input.name.trim(),
        JSON.stringify(input.aliases ?? []),
        input.importance ?? 0.5,
        input.sensitivity ?? 'normal',
        now,
        now,
      );
    return this.getEntity(id)!;
  }

  getEntity(id: string): MemoryEntity | undefined {
    const row = this.sql
      .prepare(`SELECT ${ENTITY_COLUMNS} FROM mem_entities WHERE id = ?`)
      .get(id) as unknown as RawEntity | undefined;
    return row ? mapEntity(row) : undefined;
  }

  listEntities(scope: MemoryScope): MemoryEntity[] {
    const rows = this.sql
      .prepare(
        `SELECT ${ENTITY_COLUMNS} FROM mem_entities
         WHERE scope = ? AND status = 'active' ORDER BY importance DESC, created_at ASC`,
      )
      .all(scope) as unknown as RawEntity[];
    return rows.map(mapEntity);
  }

  listEntitiesWithCounts(
    scope: MemoryScope,
    status: 'active' | 'merged' = 'active',
  ): EntityWithCounts[] {
    const rows = this.sql
      .prepare(
        `SELECT e.id, e.scope, e.kind, e.canonical_name AS canonicalName,
                e.aliases_json AS aliasesJson, e.importance, e.sensitivity,
                e.status, e.merged_into AS mergedInto,
                t.canonical_name AS mergedIntoName,
                (SELECT COUNT(*) FROM mem_entity_links l
                  WHERE l.entity_a = e.id OR l.entity_b = e.id) AS linkCount,
                e.created_at AS createdAt, e.updated_at AS updatedAt,
                COUNT(DISTINCT c.id) AS claimCount
         FROM mem_entities e
         LEFT JOIN mem_entities t ON t.id = e.merged_into
         LEFT JOIN mem_claims c
           ON c.status = 'active' AND c.sensitivity <> 'secret'
          AND (c.entity_id = e.id OR c.object_entity_id = e.id)
         WHERE e.scope = ? AND e.status = ? AND e.sensitivity <> 'secret'
         GROUP BY e.id
         ORDER BY e.importance DESC, e.canonical_name COLLATE NOCASE ASC`,
      )
      .all(scope, status) as unknown as Array<
      RawEntity & { claimCount: number; mergedIntoName: string | null; linkCount: number }
    >;
    return rows.map((row) => ({
      ...mapEntity(row),
      claimCount: Number(row.claimCount),
      mergedIntoName: row.mergedIntoName ?? null,
      linkCount: Number(row.linkCount ?? 0),
    }));
  }

  countEntityClaims(id: string): number {
    const row = this.sql
      .prepare(
        `SELECT COUNT(DISTINCT id) AS count FROM mem_claims
         WHERE status = 'active' AND sensitivity <> 'secret'
           AND (entity_id = ? OR object_entity_id = ?)`,
      )
      .get(id, id) as { count: number } | undefined;
    return Number(row?.count ?? 0);
  }

  listEntityLinks(scope: MemoryScope): MemoryEntityLinkPair[] {
    const rows = this.sql
      .prepare(
        `SELECT l.entity_a AS aId, l.entity_b AS bId, l.relation,
                l.created_by AS createdBy, l.created_at AS createdAt
         FROM mem_entity_links l
         JOIN mem_entities a ON a.id = l.entity_a
         JOIN mem_entities b ON b.id = l.entity_b
         WHERE (a.scope = ? OR b.scope = ?)
           AND a.sensitivity <> 'secret' AND b.sensitivity <> 'secret'
         ORDER BY l.created_at DESC`,
      )
      .all(scope, scope) as Array<{
      aId: string;
      bId: string;
      relation: string;
      createdBy: string;
      createdAt: number;
    }>;
    const out: MemoryEntityLinkPair[] = [];
    for (const row of rows) {
      const a = this.getEntity(row.aId);
      const b = this.getEntity(row.bId);
      if (!a || !b) continue;
      out.push({
        id: `${row.aId}:${row.bId}`,
        a,
        b,
        relation: row.relation,
        createdBy: row.createdBy,
        createdAt: row.createdAt,
      });
    }
    return out;
  }

  createEntityLink(aId: string, bId: string, createdBy: string): MemoryEntityLinkPair {
    const a = this.getEntity(aId);
    const b = this.getEntity(bId);
    if (
      !a ||
      !b ||
      a.id === b.id ||
      a.scope === b.scope ||
      a.kind !== b.kind ||
      a.sensitivity === 'secret' ||
      b.sensitivity === 'secret'
    ) {
      throw new LinkOperationError('link_not_allowed');
    }
    const relation = entityRelation(a.kind);
    this.linkEntities(a.id, b.id, relation, createdBy);
    const [first, second] = a.id < b.id ? [a.id, b.id] : [b.id, a.id];
    this.root.sources.recordOp({
      batchKey: `link-entity:${first}:${second}`,
      opIndex: 0,
      op: 'link_entity',
      targetType: 'entity',
      targetId: b.id,
      payload: { a: a.id, b: b.id, relation, createdBy },
    });
    return { id: `${first}:${second}`, a, b, relation, createdBy, createdAt: Date.now() };
  }

  /** Links are non-destructive; merge links are owned by the unmerge trail. */
  deleteEntityLink(aId: string, bId: string): boolean {
    const a = this.getEntity(aId);
    const b = this.getEntity(bId);
    if (!a || !b) return false;
    const [first, second] = a.id < b.id ? [a.id, b.id] : [b.id, a.id];
    const row = this.sql
      .prepare(`SELECT relation FROM mem_entity_links WHERE entity_a = ? AND entity_b = ?`)
      .get(first, second) as { relation: string } | undefined;
    if (!row) return false;
    if (row.relation === 'merged') throw new LinkOperationError('link_merge_locked');
    this.sql
      .prepare(`DELETE FROM mem_entity_links WHERE entity_a = ? AND entity_b = ?`)
      .run(first, second);
    this.root.sources.recordOp({
      batchKey: `unlink-entity:${first}:${second}`,
      opIndex: 0,
      op: 'unlink_entity',
      targetType: 'entity',
      targetId: second,
      payload: { a: first, b: second },
    });
    return true;
  }

  /**
   * Personal family (user + life) may auto-link identical canonical names.
   * Dev workspaces never call this; links move no data.
   */
  autoLinkPersonalEntity(entity: MemoryEntity, personalScopes: readonly MemoryScope[]): void {
    if (!personalScopes.includes(entity.scope)) return;
    if (entity.sensitivity === 'secret') return;
    const relation = entityRelation(entity.kind);
    for (const peerScope of personalScopes) {
      if (peerScope === entity.scope) continue;
      const rows = this.sql
        .prepare(
          `SELECT ${ENTITY_COLUMNS} FROM mem_entities
           WHERE scope = ? AND kind = ? AND status = 'active' AND sensitivity <> 'secret'
             AND canonical_name = ?`,
        )
        .all(peerScope, entity.kind, entity.canonicalName) as unknown as RawEntity[];
      for (const raw of rows) {
        const other = mapEntity(raw);
        if (other.id === entity.id) continue;
        this.linkEntities(other.id, entity.id, relation, 'auto');
        const [first, second] =
          other.id < entity.id ? [other.id, entity.id] : [entity.id, other.id];
        this.root.sources.recordOp({
          batchKey: `link-entity:${first}:${second}`,
          opIndex: 0,
          op: 'link_entity',
          targetType: 'entity',
          targetId: entity.id,
          payload: { a: other.id, b: entity.id, relation, createdBy: 'auto' },
        });
      }
    }
  }

  /** Cross-scope / cross-family identity link; ordered to satisfy the CHECK. */
  linkEntities(a: string, b: string, relation: string, createdBy: string): void {
    if (a === b) return;
    const [first, second] = a < b ? [a, b] : [b, a];
    this.sql
      .prepare(
        `INSERT OR IGNORE INTO mem_entity_links (entity_a, entity_b, relation, created_by, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(first, second, relation, createdBy, Date.now());
  }

  /** Explicit merge with rollback trail: aliases + claims move, source is marked. */
  mergeEntities(sourceId: string, targetId: string, createdBy: string): MemoryEntity | undefined {
    if (sourceId === targetId) return this.getEntity(targetId);
    const source = this.getEntity(sourceId);
    const target = this.getEntity(targetId);
    if (!source || !target) return undefined;
    const now = Date.now();
    const movedEntityClaims = (
      this.sql.prepare(`SELECT id FROM mem_claims WHERE entity_id = ?`).all(sourceId) as Array<{
        id: string;
      }>
    ).map((row) => row.id);
    const movedObjectClaims = (
      this.sql.prepare(`SELECT id FROM mem_claims WHERE object_entity_id = ?`).all(sourceId) as Array<{
        id: string;
      }>
    ).map((row) => row.id);
    const [linkFirst, linkSecond] = sourceId < targetId ? [sourceId, targetId] : [targetId, sourceId];
    const linkExisted =
      this.sql
        .prepare(`SELECT 1 AS present FROM mem_entity_links WHERE entity_a = ? AND entity_b = ?`)
        .get(linkFirst, linkSecond) !== undefined;
    this.sql.exec('BEGIN');
    try {
      this.sql
        .prepare(`UPDATE mem_claims SET entity_id = ? WHERE entity_id = ?`)
        .run(targetId, sourceId);
      this.sql
        .prepare(`UPDATE mem_claims SET object_entity_id = ? WHERE object_entity_id = ?`)
        .run(targetId, sourceId);
      const aliases = new Set([
        target.canonicalName,
        ...target.aliases,
        source.canonicalName,
        ...source.aliases,
      ]);
      aliases.delete(target.canonicalName);
      this.sql
        .prepare(`UPDATE mem_entities SET aliases_json = ?, updated_at = ? WHERE id = ?`)
        .run(JSON.stringify([...aliases]), now, targetId);
      this.sql
        .prepare(
          `UPDATE mem_entities SET status = 'merged', merged_into = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(targetId, now, sourceId);
      this.linkEntities(sourceId, targetId, 'merged', createdBy);
      this.root.sources.recordOp({
        batchKey: `merge-entity:${sourceId}:${targetId}`,
        opIndex: 0,
        op: 'merge_entity',
        targetType: 'entity',
        targetId,
        payload: {
          merged: sourceId,
          createdBy,
          scope: source.scope,
          kind: source.kind,
          source: { canonicalName: source.canonicalName, aliases: source.aliases },
          movedClaims: { entityIds: movedEntityClaims, objectEntityIds: movedObjectClaims },
          targetAliasesBefore: target.aliases,
          linkCreated: !linkExisted,
          at: now,
        },
      });
      this.sql.exec('COMMIT');
    } catch (err) {
      this.sql.exec('ROLLBACK');
      throw err;
    }
    return this.getEntity(targetId);
  }

  /** Reverses one explicit merge using the mem_ops trail written by mergeEntities. */
  unmergeEntities(sourceId: string, createdBy: string): MemoryEntity {
    const source = this.getEntity(sourceId);
    if (!source || source.status !== 'merged' || !source.mergedInto) {
      throw new EntityOperationError('source_not_merged');
    }
    const targetId = source.mergedInto;
    const target = this.getEntity(targetId);
    if (!target || target.status !== 'active') {
      throw new EntityOperationError('target_inactive');
    }
    const opRow = this.sql
      .prepare(
        `SELECT payload_json AS payload FROM mem_ops
         WHERE batch_key = ? AND op = 'merge_entity'`,
      )
      .get(`merge-entity:${sourceId}:${targetId}`) as { payload: string } | undefined;
    if (!opRow) throw new EntityOperationError('merge_trace_missing');
    let payload: MergeEntityPayload;
    try {
      payload = JSON.parse(opRow.payload) as MergeEntityPayload;
    } catch {
      throw new EntityOperationError('merge_trace_missing');
    }
    const entityIds = Array.isArray(payload.movedClaims?.entityIds)
      ? payload.movedClaims.entityIds
      : [];
    const objectEntityIds = Array.isArray(payload.movedClaims?.objectEntityIds)
      ? payload.movedClaims.objectEntityIds
      : [];
    const conflict = this.sql
      .prepare(
        `SELECT 1 AS present FROM mem_entities
         WHERE scope = ? AND kind = ? AND canonical_name = ? AND status = 'active' AND id <> ?`,
      )
      .get(source.scope, source.kind, source.canonicalName, sourceId);
    if (conflict) throw new EntityOperationError('entity_name_conflict');

    const now = Date.now();
    this.sql.exec('BEGIN');
    try {
      const restoreEntity = this.sql.prepare(
        `UPDATE mem_claims SET entity_id = ? WHERE id = ? AND entity_id = ?`,
      );
      for (const id of entityIds) restoreEntity.run(sourceId, id, targetId);
      const restoreObject = this.sql.prepare(
        `UPDATE mem_claims SET object_entity_id = ? WHERE id = ? AND object_entity_id = ?`,
      );
      for (const id of objectEntityIds) restoreObject.run(sourceId, id, targetId);

      const targetAliases = Array.isArray(payload.targetAliasesBefore)
        ? payload.targetAliasesBefore.filter((alias) => alias !== target.canonicalName)
        : target.aliases.filter(
            (alias) =>
              alias !== target.canonicalName &&
              alias !== source.canonicalName &&
              !source.aliases.includes(alias),
          );
      this.sql
        .prepare(`UPDATE mem_entities SET aliases_json = ?, updated_at = ? WHERE id = ?`)
        .run(JSON.stringify(targetAliases), now, targetId);
      this.sql
        .prepare(
          `UPDATE mem_entities SET status = 'active', merged_into = NULL, updated_at = ?
           WHERE id = ?`,
        )
        .run(now, sourceId);
      if (payload.linkCreated === true) {
        const [first, second] =
          sourceId < targetId ? [sourceId, targetId] : [targetId, sourceId];
        this.sql
          .prepare(`DELETE FROM mem_entity_links WHERE entity_a = ? AND entity_b = ?`)
          .run(first, second);
      }
      this.root.sources.recordOp({
        batchKey: `unmerge-entity:${sourceId}:${targetId}`,
        opIndex: 0,
        op: 'unmerge_entity',
        targetType: 'entity',
        targetId,
        payload: { restored: sourceId, createdBy, entityIds, objectEntityIds, at: now },
      });
      this.sql.exec('COMMIT');
    } catch (err) {
      this.sql.exec('ROLLBACK');
      if ((err as { code?: string }).code === 'ERR_SQLITE_ERROR') {
        throw new EntityOperationError('entity_name_conflict');
      }
      throw err;
    }
    return this.getEntity(sourceId)!;
  }

  /** Unresolved conflict pairs recorded by `resolveClaimConflicts`. */
  listDisputes(scope: MemoryScope): MemoryDisputePair[] {
    const rows = this.sql
      .prepare(
        `SELECT target_id AS newId, payload_json AS payload
         FROM mem_ops WHERE op = 'dispute' ORDER BY created_at DESC`,
      )
      .all() as Array<{ newId: string; payload: string }>;
    const seen = new Set<string>();
    const out: MemoryDisputePair[] = [];
    for (const row of rows) {
      let oldId: string | undefined;
      try {
        oldId = (JSON.parse(row.payload) as { supersedes?: string }).supersedes;
      } catch {
        continue;
      }
      if (!oldId) continue;
      const key = `${row.newId}:${oldId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const newClaim = this.root.claims.getClaim(row.newId);
      const oldClaim = this.root.claims.getClaim(oldId);
      if (!newClaim || !oldClaim) continue;
      if (newClaim.scope !== scope || oldClaim.scope !== scope) continue;
      if (newClaim.status !== 'disputed' && oldClaim.status !== 'disputed') continue;
      out.push({ id: key, scope, predicate: newClaim.predicate, newClaim, oldClaim });
    }
    return out;
  }

  /** Explicit user decision: keep one side, retire the other. */
  resolveDispute(
    newId: string,
    oldId: string,
    keep: 'new' | 'old',
    createdBy: string,
  ): MemoryDisputePair {
    const newClaim = this.root.claims.getClaim(newId);
    const oldClaim = this.root.claims.getClaim(oldId);
    if (
      !newClaim ||
      !oldClaim ||
      newClaim.scope !== oldClaim.scope ||
      newClaim.sensitivity === 'secret' ||
      oldClaim.sensitivity === 'secret'
    ) {
      throw new DisputeOperationError('dispute_not_found');
    }
    if (newClaim.status !== 'disputed' && oldClaim.status !== 'disputed') {
      throw new DisputeOperationError('dispute_resolved');
    }
    const now = Date.now();
    this.sql.exec('BEGIN');
    try {
      if (keep === 'new') {
        this.sql
          .prepare(
            `UPDATE mem_claims SET status = 'active', authority = 'user_confirmed',
               confidence = 1, superseded_by = NULL, updated_at = ? WHERE id = ?`,
          )
          .run(now, newId);
        this.sql
          .prepare(
            `UPDATE mem_claims SET status = 'superseded', superseded_by = ?, valid_to = ?,
               updated_at = ? WHERE id = ?`,
          )
          .run(newId, newClaim.validFrom ?? now, now, oldId);
      } else {
        this.sql
          .prepare(
            `UPDATE mem_claims SET status = 'active', authority = 'user_confirmed',
               confidence = 1, superseded_by = NULL, updated_at = ? WHERE id = ?`,
          )
          .run(now, oldId);
        this.sql
          .prepare(
            `UPDATE mem_claims SET status = 'archived', superseded_by = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(oldId, now, newId);
      }
      this.root.sources.recordOp({
        batchKey: `resolve-dispute:${newId}:${oldId}`,
        opIndex: 0,
        op: 'resolve_dispute',
        targetType: 'claim',
        targetId: newId,
        payload: { keep, createdBy, at: now },
      });
      this.sql.exec('COMMIT');
    } catch (err) {
      this.sql.exec('ROLLBACK');
      throw err;
    }
    return {
      id: `${newId}:${oldId}`,
      scope: newClaim.scope,
      predicate: newClaim.predicate,
      newClaim: this.root.claims.getClaim(newId)!,
      oldClaim: this.root.claims.getClaim(oldId)!,
    };
  }
}
