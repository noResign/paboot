import { randomUUID } from 'node:crypto';
import type { Express, Response } from 'express';
import type { AppContext } from '../app/context.js';
import type { TodoRow, TodoSubtaskRow } from '../db/db.js';
import type {
  TodoDto,
  TodoPriority,
  TodoSource,
  TodoStatus,
  TodoSubtaskDto,
} from '../types/api.js';

const MAX_TITLE_CHARS = 1000;
const MAX_TAG_CHARS = 40;
const MAX_TAGS = 10;
const MAX_SUBTASK_CHARS = 500;
const MAX_SUBTASKS = 100;

const PRIORITIES = new Set<TodoPriority>(['none', 'low', 'medium', 'high']);
const STATUSES = new Set<TodoStatus>(['open', 'done']);
const SOURCES = new Set<TodoSource>(['user', 'ai']);

type Parsed<T> = { ok: true; value: T } | { ok: false; code: string; message: string };

function fail(code: string, message: string): { ok: false; code: string; message: string } {
  return { ok: false, code, message };
}

function sendError(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ error: message, code });
}

function subtaskDto(row: TodoSubtaskRow): TodoSubtaskDto {
  return { id: row.id, title: row.title, done: row.done === 1 };
}

/** Map a row plus its child collections into the wire shape. */
export function todoDto(ctx: AppContext, row: TodoRow): TodoDto {
  return {
    id: row.id,
    title: row.title,
    dueAt: row.due_at,
    priority: (PRIORITIES.has(row.priority as TodoPriority) ? row.priority : 'none') as TodoPriority,
    status: (row.status === 'done' ? 'done' : 'open') as TodoStatus,
    source: (row.source === 'ai' ? 'ai' : 'user') as TodoSource,
    workspaceId: row.workspace_id,
    sourceSessionId: row.source_session_id,
    tags: ctx.db.todos.listTodoTags(row.id),
    subtasks: ctx.db.todos.listTodoSubtasks(row.id).map(subtaskDto),
    completedAt: row.completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseTitle(raw: unknown, required: boolean): Parsed<string | undefined> {
  if (raw === undefined) {
    return required ? fail('bad_request', 'title is required') : { ok: true, value: undefined };
  }
  if (typeof raw !== 'string') return fail('bad_request', 'title must be a string');
  const title = raw.trim();
  if (!title) return required ? fail('bad_request', 'title is required') : fail('bad_request', 'title must not be empty');
  if (title.length > MAX_TITLE_CHARS) {
    return fail('bad_request', `title is too long (max ${MAX_TITLE_CHARS} chars)`);
  }
  return { ok: true, value: title };
}

function parseDueAt(raw: unknown): Parsed<number | null | undefined> {
  if (raw === undefined) return { ok: true, value: undefined };
  if (raw === null) return { ok: true, value: null };
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return fail('bad_request', 'dueAt must be a finite number');
    return { ok: true, value: raw };
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return { ok: true, value: null };
    const parsed = Date.parse(trimmed);
    if (Number.isNaN(parsed)) return fail('bad_request', 'dueAt is not a valid date');
    return { ok: true, value: parsed };
  }
  return fail('bad_request', 'dueAt must be a number, ISO string, or null');
}

function parsePriority(raw: unknown): Parsed<TodoPriority | undefined> {
  if (raw === undefined) return { ok: true, value: undefined };
  if (typeof raw === 'string' && PRIORITIES.has(raw as TodoPriority)) {
    return { ok: true, value: raw as TodoPriority };
  }
  return fail('bad_request', 'priority must be one of none|low|medium|high');
}

function parseStatus(raw: unknown): Parsed<TodoStatus | undefined> {
  if (raw === undefined) return { ok: true, value: undefined };
  if (typeof raw === 'string' && STATUSES.has(raw as TodoStatus)) {
    return { ok: true, value: raw as TodoStatus };
  }
  return fail('bad_request', 'status must be one of open|done');
}

function parseTags(raw: unknown): Parsed<string[] | undefined> {
  if (raw === undefined) return { ok: true, value: undefined };
  if (!Array.isArray(raw)) return fail('bad_request', 'tags must be an array of strings');
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== 'string') return fail('bad_request', 'tags must be an array of strings');
    const tag = entry.trim();
    if (!tag) continue;
    if (tag.length > MAX_TAG_CHARS) {
      return fail('bad_request', `a tag is too long (max ${MAX_TAG_CHARS} chars)`);
    }
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  if (tags.length > MAX_TAGS) return fail('bad_request', `too many tags (max ${MAX_TAGS})`);
  return { ok: true, value: tags };
}

function parseSubtasks(raw: unknown): Parsed<string[] | undefined> {
  if (raw === undefined) return { ok: true, value: undefined };
  if (!Array.isArray(raw)) return fail('bad_request', 'subtasks must be an array of strings');
  const subtasks: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') return fail('bad_request', 'subtasks must be an array of strings');
    const title = entry.trim();
    if (!title) continue;
    if (title.length > MAX_SUBTASK_CHARS) {
      return fail('bad_request', `a subtask title is too long (max ${MAX_SUBTASK_CHARS} chars)`);
    }
    subtasks.push(title);
  }
  if (subtasks.length > MAX_SUBTASKS) {
    return fail('bad_request', `too many subtasks (max ${MAX_SUBTASKS})`);
  }
  return { ok: true, value: subtasks };
}

function parseWorkspaceId(ctx: AppContext, raw: unknown): Parsed<string | null | undefined> {
  if (raw === undefined) return { ok: true, value: undefined };
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== 'string') return fail('bad_request', 'workspaceId must be a string or null');
  const id = raw.trim();
  if (!id) return { ok: true, value: null };
  if (!ctx.db.workspaces.getWorkspace(id)) return fail('workspace_not_found', 'workspace not found');
  return { ok: true, value: id };
}

export interface NormalizedTodoCreate {
  title: string;
  dueAt: number | null;
  priority: TodoPriority;
  workspaceId: string | null;
  tags: string[];
  subtasks: string[];
}

/** Shared by the public route and the agent-facing internal endpoint. */
export function parseTodoCreate(ctx: AppContext, body: Record<string, unknown>): Parsed<NormalizedTodoCreate> {
  const title = parseTitle(body.title, true);
  if (!title.ok) return title;
  const dueAt = parseDueAt(body.dueAt);
  if (!dueAt.ok) return dueAt;
  const priority = parsePriority(body.priority);
  if (!priority.ok) return priority;
  const workspaceId = parseWorkspaceId(ctx, body.workspaceId);
  if (!workspaceId.ok) return workspaceId;
  const tags = parseTags(body.tags);
  if (!tags.ok) return tags;
  const subtasks = parseSubtasks(body.subtasks);
  if (!subtasks.ok) return subtasks;
  return {
    ok: true,
    value: {
      title: title.value as string,
      dueAt: dueAt.value ?? null,
      priority: priority.value ?? 'none',
      workspaceId: workspaceId.value ?? null,
      tags: tags.value ?? [],
      subtasks: subtasks.value ?? [],
    },
  };
}

export interface NormalizedTodoUpdate {
  title?: string;
  dueAt?: number | null;
  priority?: TodoPriority;
  status?: TodoStatus;
  workspaceId?: string | null;
  tags?: string[];
}

export function parseTodoUpdate(ctx: AppContext, body: Record<string, unknown>): Parsed<NormalizedTodoUpdate> {
  const title = parseTitle(body.title, false);
  if (!title.ok) return title;
  const dueAt = parseDueAt(body.dueAt);
  if (!dueAt.ok) return dueAt;
  const priority = parsePriority(body.priority);
  if (!priority.ok) return priority;
  const status = parseStatus(body.status);
  if (!status.ok) return status;
  const workspaceId = parseWorkspaceId(ctx, body.workspaceId);
  if (!workspaceId.ok) return workspaceId;
  const tags = parseTags(body.tags);
  if (!tags.ok) return tags;
  const value: NormalizedTodoUpdate = {};
  if (title.value !== undefined) value.title = title.value;
  if (dueAt.value !== undefined) value.dueAt = dueAt.value;
  if (priority.value !== undefined) value.priority = priority.value;
  if (status.value !== undefined) value.status = status.value;
  if (workspaceId.value !== undefined) value.workspaceId = workspaceId.value;
  if (tags.value !== undefined) value.tags = tags.value;
  return { ok: true, value };
}

export function registerTodoRoutes(app: Express, ctx: AppContext): void {
  app.get('/api/todos', (req, res) => {
    const readParam = (value: unknown): string | undefined => {
      if (typeof value !== 'string') return undefined;
      const trimmed = value.trim();
      return trimmed ? trimmed : undefined;
    };
    const status = readParam(req.query.status);
    if (status && status !== 'all' && !STATUSES.has(status as TodoStatus)) {
      sendError(res, 400, 'bad_request', 'status must be one of open|done|all');
      return;
    }
    const source = readParam(req.query.source);
    if (source && !SOURCES.has(source as TodoSource)) {
      sendError(res, 400, 'bad_request', 'source must be one of user|ai');
      return;
    }
    const priority = readParam(req.query.priority);
    if (priority && !PRIORITIES.has(priority as TodoPriority)) {
      sendError(res, 400, 'bad_request', 'priority must be one of none|low|medium|high');
      return;
    }
    const todos = ctx.db
      .todos.listTodos({
        status: status ?? 'all',
        workspaceId: readParam(req.query.workspaceId),
        source,
        tag: readParam(req.query.tag),
        priority,
      })
      .map((row) => todoDto(ctx, row));
    res.json({ todos });
  });

  app.get('/api/todos/tags', (_req, res) => {
    res.json({ tags: ctx.db.todos.listAllTodoTags() });
  });

  app.post('/api/todos', (req, res) => {
    const parsed = parseTodoCreate(ctx, (req.body ?? {}) as Record<string, unknown>);
    if (!parsed.ok) {
      sendError(res, 400, parsed.code, parsed.message);
      return;
    }
    const row = ctx.db.todos.createTodo({ id: randomUUID(), source: 'user', ...parsed.value });
    res.status(201).json({ todo: todoDto(ctx, row) });
  });

  app.patch('/api/todos/:id', (req, res) => {
    if (!ctx.db.todos.getTodo(req.params.id)) {
      sendError(res, 404, 'todo_not_found', 'todo not found');
      return;
    }
    const parsed = parseTodoUpdate(ctx, (req.body ?? {}) as Record<string, unknown>);
    if (!parsed.ok) {
      sendError(res, 400, parsed.code, parsed.message);
      return;
    }
    const row = ctx.db.todos.updateTodo(req.params.id, parsed.value);
    if (!row) {
      sendError(res, 404, 'todo_not_found', 'todo not found');
      return;
    }
    res.json({ todo: todoDto(ctx, row) });
  });

  app.delete('/api/todos/:id', (req, res) => {
    if (!ctx.db.todos.getTodo(req.params.id)) {
      sendError(res, 404, 'todo_not_found', 'todo not found');
      return;
    }
    ctx.db.todos.deleteTodo(req.params.id);
    res.json({ ok: true, id: req.params.id });
  });

  app.post('/api/todos/:id/subtasks', (req, res) => {
    if (!ctx.db.todos.getTodo(req.params.id)) {
      sendError(res, 404, 'todo_not_found', 'todo not found');
      return;
    }
    const title = parseTitle((req.body ?? {}).title, true);
    if (!title.ok) {
      sendError(res, 400, title.code, title.message);
      return;
    }
    const subtask = ctx.db.todos.addTodoSubtask({
      id: randomUUID(),
      todoId: req.params.id,
      title: title.value as string,
    });
    res.status(201).json({ subtask: subtaskDto(subtask), todo: todoDto(ctx, ctx.db.todos.getTodo(req.params.id) as TodoRow) });
  });

  app.patch('/api/todos/:id/subtasks/:subtaskId', (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (!ctx.db.todos.getTodo(req.params.id)) {
      sendError(res, 404, 'todo_not_found', 'todo not found');
      return;
    }
    let patch: { title?: string; done?: boolean } = {};
    if (body.title !== undefined) {
      const title = parseTitle(body.title, true);
      if (!title.ok) {
        sendError(res, 400, title.code, title.message);
        return;
      }
      patch = { ...patch, title: title.value as string };
    }
    if (body.done !== undefined) {
      if (typeof body.done !== 'boolean') {
        sendError(res, 400, 'bad_request', 'done must be a boolean');
        return;
      }
      patch = { ...patch, done: body.done };
    }
    const subtask = ctx.db.todos.updateTodoSubtask(req.params.id, req.params.subtaskId, patch);
    if (!subtask) {
      sendError(res, 404, 'subtask_not_found', 'subtask not found');
      return;
    }
    res.json({ subtask: subtaskDto(subtask), todo: todoDto(ctx, ctx.db.todos.getTodo(req.params.id) as TodoRow) });
  });

  app.delete('/api/todos/:id/subtasks/:subtaskId', (req, res) => {
    if (!ctx.db.todos.getTodo(req.params.id)) {
      sendError(res, 404, 'todo_not_found', 'todo not found');
      return;
    }
    ctx.db.todos.deleteTodoSubtask(req.params.id, req.params.subtaskId);
    res.json({ ok: true, todo: todoDto(ctx, ctx.db.todos.getTodo(req.params.id) as TodoRow) });
  });
}
