import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type {
  MemoryObservation,
  MemoryScope,
  MemorySessionSummary,
  UpsertObservationInput,
  UpsertSessionSummaryInput,
} from '../types.js';
import { OBSERVATION_COLUMNS, SUMMARY_COLUMNS } from './shared.js';
import { type RawObservation, mapObservation, type RawSummary, mapSummary, observationHash } from './mappers.js';
import type { MemoryStore } from '../store/index.js';

/** Turn observations and session summaries (M1). */
export class MemoryObservationRepo {
  constructor(private readonly root: MemoryStore) {}

  private get sql(): DatabaseSync {
    return this.root.sql;
  }

  upsertObservation(input: UpsertObservationInput): {
    observation: MemoryObservation;
    created: boolean;
  } {
    const contentHash = observationHash(input);
    const existing = this.sql
      .prepare(
        `SELECT ${OBSERVATION_COLUMNS} FROM mem_observations
         WHERE scope = ? AND COALESCE(source_id, '') = ? AND content_hash = ?`,
      )
      .get(input.scope, input.sourceId ?? '', contentHash) as unknown as RawObservation | undefined;
    if (existing) {
      return { observation: mapObservation(existing), created: false };
    }

    const id = randomUUID();
    const now = Date.now();
    const sensitivity = input.sensitivity ?? 'normal';
    this.sql
      .prepare(
        `INSERT INTO mem_observations
           (id, scope, end_id, session_id, run_id, source_id, kind, type, title, subtitle,
            facts_json, narrative, concepts_json, files_read_json, files_modified_json,
            evidence_json, content_hash, sensitivity, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      )
      .run(
        id,
        input.scope,
        input.endId,
        input.sessionId,
        input.runId,
        input.sourceId,
        input.kind,
        input.type,
        input.title,
        input.subtitle ?? null,
        JSON.stringify(input.facts ?? []),
        input.narrative ?? null,
        JSON.stringify(input.concepts ?? []),
        JSON.stringify(input.filesRead ?? []),
        JSON.stringify(input.filesModified ?? []),
        JSON.stringify(input.evidence ?? []),
        contentHash,
        sensitivity,
        now,
        now,
      );
    if (sensitivity !== 'secret') {
      this.root.search.indexSearch({
        scope: input.scope,
        endId: input.endId,
        kind: 'observation',
        refId: id,
        authority: null,
        text: [
          input.title,
          input.subtitle ?? '',
          ...(input.facts ?? []),
          input.narrative ?? '',
          ...(input.filesRead ?? []),
          ...(input.filesModified ?? []),
        ].join('\n'),
      });
    }
    return { observation: this.getObservation(id)!, created: true };
  }

  findObservationForSource(
    scope: MemoryScope,
    sourceId: string,
  ): MemoryObservation | undefined {
    const row = this.sql
      .prepare(
        `SELECT ${OBSERVATION_COLUMNS} FROM mem_observations
         WHERE scope = ? AND source_id = ? AND status = 'active'
         ORDER BY created_at ASC LIMIT 1`,
      )
      .get(scope, sourceId) as unknown as RawObservation | undefined;
    return row ? mapObservation(row) : undefined;
  }

  /** Replace the mechanical baseline for one source with the LLM-compressed one. */
  replaceObservationsForSource(scope: MemoryScope, sourceId: string): void {
    const rows = this.sql
      .prepare(`SELECT id FROM mem_observations WHERE scope = ? AND source_id = ?`)
      .all(scope, sourceId) as unknown as { id: string }[];
    for (const row of rows) {
      this.sql.prepare(`DELETE FROM mem_search WHERE kind = 'observation' AND ref_id = ?`).run(row.id);
    }
    this.sql
      .prepare(`DELETE FROM mem_observations WHERE scope = ? AND source_id = ?`)
      .run(scope, sourceId);
  }

  getObservation(id: string): MemoryObservation | undefined {
    const row = this.sql
      .prepare(`SELECT ${OBSERVATION_COLUMNS} FROM mem_observations WHERE id = ?`)
      .get(id) as unknown as RawObservation | undefined;
    return row ? mapObservation(row) : undefined;
  }

  listObservationsForSession(
    scope: MemoryScope,
    sessionId: string,
    limit = 50,
  ): MemoryObservation[] {
    const rows = this.sql
      .prepare(
        `SELECT ${OBSERVATION_COLUMNS} FROM mem_observations
         WHERE scope = ? AND session_id = ? AND status = 'active'
         ORDER BY created_at DESC LIMIT ?`,
      )
      .all(scope, sessionId, limit) as unknown as RawObservation[];
    return rows.map(mapObservation);
  }

  listObservations(scope: MemoryScope, limit = 50): MemoryObservation[] {
    const rows = this.sql
      .prepare(
        `SELECT ${OBSERVATION_COLUMNS} FROM mem_observations
         WHERE scope = ? AND status = 'active'
         ORDER BY created_at DESC LIMIT ?`,
      )
      .all(scope, limit) as unknown as RawObservation[];
    return rows.map(mapObservation);
  }

  upsertSessionSummary(input: UpsertSessionSummaryInput): MemorySessionSummary {
    const existing = this.sql
      .prepare(
        `SELECT ${SUMMARY_COLUMNS} FROM mem_session_summaries
         WHERE session_id = ? AND COALESCE(run_id, '') = ?
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(input.sessionId, input.runId ?? '') as unknown as RawSummary | undefined;
    const sensitivity = input.sensitivity ?? 'normal';
    const id = existing?.id ?? randomUUID();
    const createdAt = existing?.createdAt ?? Date.now();
    if (existing) {
      this.sql
        .prepare(
          `UPDATE mem_session_summaries SET
             scope = ?, end_id = ?, request = ?, investigated = ?, learned = ?,
             completed = ?, next_steps = ?, notes = ?, files_read_json = ?,
             files_edited_json = ?, sensitivity = ?
           WHERE id = ?`,
        )
        .run(
          input.scope,
          input.endId,
          input.request,
          input.investigated ?? '',
          input.learned ?? '',
          input.completed ?? '',
          input.nextSteps ?? '',
          input.notes ?? null,
          JSON.stringify(input.filesRead ?? []),
          JSON.stringify(input.filesEdited ?? []),
          sensitivity,
          id,
        );
    } else {
      this.sql
        .prepare(
          `INSERT INTO mem_session_summaries
             (id, scope, end_id, session_id, run_id, request, investigated, learned,
              completed, next_steps, notes, files_read_json, files_edited_json,
              sensitivity, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.scope,
          input.endId,
          input.sessionId,
          input.runId,
          input.request,
          input.investigated ?? '',
          input.learned ?? '',
          input.completed ?? '',
          input.nextSteps ?? '',
          input.notes ?? null,
          JSON.stringify(input.filesRead ?? []),
          JSON.stringify(input.filesEdited ?? []),
          sensitivity,
          createdAt,
        );
    }
    if (sensitivity !== 'secret') {
      this.root.search.indexSearch({
        scope: input.scope,
        endId: input.endId,
        kind: 'summary',
        refId: id,
        authority: null,
        text: [input.request, input.investigated, input.learned, input.completed, input.nextSteps]
          .filter((part): part is string => Boolean(part))
          .join('\n'),
      });
    }
    return this.getSessionSummary(id)!;
  }

  getSessionSummary(id: string): MemorySessionSummary | undefined {
    const row = this.sql
      .prepare(`SELECT ${SUMMARY_COLUMNS} FROM mem_session_summaries WHERE id = ?`)
      .get(id) as unknown as RawSummary | undefined;
    return row ? mapSummary(row) : undefined;
  }

  listSessionSummaries(scope: MemoryScope, sessionId?: string, limit = 50): MemorySessionSummary[] {
    if (sessionId) {
      return (
        this.sql
          .prepare(
            `SELECT ${SUMMARY_COLUMNS} FROM mem_session_summaries
             WHERE scope = ? AND session_id = ? ORDER BY created_at DESC LIMIT ?`,
          )
          .all(scope, sessionId, limit) as unknown as RawSummary[]
      ).map(mapSummary);
    }
    return (
      this.sql
        .prepare(
          `SELECT ${SUMMARY_COLUMNS} FROM mem_session_summaries
           WHERE scope = ? ORDER BY created_at DESC LIMIT ?`,
        )
        .all(scope, limit) as unknown as RawSummary[]
    ).map(mapSummary);
  }
}
