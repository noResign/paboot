import { randomUUID } from 'node:crypto';
import type { Express, Response } from 'express';
import type { AppContext } from '../app/context.js';
import type { RunRow, SessionRow, WorkspaceRow } from '../db/db.js';
import { parseTodoCreate, parseTodoUpdate, todoDto } from './todos.js';
import type { TodoPriority } from '../types/api.js';

/**
 * Agent-facing endpoints behind the `paboot_todos` MCP server. The agent only
 * sends its run id; the session/workspace are resolved server-side. Todos are
 * global, so an AI-created one is tagged with the calling session's workspace
 * as its origin, not scoped to it.
 */

function sendError(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ error: message, code });
}

function resolveScope(
  ctx: AppContext,
  runId: unknown,
):
  | { ok: true; run: RunRow; session: SessionRow; workspace: WorkspaceRow }
  | { ok: false; status: number; code: string; message: string } {
  if (typeof runId !== 'string' || !runId) {
    return { ok: false, status: 400, code: 'bad_request', message: 'runId is required' };
  }
  const run = ctx.db.runs.getRun(runId);
  if (!run) return { ok: false, status: 404, code: 'run_not_found', message: 'run not found' };
  const session = ctx.db.sessions.getSession(run.session_id);
  if (!session || session.kind !== 'chat') {
    return { ok: false, status: 404, code: 'session_not_found', message: 'session not found' };
  }
  const workspace = ctx.db.workspaces.getWorkspace(session.workspace_id ?? '');
  if (!workspace) {
    return { ok: false, status: 404, code: 'workspace_not_found', message: 'workspace not found' };
  }
  return { ok: true, run, session, workspace };
}

export function registerMcpTodoRoutes(app: Express, ctx: AppContext): void {
  app.post('/api/internal/mcp/todos', (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const scope = resolveScope(ctx, body.runId);
    if (!scope.ok) {
      sendError(res, scope.status, scope.code, scope.message);
      return;
    }
    // Drop any body-supplied workspaceId before validation: the origin is always
    // the calling session's workspace, so a prompt-injected id must not leak in.
    const { workspaceId: _ignoredWorkspace, ...createBody } = body;
    const parsed = parseTodoCreate(ctx, createBody);
    if (!parsed.ok) {
      sendError(res, 400, parsed.code, parsed.message);
      return;
    }
    const row = ctx.db.todos.createTodo({
      id: randomUUID(),
      ...parsed.value,
      source: 'ai',
      // Force the origin to the calling session; never trust a body-supplied id.
      workspaceId: scope.workspace.id,
      sourceSessionId: scope.session.id,
    });
    ctx.db.misc.audit('todo_create_mcp', JSON.stringify({ id: row.id, runId: scope.run.id }));
    res.status(201).json({ ok: true, todo: todoDto(ctx, row) });
  });

  app.get('/api/internal/mcp/todos', (req, res) => {
    const scope = resolveScope(ctx, req.query.runId);
    if (!scope.ok) {
      sendError(res, scope.status, scope.code, scope.message);
      return;
    }
    const readParam = (value: unknown): string | undefined => {
      if (typeof value !== 'string') return undefined;
      const trimmed = value.trim();
      return trimmed ? trimmed : undefined;
    };
    const todos = ctx.db
      .todos.listTodos({
        status: readParam(req.query.status) ?? 'open',
        workspaceId: readParam(req.query.workspaceId),
        source: readParam(req.query.source),
        tag: readParam(req.query.tag),
        priority: readParam(req.query.priority) as TodoPriority | undefined,
      })
      .map((row) => todoDto(ctx, row));
    res.json({ currentSessionId: scope.session.id, todos });
  });

  app.post('/api/internal/mcp/todos/:id/update', (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const scope = resolveScope(ctx, body.runId);
    if (!scope.ok) {
      sendError(res, scope.status, scope.code, scope.message);
      return;
    }
    if (!ctx.db.todos.getTodo(req.params.id)) {
      sendError(res, 404, 'todo_not_found', 'todo not found');
      return;
    }
    // AI never re-homes a todo between workspaces; drop workspaceId before parsing.
    const { workspaceId: _ignoredWorkspace, ...updateBody } = body;
    const parsed = parseTodoUpdate(ctx, updateBody);
    if (!parsed.ok) {
      sendError(res, 400, parsed.code, parsed.message);
      return;
    }
    const { workspaceId: _ignored, ...patch } = parsed.value;
    const row = ctx.db.todos.updateTodo(req.params.id, patch);
    if (!row) {
      sendError(res, 404, 'todo_not_found', 'todo not found');
      return;
    }
    ctx.db.misc.audit('todo_update_mcp', JSON.stringify({ id: row.id, runId: scope.run.id }));
    res.json({ ok: true, todo: todoDto(ctx, row) });
  });

  app.post('/api/internal/mcp/todos/:id/complete', (req, res) => {
    const scope = resolveScope(ctx, (req.body ?? {}).runId);
    if (!scope.ok) {
      sendError(res, scope.status, scope.code, scope.message);
      return;
    }
    const row = ctx.db.todos.updateTodo(req.params.id, { status: 'done' });
    if (!row) {
      sendError(res, 404, 'todo_not_found', 'todo not found');
      return;
    }
    ctx.db.misc.audit('todo_complete_mcp', JSON.stringify({ id: row.id, runId: scope.run.id }));
    res.json({ ok: true, todo: todoDto(ctx, row) });
  });

  app.post('/api/internal/mcp/todos/:id/delete', (req, res) => {
    const scope = resolveScope(ctx, (req.body ?? {}).runId);
    if (!scope.ok) {
      sendError(res, scope.status, scope.code, scope.message);
      return;
    }
    if (!ctx.db.todos.getTodo(req.params.id)) {
      sendError(res, 404, 'todo_not_found', 'todo not found');
      return;
    }
    ctx.db.todos.deleteTodo(req.params.id);
    ctx.db.misc.audit('todo_delete_mcp', JSON.stringify({ id: req.params.id, runId: scope.run.id }));
    res.json({ ok: true, id: req.params.id });
  });

  app.post('/api/internal/mcp/todos/:id/subtasks', (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const scope = resolveScope(ctx, body.runId);
    if (!scope.ok) {
      sendError(res, scope.status, scope.code, scope.message);
      return;
    }
    if (!ctx.db.todos.getTodo(req.params.id)) {
      sendError(res, 404, 'todo_not_found', 'todo not found');
      return;
    }
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title) {
      sendError(res, 400, 'bad_request', 'title is required');
      return;
    }
    ctx.db.todos.addTodoSubtask({ id: randomUUID(), todoId: req.params.id, title });
    res.status(201).json({ ok: true, todo: todoDto(ctx, ctx.db.todos.getTodo(req.params.id)!) });
  });

  app.post('/api/internal/mcp/todos/:id/subtasks/:subtaskId/toggle', (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const scope = resolveScope(ctx, body.runId);
    if (!scope.ok) {
      sendError(res, scope.status, scope.code, scope.message);
      return;
    }
    const existing = ctx.db.todos.getTodoSubtask(req.params.subtaskId);
    if (!existing || existing.todo_id !== req.params.id) {
      sendError(res, 404, 'subtask_not_found', 'subtask not found');
      return;
    }
    const done = typeof body.done === 'boolean' ? body.done : existing.done !== 1;
    ctx.db.todos.updateTodoSubtask(req.params.id, req.params.subtaskId, { done });
    res.json({ ok: true, todo: todoDto(ctx, ctx.db.todos.getTodo(req.params.id)!) });
  });

  app.post('/api/internal/mcp/todos/:id/subtasks/:subtaskId/delete', (req, res) => {
    const scope = resolveScope(ctx, (req.body ?? {}).runId);
    if (!scope.ok) {
      sendError(res, scope.status, scope.code, scope.message);
      return;
    }
    const existing = ctx.db.todos.getTodoSubtask(req.params.subtaskId);
    if (!existing || existing.todo_id !== req.params.id) {
      sendError(res, 404, 'subtask_not_found', 'subtask not found');
      return;
    }
    ctx.db.todos.deleteTodoSubtask(req.params.id, req.params.subtaskId);
    res.json({ ok: true, todo: todoDto(ctx, ctx.db.todos.getTodo(req.params.id)!) });
  });
}
