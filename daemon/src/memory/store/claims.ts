import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { claimDedupKey } from '../extract.js';
import type { CreateClaimInput, ClaimEvidenceInput, MemoryClaim, MemoryScope } from '../types.js';
import {
  CLAIM_COLUMNS,
  FUNCTIONAL_PREDICATES,
  CAPTURE_ORDER_PREDICATES,
  TIER1_MIN_CORPUS,
  TIER1_THRESHOLD,
  TIER1_POSTING_LIMIT,
  type ClaimDuplicateRow,
} from './shared.js';
import { type RawClaim, mapClaim, normalizeObject, tokenizeForDedup } from './mappers.js';
import type { MemoryStore } from '../store/index.js';

/** Claims: insert / dedup / conflicts, duplicates review, promotion, correction and feedback. */
export class MemoryClaimRepo {
  constructor(private readonly root: MemoryStore) {}

  private get sql(): DatabaseSync {
    return this.root.sql;
  }

  insertClaim(input: CreateClaimInput, evidence: readonly ClaimEvidenceInput[] = []): MemoryClaim {
    // Tier-0: an exact dedup key merges into the existing row instead of
    // creating a second claim. The unique-ish check stays in application code
    // because dedup_key is nullable and the index is not UNIQUE.
    const existing =
      (input.dedupKey ? this.findClaimByDedup(input) : undefined) ??
      this.findExactClaim(input);
    if (existing) {
      this.attachEvidence(existing.id, evidence);
      // Tier-0 never downgrades authority: a user-confirmed repeat promotes the
      // existing derived row, while a derived repeat leaves it confirmed.
      if (input.authority === 'user_confirmed' && existing.authority !== 'user_confirmed') {
        this.sql
          .prepare(
            `UPDATE mem_claims
             SET authority = 'user_confirmed', confidence = 1.0,
                 summary = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(input.summary, Date.now(), existing.id);
      }
      this.root.sources.recordOp({
        batchKey: `dedup:${existing.id}:${evidence.map((item) => item.sourceId).join(',')}`,
        opIndex: 0,
        op: 'merge',
        targetType: 'claim',
        targetId: existing.id,
        payload: { sourceIds: evidence.map((item) => item.sourceId) },
      });
      const refreshed = this.getClaim(existing.id) ?? existing;
      this.root.search.refreshClaimIndex(refreshed);
      return this.reinforceClaim(existing.id) ?? refreshed;
    }

    const id = input.id ?? randomUUID();
    const now = Date.now();
    this.sql.exec('BEGIN');
    try {
      this.sql
        .prepare(
          `INSERT OR IGNORE INTO mem_claims
             (id, scope, end_id, entity_id, predicate, object_text, object_entity_id,
              kind, summary, authority, share_class, promoted_from, valid_from,
              valid_to, time_precision, confidence, importance, reinforcement_dates,
              dedup_key, sensitivity, status, superseded_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.scope,
          input.endId ?? null,
          input.entityId ?? null,
          input.predicate,
          input.objectText ?? null,
          input.objectEntityId ?? null,
          input.kind,
          input.summary,
          input.authority ?? 'derived',
          input.shareClass ?? null,
          input.promotedFrom ?? null,
          input.validFrom ?? null,
          input.validTo ?? null,
          input.timePrecision ?? 'day',
          input.confidence,
          input.importance,
          JSON.stringify(input.reinforcementDates ?? []),
          input.dedupKey ?? null,
          input.sensitivity ?? 'normal',
          input.status ?? 'active',
          input.supersededBy ?? null,
          now,
          now,
        );
      this.attachEvidence(id, evidence);
      const claim = this.getClaim(id);
      if (!claim) throw new Error('failed to read back memory claim');
      this.root.search.refreshClaimIndex(claim);
      this.resolveClaimConflicts(claim);
      this.findTier1Duplicates(this.getClaim(id) ?? claim);
      this.sql.exec('COMMIT');
      return this.getClaim(id) ?? claim;
    } catch (err) {
      this.sql.exec('ROLLBACK');
      throw err;
    }
  }

  private attachEvidence(claimId: string, evidence: readonly ClaimEvidenceInput[]): void {
    for (const item of evidence) {
      this.sql
        .prepare(
          `INSERT OR IGNORE INTO mem_claim_evidence (claim_id, source_id, relation, quote)
           VALUES (?, ?, ?, ?)`,
        )
        .run(claimId, item.sourceId, item.relation ?? 'supports', item.quote ?? null);
    }
  }

  private findExactClaim(input: CreateClaimInput): MemoryClaim | undefined {
    if (!input.objectText || input.objectText.trim() === '') return undefined;
    const object = normalizeObject(input.objectText);
    const rows = this.sql
      .prepare(
        `SELECT ${CLAIM_COLUMNS} FROM mem_claims
         WHERE scope = ? AND COALESCE(end_id, '') = ? AND predicate = ?
           AND status = 'active'
         ORDER BY updated_at DESC LIMIT 50`,
      )
      .all(input.scope, input.endId ?? '', input.predicate) as unknown as RawClaim[];
    const match = rows
      .map(mapClaim)
      .find((claim) => claim.objectText !== null && normalizeObject(claim.objectText) === object);
    return match;
  }

  /** D34: append today once; FIFO 10; confidence is intentionally unchanged. */
  reinforceClaim(id: string): MemoryClaim | undefined {
    const claim = this.getClaim(id);
    if (!claim) return undefined;
    const today = new Date().toISOString().slice(0, 10);
    if (claim.reinforcementDates.includes(today)) return claim;
    const dates = [...claim.reinforcementDates, today].slice(-10);
    this.sql
      .prepare(`UPDATE mem_claims SET reinforcement_dates = ?, updated_at = ? WHERE id = ?`)
      .run(JSON.stringify(dates), Date.now(), id);
    return this.getClaim(id);
  }

  /**
   * Deterministic conflict handling for functional predicates (`focus`
   * included, D36). Multi-valued predicates (likes, plans, goals, relations)
   * may legitimately have several active objects, so they are left alone here.
   */
  private resolveClaimConflicts(claim: MemoryClaim): void {
    if (claim.status !== 'active') return;
    if (!FUNCTIONAL_PREDICATES.has(claim.predicate)) return;
    const candidates = this.sql
      .prepare(
        `SELECT ${CLAIM_COLUMNS} FROM mem_claims
         WHERE scope = ? AND COALESCE(end_id, '') = ? AND predicate = ?
           AND status = 'active' AND id <> ?
         ORDER BY updated_at DESC LIMIT 20`,
      )
      .all(claim.scope, claim.endId ?? '', claim.predicate, claim.id) as unknown as RawClaim[];

    for (const raw of candidates) {
      const old = mapClaim(raw);
      if (old.objectText === null || claim.objectText === null) continue;
      if (normalizeObject(old.objectText) === normalizeObject(claim.objectText)) continue;

      const newFrom = claim.validFrom;
      const oldFrom = old.validFrom;
      const oldTo = old.validTo;
      const newTo = claim.validTo;
      // Non-overlapping intervals are history, not a conflict.
      if (newFrom !== null && oldTo !== null && newFrom > oldTo) continue;
      if (newTo !== null && oldFrom !== null && newTo < oldFrom) continue;

      if (old.authority === 'user_confirmed') {
        this.updateClaim(claim.id, { status: 'disputed' });
        this.recordConflictOp('dispute', claim, old);
        return;
      }

      // Fallback for decision predicates (D36): when neither side carries a
      // date, capture order decides. Extraction does not always emit
      // `validFrom` and the prompt cannot force it, so without this `focus`
      // would accumulate contradictory active main lines.
      if (newFrom === null && oldFrom === null && CAPTURE_ORDER_PREDICATES.has(claim.predicate)) {
        this.updateClaim(old.id, {
          status: 'superseded',
          supersededBy: claim.id,
          validTo: claim.createdAt,
        });
        this.recordConflictOp('supersede', claim, old);
        // Keep going: a single-valued predicate must not stay with several
        // active values because an earlier contradicting row was left behind.
        continue;
      }

      if (newFrom !== null && (oldFrom === null || newFrom >= oldFrom)) {
        const sameStart = oldFrom !== null && newFrom === oldFrom;
        if (sameStart && Math.abs(claim.confidence - old.confidence) < 0.15) {
          this.updateClaim(claim.id, { status: 'disputed' });
          this.updateClaim(old.id, { status: 'disputed' });
          this.recordConflictOp('dispute', claim, old);
          return;
        }
        this.updateClaim(old.id, {
          status: 'superseded',
          supersededBy: claim.id,
          validTo: newFrom,
        });
        this.recordConflictOp('supersede', claim, old);
        continue;
      }
    }
  }

  private recordConflictOp(op: 'supersede' | 'dispute', claim: MemoryClaim, old: MemoryClaim): void {
    this.root.sources.recordOp({
      batchKey: `conflict:${claim.id}:${old.id}`,
      opIndex: 0,
      op,
      targetType: 'claim',
      targetId: claim.id,
      payload: { supersedes: old.id, object: claim.objectText, previous: old.objectText },
    });
  }

  /**
   * D33 Tier-1: IDF-weighted cosine over summary/object tokens, same scope +
   * predicate. Never auto-merges; high-IDF tokens in the symmetric difference
   * veto a candidate so `ffmpeg-7.1` vs `6.1` cannot collapse into one row.
   */
  private findTier1Duplicates(claim: MemoryClaim): void {
    if (claim.status !== 'active' || claim.sensitivity === 'secret') return;
    const rows = this.sql
      .prepare(
        `SELECT ${CLAIM_COLUMNS} FROM mem_claims
         WHERE scope = ? AND status = 'active' AND id <> ?
         ORDER BY updated_at DESC LIMIT 500`,
      )
      .all(claim.scope, claim.id) as unknown as RawClaim[];
    const corpus = rows.map(mapClaim);
    if (corpus.length + 1 < TIER1_MIN_CORPUS) return;

    const tokenCache = new Map<string, Set<string>>();
    const tokensOf = (row: MemoryClaim): Set<string> => {
      const cached = tokenCache.get(row.id);
      if (cached) return cached;
      const tokens = tokenizeForDedup(`${row.predicate} ${row.objectText ?? ''} ${row.summary}`);
      tokenCache.set(row.id, tokens);
      return tokens;
    };
    const claimTokens = tokenizeForDedup(
      `${claim.predicate} ${claim.objectText ?? ''} ${claim.summary}`,
    );
    if (claimTokens.size === 0) return;

    const df = new Map<string, number>();
    for (const row of corpus) {
      for (const token of tokensOf(row)) df.set(token, (df.get(token) ?? 0) + 1);
    }
    const total = corpus.length + 1;
    const idf = (token: string): number => Math.log((total + 1) / ((df.get(token) ?? 0) + 1)) + 1;
    const rareDf = Math.max(1, Math.floor(total * 0.05));
    const norm = (tokens: Set<string>): number => {
      let sum = 0;
      for (const token of tokens) sum += idf(token) ** 2;
      return Math.sqrt(sum) || 1;
    };
    const claimNorm = norm(claimTokens);

    const candidates = corpus
      .filter((row) => row.predicate === claim.predicate && row.sensitivity !== 'secret')
      .slice(0, TIER1_POSTING_LIMIT);
    for (const existing of candidates) {
      const tokens = tokensOf(existing);
      const intersection = [...claimTokens].filter((token) => tokens.has(token));
      if (intersection.length === 0) continue;
      let dot = 0;
      for (const token of intersection) dot += idf(token) ** 2;
      const score = dot / (claimNorm * norm(tokens));
      if (!Number.isFinite(score) || score < TIER1_THRESHOLD) continue;

      const symmetric = new Set<string>();
      for (const token of claimTokens) if (!tokens.has(token)) symmetric.add(token);
      for (const token of tokens) if (!claimTokens.has(token)) symmetric.add(token);
      // Natural-language bigrams are expected to differ; the veto targets
      // identifier-like tokens (ffmpeg-7.1 vs 6.1, rdlp-api vs rdlp-plugin).
      const rareVeto = [...symmetric].some(
        (token) => /[0-9._-]/.test(token) && (df.get(token) ?? 0) <= rareDf,
      );
      if (rareVeto) continue;

      this.sql
        .prepare(
          `INSERT OR IGNORE INTO mem_claim_duplicates
             (id, claim_id, duplicate_of, scope, method, score, status, created_at)
           VALUES (?, ?, ?, ?, 'tier1_cosine', ?, 'pending', ?)`,
        )
        .run(randomUUID(), claim.id, existing.id, claim.scope, score, Date.now());
    }
  }

  listClaimDuplicates(
    scope: MemoryScope,
    status = 'pending',
  ): ClaimDuplicateRow[] {
    return this.sql
      .prepare(
        `SELECT id, claim_id AS claimId, duplicate_of AS duplicateOf, scope, score,
                method, status
         FROM mem_claim_duplicates WHERE scope = ? AND status = ?
         ORDER BY score DESC`,
      )
      .all(scope, status) as unknown as ClaimDuplicateRow[];
  }

  getClaimDuplicate(id: string): ClaimDuplicateRow | undefined {
    return this.sql
      .prepare(
        `SELECT id, claim_id AS claimId, duplicate_of AS duplicateOf, scope, score,
                method, status
         FROM mem_claim_duplicates WHERE id = ?`,
      )
      .get(id) as unknown as ClaimDuplicateRow | undefined;
  }

  /**
   * Accept a Tier-1 candidate: move evidence to the surviving claim, reinforce
   * it, archive the duplicate, and mark the candidate merged. `user_confirmed`
   * always wins (the target is upgraded; it is never downgraded).
   */
  mergeClaimDuplicate(id: string, actor: string): MemoryClaim | undefined {
    const candidate = this.getClaimDuplicate(id);
    if (!candidate || candidate.status !== 'pending') return undefined;
    const source = this.getClaim(candidate.claimId);
    const target = this.getClaim(candidate.duplicateOf);
    if (!source || !target || source.id === target.id) return undefined;
    const now = Date.now();
    this.sql.exec('BEGIN');
    try {
      this.sql
        .prepare(
          `INSERT OR IGNORE INTO mem_claim_evidence (claim_id, source_id, relation, quote)
           SELECT ?, source_id, relation, quote FROM mem_claim_evidence WHERE claim_id = ?`,
        )
        .run(target.id, source.id);
      this.sql.prepare(`DELETE FROM mem_claim_evidence WHERE claim_id = ?`).run(source.id);
      if (source.authority === 'user_confirmed' && target.authority !== 'user_confirmed') {
        this.sql
          .prepare(
            `UPDATE mem_claims SET authority = 'user_confirmed', confidence = 1.0,
               updated_at = ? WHERE id = ?`,
          )
          .run(now, target.id);
      }
      this.sql
        .prepare(
          `UPDATE mem_claims SET status = 'archived', superseded_by = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(target.id, now, source.id);
      this.sql
        .prepare(`DELETE FROM mem_search WHERE kind = 'claim' AND ref_id = ?`)
        .run(source.id);
      this.sql
        .prepare(`UPDATE mem_claim_duplicates SET status = 'merged' WHERE id = ?`)
        .run(id);
      this.reinforceClaim(target.id);
      this.root.search.refreshClaimIndex(this.getClaim(target.id)!);
      this.root.sources.recordOp({
        batchKey: `merge-claim:${source.id}:${target.id}`,
        opIndex: 0,
        op: 'merge_claim',
        targetType: 'claim',
        targetId: target.id,
        payload: { merged: source.id, actor },
      });
      this.sql.exec('COMMIT');
    } catch (err) {
      this.sql.exec('ROLLBACK');
      throw err;
    }
    return this.getClaim(target.id);
  }

  setClaimDuplicateStatus(id: string, status: 'merged' | 'distinct' | 'dismissed'): boolean {
    const result = this.sql
      .prepare(`UPDATE mem_claim_duplicates SET status = ? WHERE id = ? AND status = 'pending'`)
      .run(status, id);
    return Number(result.changes) > 0;
  }

  /**
   * Promote a workspace claim to the user scope (life -> user). A new claim is
   * created with `promoted_from`; the source claim and the original evidence
   * stay untouched. Tier-0 still applies inside the user scope.
   */
  promoteClaim(
    id: string,
    shareClass: 'portable' | 'personal' | 'life_only' = 'portable',
  ): MemoryClaim | null {
    const source = this.getClaim(id);
    if (!source || source.scope === 'user' || source.sensitivity === 'secret') return null;
    const promoted = this.insertClaim(
      {
        scope: 'user',
        endId: null,
        entityId: source.entityId,
        predicate: source.predicate,
        objectText: source.objectText,
        objectEntityId: source.objectEntityId,
        kind: source.kind,
        summary: source.summary,
        authority: 'user_confirmed',
        shareClass,
        promotedFrom: source.id,
        validFrom: source.validFrom,
        validTo: source.validTo,
        timePrecision: source.timePrecision,
        confidence: source.confidence,
        importance: source.importance,
        dedupKey: source.dedupKey,
        sensitivity: source.sensitivity,
      },
      this.claimEvidence(source.id).map((item) => ({
        sourceId: item.sourceId,
        relation: item.relation as 'supports' | 'contradicts' | 'corrects',
        quote: item.quote,
      })),
    );
    this.root.sources.recordOp({
      batchKey: `promote:${source.id}`,
      opIndex: 0,
      op: 'promote',
      targetType: 'claim',
      targetId: promoted.id,
      payload: { from: source.id, shareClass },
    });
    return promoted;
  }

  getClaim(id: string): MemoryClaim | undefined {
    const row = this.sql.prepare(`SELECT ${CLAIM_COLUMNS} FROM mem_claims WHERE id = ?`).get(id) as
      | RawClaim
      | undefined;
    return row ? mapClaim(row) : undefined;
  }

  listClaims(scope: MemoryScope, status: string = 'active'): MemoryClaim[] {
    const rows = this.sql
      .prepare(
        `SELECT ${CLAIM_COLUMNS} FROM mem_claims
         WHERE scope = ? AND status = ? ORDER BY updated_at DESC`,
      )
      .all(scope, status) as unknown as RawClaim[];
    return rows.map(mapClaim);
  }

  updateClaim(
    id: string,
    patch: Partial<Pick<CreateClaimInput, 'summary' | 'objectText' | 'validTo' | 'confidence' | 'importance' | 'sensitivity' | 'status' | 'supersededBy'>>,
  ): MemoryClaim | undefined {
    const columns: string[] = [];
    const values: (string | number | null)[] = [];
    const mapping: Record<string, string> = {
      summary: 'summary',
      objectText: 'object_text',
      validTo: 'valid_to',
      confidence: 'confidence',
      importance: 'importance',
      sensitivity: 'sensitivity',
      status: 'status',
      supersededBy: 'superseded_by',
    };
    for (const [key, column] of Object.entries(mapping)) {
      if (key in patch) {
        columns.push(`${column} = ?`);
        values.push((patch as Record<string, string | number | null | undefined>)[key] ?? null);
      }
    }
    if (columns.length === 0) return this.getClaim(id);
    columns.push('updated_at = ?');
    values.push(Date.now(), id);
    this.sql.prepare(`UPDATE mem_claims SET ${columns.join(', ')} WHERE id = ?`).run(...values);
    const updated = this.getClaim(id);
    if (updated) this.root.search.refreshClaimIndex(updated);
    return updated;
  }

  /** User correction wins over extraction: authority + confidence are reset. */
  correctClaim(
    id: string,
    patch: { summary?: string; objectText?: string },
  ): MemoryClaim | undefined {
    const current = this.getClaim(id);
    if (!current) return undefined;
    const columns: string[] = [];
    const values: (string | number)[] = [];
    if (patch.summary !== undefined) {
      columns.push('summary = ?');
      values.push(patch.summary);
    }
    if (patch.objectText !== undefined) {
      columns.push('object_text = ?');
      values.push(patch.objectText);
      // The Tier-0 merge key describes the object value. Keeping the old key
      // after a user correction would let future extraction reinforce the
      // wrong value or create a duplicate for the corrected one.
      columns.push('dedup_key = ?');
      values.push(claimDedupKey(current.predicate, patch.objectText));
    }
    columns.push("authority = 'user_confirmed'", 'confidence = 1.0', 'updated_at = ?');
    values.push(Date.now(), id);
    this.sql.prepare(`UPDATE mem_claims SET ${columns.join(', ')} WHERE id = ?`).run(...values);
    const corrected = this.getClaim(id);
    if (corrected) this.root.search.refreshClaimIndex(corrected);
    return corrected;
  }

  /** Forget one claim: tombstone its evidence sources, then delete the row. */
  forgetClaim(id: string): boolean {
    const claim = this.getClaim(id);
    if (!claim) return false;
    const evidence = this.claimEvidence(id);
    for (const item of evidence) {
      const source = this.root.sources.getSource(item.sourceId);
      if (source) {
        this.root.sources.addTombstone({
          scope: claim.scope,
          endId: claim.endId,
          contentHash: source.contentHash,
          reason: 'forget',
        });
      }
    }
    this.sql.prepare(`DELETE FROM mem_claim_evidence WHERE claim_id = ?`).run(id);
    this.sql.prepare(`DELETE FROM mem_claims WHERE id = ?`).run(id);
    this.sql.prepare(`DELETE FROM mem_search WHERE kind = 'claim' AND ref_id = ?`).run(id);
    return true;
  }

  addFeedback(input: {
    targetType: string;
    targetId: string;
    action: string;
    note?: string | null;
    sessionId?: string | null;
  }): void {
    this.sql
      .prepare(
        `INSERT INTO mem_feedback (target_type, target_id, action, note, session_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.targetType,
        input.targetId,
        input.action,
        input.note ?? null,
        input.sessionId ?? null,
        Date.now(),
      );
  }

  /**
   * Feedback aggregates for ranking (D38). One grouped query instead of one
   * query per claim, so the brief stays a single pass over the store.
   */
  listFeedbackCounts(
    claimIds: readonly string[],
    sinceMs: number,
  ): Map<string, Record<string, number>> {
    const counts = new Map<string, Record<string, number>>();
    if (claimIds.length === 0) return counts;
    const placeholders = claimIds.map(() => '?').join(', ');
    const rows = this.sql
      .prepare(
        `SELECT target_id AS targetId, action, COUNT(*) AS count
           FROM mem_feedback
          WHERE target_type = 'claim' AND created_at >= ?
            AND target_id IN (${placeholders})
          GROUP BY target_id, action`,
      )
      .all(sinceMs, ...claimIds) as unknown as {
      targetId: string;
      action: string;
      count: number;
    }[];
    for (const row of rows) {
      const bucket = counts.get(row.targetId) ?? {};
      bucket[row.action] = Number(row.count);
      counts.set(row.targetId, bucket);
    }
    return counts;
  }

  claimEvidence(claimId: string): { sourceId: string; relation: string; quote: string | null }[] {
    return this.sql
      .prepare(`SELECT source_id AS sourceId, relation, quote FROM mem_claim_evidence WHERE claim_id = ?`)
      .all(claimId) as unknown as { sourceId: string; relation: string; quote: string | null }[];
  }

  /**
   * Claims whose evidence comes *only* from one session (D39). Used to keep a
   * run from re-injecting what was just distilled out of the very conversation
   * the runtime already holds. Claims reinforced by an earlier session are not
   * returned: that knowledge predates the current transcript.
   *
   * Claims with no evidence rows are not returned either — nothing attributes
   * them to the session, so excluding them would be a guess.
   */
  claimsOnlyFromSession(claimIds: readonly string[], sessionId: string): Set<string> {
    const only = new Set<string>();
    if (claimIds.length === 0 || sessionId === '') return only;
    const placeholders = claimIds.map(() => '?').join(', ');
    const rows = this.sql
      .prepare(
        `SELECT e.claim_id AS claimId,
                COUNT(DISTINCT COALESCE(s.session_id, '')) AS sessionCount,
                MAX(COALESCE(s.session_id, '')) AS lastSession
           FROM mem_claim_evidence e
           JOIN mem_sources s ON s.id = e.source_id
          WHERE e.claim_id IN (${placeholders})
          GROUP BY e.claim_id`,
      )
      .all(...claimIds) as unknown as {
      claimId: string;
      sessionCount: number;
      lastSession: string;
    }[];
    for (const row of rows) {
      if (Number(row.sessionCount) === 1 && row.lastSession === sessionId) only.add(row.claimId);
    }
    return only;
  }

  private findClaimByDedup(input: CreateClaimInput): MemoryClaim | undefined {
    if (!input.dedupKey) return undefined;
    const row = this.sql
      .prepare(
        `SELECT ${CLAIM_COLUMNS} FROM mem_claims
         WHERE scope = ? AND COALESCE(end_id, '') = ? AND dedup_key = ? AND status = 'active'
         ORDER BY (authority = 'user_confirmed') DESC, updated_at DESC
         LIMIT 1`,
      )
      .get(input.scope, input.endId ?? '', input.dedupKey) as unknown as RawClaim | undefined;
    return row ? mapClaim(row) : undefined;
  }
}
