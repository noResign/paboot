import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { MemoryEpisode, MemoryScope, UpsertEpisodeInput } from '../types.js';
import { EPISODE_COLUMNS } from './shared.js';
import { mapEpisode, type RawEpisode } from './mappers.js';
import type { MemoryStore } from './index.js';

/** L3 session-level episode cards (one row per `(scope, session_id)`). */
export class MemoryEpisodeRepo {
  constructor(private readonly root: MemoryStore) {}

  private get sql(): DatabaseSync {
    return this.root.sql;
  }

  /**
   * Upsert the episode card for a session. File lists are unioned across turns
   * in the same session so later turns never drop files touched on earlier turns.
   */
  upsertEpisode(input: UpsertEpisodeInput): MemoryEpisode {
    const existing = this.findBySession(input.scope, input.sessionId);
    const now = Date.now();
    const id = existing?.id ?? randomUUID();
    const filesRead = uniqueStrings([...(existing?.filesRead ?? []), ...(input.filesRead ?? [])]);
    const filesModified = uniqueStrings([
      ...(existing?.filesModified ?? []),
      ...(input.filesModified ?? []),
    ]);
    const title = input.title.trim() || existing?.title || '会话足迹';
    const summary = input.summary !== undefined ? input.summary.trim() : (existing?.summary ?? '');
    const outcomes =
      input.outcomes !== undefined
        ? uniqueStrings(input.outcomes.map((item) => item.trim()).filter(Boolean))
        : (existing?.outcomes ?? []);
    const handoff =
      input.handoff !== undefined ? input.handoff.trim() : (existing?.handoff ?? '');
    const sensitivity = input.sensitivity ?? existing?.sensitivity ?? 'normal';

    this.sql
      .prepare(
        `INSERT INTO mem_episodes
           (id, scope, end_id, session_id, last_run_id, title, summary,
            outcomes_json, handoff, files_read_json, files_modified_json,
            sensitivity, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(scope, session_id) DO UPDATE SET
           end_id = COALESCE(excluded.end_id, mem_episodes.end_id),
           last_run_id = COALESCE(excluded.last_run_id, mem_episodes.last_run_id),
           title = excluded.title,
           summary = excluded.summary,
           outcomes_json = excluded.outcomes_json,
           handoff = excluded.handoff,
           files_read_json = excluded.files_read_json,
           files_modified_json = excluded.files_modified_json,
           sensitivity = excluded.sensitivity,
           updated_at = excluded.updated_at`,
      )
      .run(
        id,
        input.scope,
        input.endId ?? existing?.endId ?? null,
        input.sessionId,
        input.lastRunId ?? existing?.lastRunId ?? null,
        title,
        summary,
        JSON.stringify(outcomes),
        handoff,
        JSON.stringify(filesRead),
        JSON.stringify(filesModified),
        sensitivity,
        existing?.createdAt ?? now,
        now,
      );

    const saved = this.findBySession(input.scope, input.sessionId);
    if (!saved) throw new Error('failed to read back memory episode');
    this.root.search.refreshEpisodeIndex(saved);
    return saved;
  }

  getEpisode(id: string): MemoryEpisode | undefined {
    const row = this.sql
      .prepare(`SELECT ${EPISODE_COLUMNS} FROM mem_episodes WHERE id = ?`)
      .get(id) as unknown as RawEpisode | undefined;
    return row ? mapEpisode(row) : undefined;
  }

  findBySession(scope: MemoryScope, sessionId: string): MemoryEpisode | undefined {
    const row = this.sql
      .prepare(`SELECT ${EPISODE_COLUMNS} FROM mem_episodes WHERE scope = ? AND session_id = ?`)
      .get(scope, sessionId) as unknown as RawEpisode | undefined;
    return row ? mapEpisode(row) : undefined;
  }

  listEpisodes(scope: MemoryScope, limit = 50): MemoryEpisode[] {
    const rows = this.sql
      .prepare(
        `SELECT ${EPISODE_COLUMNS} FROM mem_episodes
          WHERE scope = ?
          ORDER BY updated_at DESC LIMIT ?`,
      )
      .all(scope, Math.min(Math.max(limit, 1), 200)) as unknown as RawEpisode[];
    return rows.map(mapEpisode);
  }
}

function uniqueStrings(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}
