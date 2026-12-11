import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { MemoryDocument, MemoryScope, UpsertDocumentInput } from '../types.js';
import { DOCUMENT_COLUMNS } from './shared.js';
import { type RawDocument, mapDocument, chunkDocument, hashContent } from './mappers.js';
import type { MemoryStore } from '../store/index.js';

/** Knowledge mirror documents and their chunks (K2). */
export class MemoryDocumentRepo {
  constructor(private readonly root: MemoryStore) {}

  private get sql(): DatabaseSync {
    return this.root.sql;
  }

  /**
   * Mirror a knowledge document. The file remains the source of truth; this
   * row and its chunks are only the search index. Chunks are rebuilt when the
   * body hash, title, summary or authority changes.
   */
  upsertDocument(input: UpsertDocumentInput & { body: string }): boolean {
    const existing = this.getDocument(input.id);
    const chunks = chunkDocument(input.body, input.title, input.summary);
    const changed =
      !existing ||
      existing.contentHash !== input.contentHash ||
      existing.title !== input.title ||
      existing.summary !== input.summary ||
      existing.authority !== input.authority;

    this.sql
      .prepare(
        `INSERT INTO mem_documents
           (id, scope, end_id, kind, title, summary, tags_json, path, origin, authority,
            weight, review_status, extractable, sensitivity, content_hash, last_edited_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           scope = excluded.scope, end_id = excluded.end_id, kind = excluded.kind,
           title = excluded.title, summary = excluded.summary, tags_json = excluded.tags_json,
           path = excluded.path, origin = excluded.origin, authority = excluded.authority,
           weight = excluded.weight, review_status = excluded.review_status,
           extractable = excluded.extractable, sensitivity = excluded.sensitivity,
           content_hash = excluded.content_hash, last_edited_by = excluded.last_edited_by,
           updated_at = excluded.updated_at`,
      )
      .run(
        input.id,
        input.scope,
        input.endId,
        input.kind,
        input.title,
        input.summary,
        JSON.stringify(input.tags ?? []),
        input.path,
        input.origin,
        input.authority,
        input.weight ?? 1,
        input.reviewStatus,
        input.extractable ?? 0,
        input.sensitivity,
        input.contentHash,
        input.lastEditedBy,
        input.updatedAt,
      );

    if (!changed) return false;
    this.sql.prepare(`DELETE FROM mem_document_chunks WHERE document_id = ?`).run(input.id);
    this.sql.prepare(`DELETE FROM mem_search WHERE document_id = ?`).run(input.id);
    chunks.forEach((text, chunkNo) => {
      this.sql
        .prepare(
          `INSERT INTO mem_document_chunks (id, document_id, chunk_no, text, content_hash, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(randomUUID(), input.id, chunkNo, text, hashContent(text), Date.now());
      this.root.search.indexSearch({
        scope: input.scope,
        endId: input.endId,
        kind: 'document',
        refId: input.id,
        authority: input.authority,
        documentId: input.id,
        chunkNo,
        text: `${input.title}\n${text}`,
      });
    });
    return true;
  }

  getDocument(id: string): MemoryDocument | undefined {
    const row = this.sql.prepare(`SELECT ${DOCUMENT_COLUMNS} FROM mem_documents WHERE id = ?`).get(id) as
      | RawDocument
      | undefined;
    return row ? mapDocument(row) : undefined;
  }

  listDocuments(scope: MemoryScope): MemoryDocument[] {
    const rows = this.sql
      .prepare(`SELECT ${DOCUMENT_COLUMNS} FROM mem_documents WHERE scope = ? ORDER BY updated_at DESC`)
      .all(scope) as unknown as RawDocument[];
    return rows.map(mapDocument);
  }

  listDocumentChunks(documentId: string): { chunkNo: number; text: string }[] {
    return this.sql
      .prepare(
        `SELECT chunk_no AS chunkNo, text FROM mem_document_chunks
         WHERE document_id = ? ORDER BY chunk_no ASC`,
      )
      .all(documentId) as unknown as { chunkNo: number; text: string }[];
  }

  deleteDocument(id: string): void {
    this.sql.prepare(`DELETE FROM mem_document_chunks WHERE document_id = ?`).run(id);
    this.sql.prepare(`DELETE FROM mem_search WHERE document_id = ?`).run(id);
    this.sql.prepare(`DELETE FROM mem_documents WHERE id = ?`).run(id);
  }
}
