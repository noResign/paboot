import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { MemoryScope } from '../types.js';
import type { MemoryStore } from '../store/index.js';

/** Open loops (follow-ups) and their review lifecycle. */
export class MemoryLoopRepo {
  constructor(private readonly root: MemoryStore) {}

  private get sql(): DatabaseSync {
    return this.root.sql;
  }

  /** nextSteps becomes an open follow-up candidate; duplicates stay collapsed. */
  upsertLoopCandidate(input: {
    scope: MemoryScope;
    endId: string | null;
    title: string;
    detail?: string | null;
    sourceId?: string | null;
  }): string {
    const existing = this.sql
      .prepare(
        `SELECT id FROM mem_loops
         WHERE scope = ? AND title = ? AND status = 'open' LIMIT 1`,
      )
      .get(input.scope, input.title) as { id: string } | undefined;
    if (existing) return existing.id;
    const id = randomUUID();
    const now = Date.now();
    this.sql
      .prepare(
        `INSERT INTO mem_loops
           (id, scope, end_id, kind, title, detail, due_at, remind_json, status,
            source_id, created_at, updated_at)
         VALUES (?, ?, ?, 'followup', ?, ?, NULL, '[]', 'open', ?, ?, ?)`,
      )
      .run(
        id,
        input.scope,
        input.endId,
        input.title,
        input.detail ?? null,
        input.sourceId ?? null,
        now,
        now,
      );
    return id;
  }

  completeLoop(scope: MemoryScope, id: string): boolean {
    const result = this.sql
      .prepare(
        `UPDATE mem_loops SET status = 'done', updated_at = ?
         WHERE id = ? AND scope = ? AND status IN ('open', 'candidate_done')`,
      )
      .run(Date.now(), id, scope);
    return Number(result.changes) > 0;
  }

  /**
   * A later summary reported work that looks like this loop's topic (D38).
   * Deliberately not `done`: same philosophy as Tier-1 duplicates — propose,
   * never auto-close. `listOpenLoops` stops returning it, so `[未完成]` recall
   * no longer presents finished work as pending.
   */
  markLoopCandidateDone(scope: MemoryScope, id: string, reason: string): boolean {
    const result = this.sql
      .prepare(
        `UPDATE mem_loops SET status = 'candidate_done', updated_at = ?
         WHERE id = ? AND scope = ? AND status = 'open'`,
      )
      .run(Date.now(), id, scope);
    if (Number(result.changes) === 0) return false;
    this.root.sources.recordOp({
      batchKey: `loop_candidate_done:${id}`,
      opIndex: 0,
      op: 'loop_candidate_done',
      targetType: 'loop',
      targetId: id,
      payload: { reason },
    });
    return true;
  }

  /** Restore a candidate back to open (user disagrees with the proposal). */
  reopenLoop(scope: MemoryScope, id: string): boolean {
    const result = this.sql
      .prepare(
        `UPDATE mem_loops SET status = 'open', updated_at = ?
         WHERE id = ? AND scope = ? AND status = 'candidate_done'`,
      )
      .run(Date.now(), id, scope);
    return Number(result.changes) > 0;
  }

  listLoops(
    scope: MemoryScope,
    status: 'open' | 'candidate_done' = 'open',
  ): { id: string; title: string; detail: string | null; status: string }[] {
    return this.sql
      .prepare(
        `SELECT id, title, detail, status FROM mem_loops
         WHERE scope = ? AND status = ? ORDER BY created_at DESC`,
      )
      .all(scope, status) as unknown as {
      id: string;
      title: string;
      detail: string | null;
      status: string;
    }[];
  }

  listOpenLoops(scope: MemoryScope): { id: string; title: string; detail: string | null }[] {
    return this.listLoops(scope, 'open');
  }

  /**
   * Review view for the panel「跟进」tab: newest-updated first across the given
   * statuses. Kept separate from `listLoops` so recall / worker ordering is not
   * affected by a display-only sort.
   */
  listLoopsForReview(
    scope: MemoryScope,
    statuses: readonly ('open' | 'candidate_done')[],
  ): { id: string; title: string; detail: string | null; status: 'open' | 'candidate_done' }[] {
    if (statuses.length === 0) return [];
    const placeholders = statuses.map(() => '?').join(',');
    return this.sql
      .prepare(
        `SELECT id, title, detail, status FROM mem_loops
         WHERE scope = ? AND status IN (${placeholders})
         ORDER BY updated_at DESC`,
      )
      .all(scope, ...statuses) as unknown as {
      id: string;
      title: string;
      detail: string | null;
      status: 'open' | 'candidate_done';
    }[];
  }
}
