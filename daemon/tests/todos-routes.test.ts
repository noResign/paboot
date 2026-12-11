import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../src/app/context';
import { Db } from '../src/db/db';
import { registerMcpTodoRoutes } from '../src/routes/mcp-todos';
import { registerTodoRoutes } from '../src/routes/todos';

const servers: Server[] = [];
const dbs: Db[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
  for (const db of dbs.splice(0)) db.close();
});

async function setup() {
  const db = new Db(':memory:');
  dbs.push(db);
  const workspace = db.workspaces.createWorkspace({ name: 'demo', path: '/tmp/paboot-todos' });
  const session = db.sessions.createSession({
    id: 'session-1',
    runtime: 'claude',
    workspaceId: workspace.id,
    permissionMode: 'ask',
    cwd: workspace.path,
  });
  db.runs.createRun({
    id: 'run-1',
    sessionId: session.id,
    runtime: 'claude',
    model: null,
    prompt: 'hello',
    status: 'succeeded',
    trigger: 'user',
  });

  const app = express();
  app.use(express.json());
  const ctx = { db } as unknown as AppContext;
  registerTodoRoutes(app, ctx);
  registerMcpTodoRoutes(app, ctx);
  const server = app.listen(0);
  servers.push(server);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  return {
    db,
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    workspaceId: workspace.id,
  };
}

async function json(res: Response): Promise<any> {
  return res.json();
}

describe('todo routes', () => {
  it('creates a user todo with tags and subtasks', async () => {
    const h = await setup();
    const res = await fetch(`${h.base}/api/todos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '  ship the feature  ',
        dueAt: '2026-12-01T09:00:00Z',
        priority: 'high',
        tags: ['work', 'work', ' release '],
        subtasks: ['write code', 'write tests'],
      }),
    });
    expect(res.status).toBe(201);
    const body = await json(res);
    expect(body.todo).toMatchObject({
      title: 'ship the feature',
      priority: 'high',
      status: 'open',
      source: 'user',
      workspaceId: null,
      tags: ['release', 'work'],
    });
    expect(body.todo.dueAt).toBe(Date.parse('2026-12-01T09:00:00Z'));
    expect(body.todo.subtasks.map((s: { title: string; done: boolean }) => s.title)).toEqual([
      'write code',
      'write tests',
    ]);
    expect(body.todo.subtasks.every((s: { done: boolean }) => !s.done)).toBe(true);
  });

  it('validates input', async () => {
    const h = await setup();
    const missing = await fetch(`${h.base}/api/todos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '   ' }),
    });
    expect(missing.status).toBe(400);

    const badPriority = await fetch(`${h.base}/api/todos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'x', priority: 'urgent' }),
    });
    expect(badPriority.status).toBe(400);

    const badWorkspace = await fetch(`${h.base}/api/todos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'x', workspaceId: 'nope' }),
    });
    expect(badWorkspace.status).toBe(400);
  });

  it('lists, filters, updates, and deletes', async () => {
    const h = await setup();
    const first = await (
      await fetch(`${h.base}/api/todos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'a', priority: 'low', tags: ['home'], workspaceId: h.workspaceId }),
      })
    ).json();
    await fetch(`${h.base}/api/todos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'b', priority: 'high' }),
    });

    // Default order: high priority first.
    let list = await json(await fetch(`${h.base}/api/todos`));
    expect(list.todos.map((t: { title: string }) => t.title)).toEqual(['b', 'a']);

    // Filter by tag and workspace.
    list = await json(await fetch(`${h.base}/api/todos?tag=home`));
    expect(list.todos.map((t: { title: string }) => t.title)).toEqual(['a']);
    list = await json(await fetch(`${h.base}/api/todos?workspaceId=${h.workspaceId}`));
    expect(list.todos).toHaveLength(1);

    // Update priority/status/tags (tags replace).
    const updated = await (
      await fetch(`${h.base}/api/todos/${first.todo.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'done', priority: 'high', tags: ['done'] }),
      })
    ).json();
    expect(updated.todo).toMatchObject({ status: 'done', priority: 'high', tags: ['done'] });
    expect(updated.todo.completedAt).toBeTypeOf('number');

    // Done items sort last regardless of priority.
    list = await json(await fetch(`${h.base}/api/todos?status=open`));
    expect(list.todos.map((t: { title: string }) => t.title)).toEqual(['b']);

    const del = await fetch(`${h.base}/api/todos/${first.todo.id}`, { method: 'DELETE' });
    expect(del.status).toBe(200);
    list = await json(await fetch(`${h.base}/api/todos`));
    expect(list.todos.map((t: { title: string }) => t.title)).toEqual(['b']);
  });

  it('manages subtasks', async () => {
    const h = await setup();
    const created = await (
      await fetch(`${h.base}/api/todos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'parent' }),
      })
    ).json();
    const todoId = created.todo.id;

    const added = await (
      await fetch(`${h.base}/api/todos/${todoId}/subtasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'step 1' }),
      })
    ).json();
    expect(added.todo.subtasks).toHaveLength(1);
    const subtaskId = added.subtask.id;

    const toggled = await (
      await fetch(`${h.base}/api/todos/${todoId}/subtasks/${subtaskId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ done: true }),
      })
    ).json();
    expect(toggled.todo.subtasks[0]).toMatchObject({ id: subtaskId, done: true });

    const removed = await (
      await fetch(`${h.base}/api/todos/${todoId}/subtasks/${subtaskId}`, { method: 'DELETE' })
    ).json();
    expect(removed.todo.subtasks).toHaveLength(0);
  });

  it('returns distinct tags for suggestions', async () => {
    const h = await setup();
    await fetch(`${h.base}/api/todos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'a', tags: ['x', 'y'] }),
    });
    const tags = await json(await fetch(`${h.base}/api/todos/tags`));
    expect(tags.tags).toEqual(['x', 'y']);
  });
});

describe('agent-facing todo routes', () => {
  it('creates an AI todo tagged with the calling workspace', async () => {
    const h = await setup();
    const res = await fetch(`${h.base}/api/internal/mcp/todos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        runId: 'run-1',
        title: 'call the dentist',
        dueAt: '2026-12-02T10:00:00Z',
        tags: ['health'],
        // A prompt-injected agent must not choose a foreign origin workspace.
        workspaceId: 'something-else',
      }),
    });
    expect(res.status).toBe(201);
    const body = await json(res);
    expect(body.todo).toMatchObject({
      title: 'call the dentist',
      source: 'ai',
      workspaceId: h.workspaceId,
    });
    expect(body.todo.sourceSessionId).toBe('session-1');
  });

  it('lists open todos globally and completes/deletes', async () => {
    const h = await setup();
    // A user todo in a second workspace still shows up in the global list.
    const other = h.db.workspaces.createWorkspace({ name: 'other', path: '/tmp/paboot-todos-other' });
    h.db.todos.createTodo({ id: 'user-1', title: 'user item', source: 'user', workspaceId: other.id });

    const created = await (
      await fetch(`${h.base}/api/internal/mcp/todos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ runId: 'run-1', title: 'ai item' }),
      })
    ).json();

    let list = await json(await fetch(`${h.base}/api/internal/mcp/todos?runId=run-1`));
    expect(list.todos.map((t: { title: string }) => t.title).sort()).toEqual(['ai item', 'user item']);

    const completed = await (
      await fetch(`${h.base}/api/internal/mcp/todos/${created.todo.id}/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ runId: 'run-1' }),
      })
    ).json();
    expect(completed.todo.status).toBe('done');

    list = await json(await fetch(`${h.base}/api/internal/mcp/todos?runId=run-1&status=all`));
    expect(list.todos).toHaveLength(2);

    const del = await fetch(`${h.base}/api/internal/mcp/todos/user-1/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runId: 'run-1' }),
    });
    expect(del.status).toBe(200);
    expect(h.db.todos.getTodo('user-1')).toBeUndefined();
  });

  it('rejects an unknown run', async () => {
    const h = await setup();
    const res = await fetch(`${h.base}/api/internal/mcp/todos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runId: 'nope', title: 'x' }),
    });
    expect(res.status).toBe(404);
  });
});
