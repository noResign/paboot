import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Db } from '../db.js';
import type { TodoRow, TodoSubtaskRow } from '../rows/index.js';
import { DbRepo } from './base.js';

export class TodoRepo extends DbRepo {
  constructor(
    readonly root: Db,
    db: DatabaseSync,
  ) {
    super(db);
  }

  // ---- todos ----

  createTodo(input: {
    id: string;
    title: string;
    dueAt?: number | null;
    priority?: string;
    source: 'user' | 'ai';
    workspaceId?: string | null;
    sourceSessionId?: string | null;
    tags?: string[];
    subtasks?: string[];
  }): TodoRow {
    const now = Date.now();
    this.root.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO todos
             (id, title, due_at, priority, status, source, workspace_id, source_session_id, completed_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'open', ?, ?, ?, NULL, ?, ?)`,
        )
        .run(
          input.id,
          input.title,
          input.dueAt ?? null,
          input.priority ?? 'none',
          input.source,
          input.workspaceId ?? null,
          input.sourceSessionId ?? null,
          now,
          now,
        );
      this.replaceTodoTags(input.id, input.tags ?? []);
      (input.subtasks ?? []).forEach((title, index) => {
        this.db
          .prepare(
            `INSERT INTO todo_subtasks (id, todo_id, title, done, sort_order, created_at)
             VALUES (?, ?, ?, 0, ?, ?)`,
          )
          .run(randomUUID(), input.id, title, index, now);
      });
    });
    return this.getTodo(input.id) as TodoRow;
  }

  getTodo(id: string): TodoRow | undefined {
    return this.db.prepare(`SELECT * FROM todos WHERE id = ?`).get(id) as unknown as
      | TodoRow
      | undefined;
  }

  listTodos(
    filter: {
      status?: string;
      workspaceId?: string;
      source?: string;
      tag?: string;
      priority?: string;
    } = {},
  ): TodoRow[] {
    const clauses: string[] = [];
    const args: (string | number)[] = [];
    if (filter.status && filter.status !== 'all') {
      clauses.push('status = ?');
      args.push(filter.status);
    }
    if (filter.workspaceId) {
      clauses.push('workspace_id = ?');
      args.push(filter.workspaceId);
    }
    if (filter.source) {
      clauses.push('source = ?');
      args.push(filter.source);
    }
    if (filter.priority) {
      clauses.push('priority = ?');
      args.push(filter.priority);
    }
    if (filter.tag) {
      clauses.push('EXISTS (SELECT 1 FROM todo_tags tt WHERE tt.todo_id = todos.id AND tt.tag = ?)');
      args.push(filter.tag);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    return this.db
      .prepare(
        `SELECT * FROM todos ${where}
         ORDER BY (status = 'done') ASC,
           CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 WHEN 'low' THEN 2 ELSE 3 END ASC,
           due_at IS NULL ASC, due_at ASC, created_at DESC`,
      )
      .all(...args) as unknown as TodoRow[];
  }

  updateTodo(
    id: string,
    patch: {
      title?: string;
      dueAt?: number | null;
      priority?: string;
      status?: string;
      workspaceId?: string | null;
      tags?: string[];
    },
  ): TodoRow | undefined {
    if (!this.getTodo(id)) return undefined;
    const now = Date.now();
    const sets: string[] = [];
    const values: (string | number | null)[] = [];
    if (patch.title !== undefined) {
      sets.push('title = ?');
      values.push(patch.title);
    }
    if (patch.dueAt !== undefined) {
      sets.push('due_at = ?');
      values.push(patch.dueAt);
    }
    if (patch.priority !== undefined) {
      sets.push('priority = ?');
      values.push(patch.priority);
    }
    if (patch.workspaceId !== undefined) {
      sets.push('workspace_id = ?');
      values.push(patch.workspaceId);
    }
    if (patch.status !== undefined) {
      sets.push('status = ?');
      values.push(patch.status);
      sets.push('completed_at = ?');
      values.push(patch.status === 'done' ? now : null);
    }
    this.root.transaction(() => {
      if (sets.length) {
        sets.push('updated_at = ?');
        values.push(now);
        this.db.prepare(`UPDATE todos SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
      }
      if (patch.tags !== undefined) this.replaceTodoTags(id, patch.tags);
    });
    return this.getTodo(id);
  }

  deleteTodo(id: string): void {
    this.root.transaction(() => {
      this.db.prepare(`DELETE FROM todo_tags WHERE todo_id = ?`).run(id);
      this.db.prepare(`DELETE FROM todo_subtasks WHERE todo_id = ?`).run(id);
      this.db.prepare(`DELETE FROM todos WHERE id = ?`).run(id);
    });
  }

  listTodoTags(todoId: string): string[] {
    return (
      this.db.prepare(`SELECT tag FROM todo_tags WHERE todo_id = ? ORDER BY tag`).all(todoId) as unknown as {
        tag: string;
      }[]
    ).map((row) => row.tag);
  }

  /** Every distinct tag in use, for filter/autocomplete suggestions. */
  listAllTodoTags(): string[] {
    return (
      this.db.prepare(`SELECT DISTINCT tag FROM todo_tags ORDER BY tag`).all() as unknown as {
        tag: string;
      }[]
    ).map((row) => row.tag);
  }

  replaceTodoTags(todoId: string, tags: string[]): void {
    this.db.prepare(`DELETE FROM todo_tags WHERE todo_id = ?`).run(todoId);
    const insert = this.db.prepare(`INSERT OR IGNORE INTO todo_tags (todo_id, tag) VALUES (?, ?)`);
    for (const tag of tags) insert.run(todoId, tag);
  }

  listTodoSubtasks(todoId: string): TodoSubtaskRow[] {
    return this.db
      .prepare(`SELECT * FROM todo_subtasks WHERE todo_id = ? ORDER BY sort_order, created_at`)
      .all(todoId) as unknown as TodoSubtaskRow[];
  }

  getTodoSubtask(id: string): TodoSubtaskRow | undefined {
    return this.db.prepare(`SELECT * FROM todo_subtasks WHERE id = ?`).get(id) as unknown as
      | TodoSubtaskRow
      | undefined;
  }

  addTodoSubtask(input: { id: string; todoId: string; title: string }): TodoSubtaskRow {
    const max = this.db
      .prepare(`SELECT COALESCE(MAX(sort_order), -1) AS m FROM todo_subtasks WHERE todo_id = ?`)
      .get(input.todoId) as unknown as { m: number };
    this.db
      .prepare(
        `INSERT INTO todo_subtasks (id, todo_id, title, done, sort_order, created_at)
         VALUES (?, ?, ?, 0, ?, ?)`,
      )
      .run(input.id, input.todoId, input.title, max.m + 1, Date.now());
    this.touchTodo(input.todoId);
    return this.getTodoSubtask(input.id) as TodoSubtaskRow;
  }

  updateTodoSubtask(
    todoId: string,
    subtaskId: string,
    patch: { title?: string; done?: boolean },
  ): TodoSubtaskRow | undefined {
    const sets: string[] = [];
    const values: (string | number)[] = [];
    if (patch.title !== undefined) {
      sets.push('title = ?');
      values.push(patch.title);
    }
    if (patch.done !== undefined) {
      sets.push('done = ?');
      values.push(patch.done ? 1 : 0);
    }
    if (!sets.length) return this.getTodoSubtask(subtaskId);
    this.db
      .prepare(`UPDATE todo_subtasks SET ${sets.join(', ')} WHERE id = ? AND todo_id = ?`)
      .run(...values, subtaskId, todoId);
    this.touchTodo(todoId);
    return this.getTodoSubtask(subtaskId);
  }

  deleteTodoSubtask(todoId: string, subtaskId: string): void {
    this.db
      .prepare(`DELETE FROM todo_subtasks WHERE id = ? AND todo_id = ?`)
      .run(subtaskId, todoId);
    this.touchTodo(todoId);
  }

  touchTodo(id: string): void {
    this.db.prepare(`UPDATE todos SET updated_at = ? WHERE id = ?`).run(Date.now(), id);
  }
}
