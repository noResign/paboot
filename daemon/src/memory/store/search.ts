import { DatabaseSync } from 'node:sqlite';
import type { MemoryEpisode, MemoryItem, MemoryScope } from '../types.js';
import { type MemorySearchHit, type SearchMemoryInput } from './shared.js';
import {
  type RawSearchRow,
  dedupeHits,
  codepointLength,
  escapeLike,
  countOccurrences,
} from './mappers.js';
import type { MemoryStore } from '../store/index.js';

/** Unified FTS5 trigram + term/keyword search for Memory v2. */
export class MemorySearchRepo {
  constructor(private readonly root: MemoryStore) {}

  private get sql(): DatabaseSync {
    return this.root.sql;
  }

  /**
   * Retrieval ladder:
   *  1. Exact phrase FTS (>= 3 codepoints)
   *  2. Multi-term FTS OR / LIKE term scoring (essential for keyword/alias expansion
   *     and multi-word queries where the full query is not a literal substring)
   *  3. Short 1-2 char LIKE fallback
   */
  searchMemory(input: SearchMemoryInput): MemorySearchHit[] {
    const query = input.query.trim();
    const scopes = [...new Set(input.scopes)];
    if (query === '' || scopes.length === 0) return [];
    const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
    const placeholders = scopes.map(() => '?').join(',');
    const terms = query.split(/\s+/).filter(Boolean);

    const merged: RawSearchRow[] = [];

    if (terms.length === 1 && codepointLength(query) >= 3) {
      merged.push(...this.searchFtsPhrase(query, scopes, placeholders, limit));
    }
    if (merged.length < limit && terms.length === 1) {
      merged.push(...this.searchLike(query, scopes, placeholders, limit));
    }
    if (terms.length > 1) {
      merged.push(...this.searchFtsOr(terms, scopes, placeholders, limit));
      if (merged.length < limit) {
        merged.push(...this.searchTermsLike(terms, scopes, placeholders, limit));
      }
    }

    const hits = dedupeHits(merged);
    if (!input.category) return hits.slice(0, limit);

    return hits
      .filter((hit) => {
        if (hit.kind !== 'item') return false;
        const item = this.root.items.getItem(hit.refId);
        return item?.category === input.category;
      })
      .slice(0, limit);
  }

  private searchFtsPhrase(
    query: string,
    scopes: readonly MemoryScope[],
    placeholders: string,
    limit: number,
  ): RawSearchRow[] {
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
      return rows.map((row) => ({
        ...row,
        score: Math.max(0.1, -Number(row.rank ?? 0)),
      }));
    } catch {
      return [];
    }
  }

  private searchFtsOr(
    terms: readonly string[],
    scopes: readonly MemoryScope[],
    placeholders: string,
    limit: number,
  ): RawSearchRow[] {
    const ftsTerms = terms.filter((term) => codepointLength(term) >= 3);
    if (ftsTerms.length === 0) return [];
    try {
      const expr = ftsTerms.map((term) => `"${term.replace(/"/g, '""')}"`).join(' OR ');
      const rows = this.sql
        .prepare(
          `SELECT scope, end_id AS endId, kind, ref_id AS refId, authority,
                  document_id AS documentId, chunk_no AS chunkNo, text,
                  bm25(mem_search) AS rank
           FROM mem_search
           WHERE mem_search MATCH ? AND scope IN (${placeholders})
           ORDER BY rank LIMIT ?`,
        )
        .all(expr, ...scopes, limit * 4) as unknown as RawSearchRow[];
      return rows.map((row) => ({
        ...row,
        score: Math.max(0.1, -Number(row.rank ?? 0)),
      }));
    } catch {
      return [];
    }
  }

  private searchLike(
    query: string,
    scopes: readonly MemoryScope[],
    placeholders: string,
    limit: number,
  ): RawSearchRow[] {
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

  private searchTermsLike(
    terms: readonly string[],
    scopes: readonly MemoryScope[],
    placeholders: string,
    limit: number,
  ): RawSearchRow[] {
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
        (total, term) =>
          total +
          countOccurrences(haystack, term.toLowerCase()) * (codepointLength(term) >= 3 ? 2 : 1),
        0,
      );
      return { ...row, score: hits };
    });
    scored.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    return scored;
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

  removeSearch(kind: string, refId: string): void {
    this.sql.prepare(`DELETE FROM mem_search WHERE kind = ? AND ref_id = ?`).run(kind, refId);
  }

  refreshItemIndex(item: MemoryItem): void {
    if (item.status !== 'active') {
      this.removeSearch('item', item.id);
      return;
    }
    this.indexSearch({
      scope: item.scope,
      endId: item.endId,
      kind: 'item',
      refId: item.id,
      authority: item.authority,
      text: [item.category, item.topicKey, item.content, item.keywords.join(' ')]
        .filter(Boolean)
        .join(' '),
    });
  }

  refreshEpisodeIndex(episode: MemoryEpisode): void {
    this.indexSearch({
      scope: episode.scope,
      endId: episode.endId,
      kind: 'episode',
      refId: episode.id,
      authority: null,
      text: [episode.title, episode.summary, episode.outcomes.join(' '), episode.handoff]
        .filter(Boolean)
        .join('\n'),
    });
  }
}
