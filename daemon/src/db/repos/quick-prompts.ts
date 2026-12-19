import type { DatabaseSync } from 'node:sqlite';
import type { Db } from '../db.js';
import type { QuickPromptRow } from '../rows/index.js';
import { DbRepo } from './base.js';

export type QuickPromptScope = 'session' | 'agent';

export class QuickPromptRepo extends DbRepo {
  constructor(
    readonly root: Db,
    db: DatabaseSync,
  ) {
    super(db);
  }

  listByScope(scopeType: QuickPromptScope, scopeId: string): QuickPromptRow[] {
    return this.db
      .prepare(
        `SELECT * FROM quick_prompts
         WHERE scope_type = ? AND scope_id = ?
         ORDER BY sort_order ASC, created_at ASC`,
      )
      .all(scopeType, scopeId) as unknown as QuickPromptRow[];
  }

  countByScope(scopeType: QuickPromptScope, scopeId: string): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS c FROM quick_prompts WHERE scope_type = ? AND scope_id = ?`,
      )
      .get(scopeType, scopeId) as { c: number } | undefined;
    return Number(row?.c ?? 0);
  }

  get(id: string): QuickPromptRow | undefined {
    return this.db
      .prepare(`SELECT * FROM quick_prompts WHERE id = ?`)
      .get(id) as unknown as QuickPromptRow | undefined;
  }

  create(input: {
    id: string;
    scopeType: QuickPromptScope;
    scopeId: string;
    label: string;
    content: string;
    sortOrder?: number;
  }): QuickPromptRow {
    const now = Date.now();
    const sortOrder =
      input.sortOrder ??
      Number(
        (
          this.db
            .prepare(
              `SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order
               FROM quick_prompts WHERE scope_type = ? AND scope_id = ?`,
            )
            .get(input.scopeType, input.scopeId) as { next_order: number } | undefined
        )?.next_order ?? 0,
      );
    this.db
      .prepare(
        `INSERT INTO quick_prompts (id, scope_type, scope_id, label, content, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.scopeType,
        input.scopeId,
        input.label,
        input.content,
        sortOrder,
        now,
        now,
      );
    return this.get(input.id)!;
  }

  update(
    id: string,
    patch: { label?: string; content?: string; sortOrder?: number },
  ): QuickPromptRow | undefined {
    const existing = this.get(id);
    if (!existing) return undefined;
    const label = patch.label !== undefined ? patch.label : existing.label;
    const content = patch.content !== undefined ? patch.content : existing.content;
    const sortOrder = patch.sortOrder !== undefined ? patch.sortOrder : existing.sort_order;
    this.db
      .prepare(
        `UPDATE quick_prompts
         SET label = ?, content = ?, sort_order = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(label, content, sortOrder, Date.now(), id);
    return this.get(id);
  }

  delete(id: string): boolean {
    const info = this.db.prepare(`DELETE FROM quick_prompts WHERE id = ?`).run(id);
    return Number(info.changes ?? 0) > 0;
  }

  deleteByScope(scopeType: QuickPromptScope, scopeId: string): void {
    this.db
      .prepare(`DELETE FROM quick_prompts WHERE scope_type = ? AND scope_id = ?`)
      .run(scopeType, scopeId);
  }
}
