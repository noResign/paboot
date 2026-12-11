import { DatabaseSync } from 'node:sqlite';
import type { MemoryClaim, MemoryScope, MemorySource } from '../types.js';
import { SOURCE_COLUMNS, CLAIM_COLUMNS, type MemorySearchHit, type SearchMemoryInput } from './shared.js';
import {
  type RawSearchRow,
  dedupeHits,
  codepointLength,
  escapeLike,
  countOccurrences,
  type RawClaim,
  mapClaim,
} from './mappers.js';
import type { MemoryStore } from '../store/index.js';

/** Search index maintenance and FTS / LIKE search (D31). */
export class MemorySearchRepo {
  constructor(private readonly root: MemoryStore) {}

  private get sql(): DatabaseSync {
    return this.root.sql;
  }

  /**
   * D31 ladder: FTS (>= 3 codepoints) -> LIKE substring -> OR over terms.
   * The trigram tokeniser gives substring semantics for CJK; 1-2 character
   * queries must bypass it because FTS5 rejects short phrases.
   */
  searchMemory(input: SearchMemoryInput): MemorySearchHit[] {
    const query = input.query.trim();
    const scopes = [...new Set(input.scopes)];
    if (query === '' || scopes.length === 0) return [];
    const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
    const placeholders = scopes.map(() => '?').join(',');

    if (codepointLength(query) >= 3) {
      const hits = this.searchFts(query, scopes, placeholders, limit);
      if (hits.length > 0) return hits;
    }
    const substring = this.searchLike(query, scopes, placeholders, limit);
    if (substring.length > 0) return substring;

    const terms = query.split(/\s+/).filter(Boolean);
    if (terms.length <= 1) return [];
    return this.searchTerms(terms, scopes, placeholders, limit);
  }

  private searchFts(
    query: string,
    scopes: readonly MemoryScope[],
    placeholders: string,
    limit: number,
  ): MemorySearchHit[] {
    try {
      const phrase = `"${query.replace(/"/g, '""')}"`;
      const rows = this.sql
        .prepare(
          `SELECT scope, end_id AS endId, kind, ref_id AS refId, authority,
                  document_id AS documentId, chunk_no AS chunkNo, text,
                  bm25(mem_search) AS rank
           FROM mem_search
           WHERE mem_search MATCH ? AND scope IN (${placeholders})
           ORDER BY rank LIMIT ?`,
        )
        .all(phrase, ...scopes, limit * 3) as unknown as RawSearchRow[];
      return dedupeHits(
        rows.map((row) => ({
          ...row,
          score: -Number(row.rank ?? 0),
        })),
      ).slice(0, limit);
    } catch {
      return [];
    }
  }

  private searchLike(
    query: string,
    scopes: readonly MemoryScope[],
    placeholders: string,
    limit: number,
  ): MemorySearchHit[] {
    const pattern = `%${escapeLike(query)}%`;
    const rows = this.sql
      .prepare(
        `SELECT scope, end_id AS endId, kind, ref_id AS refId, authority,
                document_id AS documentId, chunk_no AS chunkNo, text
         FROM mem_search
         WHERE text LIKE ? ESCAPE '\\' AND scope IN (${placeholders})
         ORDER BY rowid DESC LIMIT ?`,
      )
      .all(pattern, ...scopes, limit) as unknown as RawSearchRow[];
    return rows.map((row) => ({ ...row, score: 1 }));
  }

  private searchTerms(
    terms: readonly string[],
    scopes: readonly MemoryScope[],
    placeholders: string,
    limit: number,
  ): MemorySearchHit[] {
    const conditions = terms.map(() => `text LIKE ? ESCAPE '\\'`).join(' OR ');
    const patterns = terms.map((term) => `%${escapeLike(term)}%`);
    const rows = this.sql
      .prepare(
        `SELECT scope, end_id AS endId, kind, ref_id AS refId, authority,
                document_id AS documentId, chunk_no AS chunkNo, text
         FROM mem_search
         WHERE (${conditions}) AND scope IN (${placeholders})
         ORDER BY rowid DESC LIMIT ?`,
      )
      .all(...patterns, ...scopes, limit * 5) as unknown as RawSearchRow[];
    const scored = rows.map((row) => {
      const haystack = row.text.toLowerCase();
      const hits = terms.reduce(
        (total, term) => total + countOccurrences(haystack, term.toLowerCase()),
        0,
      );
      return { ...row, score: hits };
    });
    scored.sort((a, b) => b.score - a.score);
    return dedupeHits(scored).slice(0, limit);
  }

  indexSearch(input: {
    scope: MemoryScope;
    endId: string | null;
    kind: string;
    refId: string;
    authority: string | null;
    documentId?: string | null;
    chunkNo?: number | null;
    text: string;
  }): void {
    // Documents insert one row per chunk; the caller clears the whole document
    // before inserting, so deleting by ref_id here would drop earlier chunks.
    if (input.kind !== 'document') {
      this.sql
        .prepare(`DELETE FROM mem_search WHERE kind = ? AND ref_id = ?`)
        .run(input.kind, input.refId);
    }
    if (input.text.trim() === '') return;
    this.sql
      .prepare(
        `INSERT INTO mem_search
           (scope, end_id, kind, ref_id, document_id, chunk_no, authority, text)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.scope,
        input.endId,
        input.kind,
        input.refId,
        input.documentId ?? null,
        input.chunkNo ?? null,
        input.authority,
        input.text,
      );
  }

  refreshClaimIndex(claim: MemoryClaim): void {
    if (claim.sensitivity === 'secret') {
      this.sql.prepare(`DELETE FROM mem_search WHERE kind = 'claim' AND ref_id = ?`).run(claim.id);
      return;
    }
    this.indexSearch({
      scope: claim.scope,
      endId: claim.endId,
      kind: 'claim',
      refId: claim.id,
      authority: claim.authority,
      text: `${claim.predicate} ${claim.objectText ?? ''} ${claim.summary}`.trim(),
    });
  }

  /** One-time upgrade for databases written before mem_search existed. */
  backfillSearchIndex(): void {
    const row = this.sql.prepare(`SELECT COUNT(*) AS n FROM mem_search`).get() as { n: number };
    if (Number(row.n) > 0) return;
    const claims = this.sql
      .prepare(`SELECT ${CLAIM_COLUMNS} FROM mem_claims WHERE sensitivity <> 'secret'`)
      .all() as unknown as RawClaim[];
    for (const claim of claims) this.refreshClaimIndex(mapClaim(claim));
    const sources = this.sql
      .prepare(`SELECT ${SOURCE_COLUMNS} FROM mem_sources WHERE sensitivity <> 'secret'`)
      .all() as unknown as MemorySource[];
    for (const source of sources) {
      this.indexSearch({
        scope: source.scope,
        endId: source.endId,
        kind: 'source',
        refId: source.id,
        authority: null,
        text: source.content,
      });
    }
  }
}
