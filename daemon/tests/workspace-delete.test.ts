import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../src/app/context';
import { Db } from '../src/db/db';
import { registerWorkspaceRoutes } from '../src/routes/workspaces';

const dbs: Db[] = [];
const servers: Server[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise((resolve) => server.close(resolve));
  }
  for (const db of dbs.splice(0)) db.close();
});

function openDb(): Db {
  const db = new Db(':memory:');
  dbs.push(db);
  return db;
}

/** Serve the workspace routes with a stub permission manager (nothing else is touched). */
async function startApi(db: Db): Promise<string> {
  const ctx = { db, permissions: { clearSession: () => {} } } as unknown as AppContext;
  const app = express();
  app.use(express.json());
  registerWorkspaceRoutes(app, ctx);
  const server = app.listen(0);
  servers.push(server);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

interface Seeded {
  workspaceId: string;
  sessionId: string;
  runId: string;
}

/**
 * A **non-default** workspace holding one session with a run, an event, a
 * message and a grant. The startup workspace stays default, which is what the
 * delete-the-default test hands over to this one.
 */
function seedWorkspaceWithSession(db: Db): Seeded {
  const startup = db.workspaces.seedDefaultWorkspace(process.cwd(), 'ask');
  if (!startup) throw new Error('expected a seeded workspace');
  const workspace = db.workspaces.createWorkspace({ name: 'target', path: '/srv/target' });
  db.sessions.createSession({ id: 's-1', runtime: 'claude', workspaceId: workspace.id, permissionMode: 'ask', cwd: workspace.path });
  db.runs.createRun({ id: 'r-1', sessionId: 's-1', runtime: 'claude', model: null, prompt: 'hi', status: 'running' });
  db.runs.appendEvent('r-1', 1, 'text_delta', { type: 'text_delta', delta: 'hi' });
  db.messages.addMessage('s-1', 'user', 'hi');
  db.sessions.addPermissionGrant('s-1', 'Bash');
  db.workspaces.addWorkspaceDir(workspace.id, '/srv/granted');
  db.workspaces.addWorkspaceShortcut(workspace.id, '/srv/bookmark');
  return { workspaceId: workspace.id, sessionId: 's-1', runId: 'r-1' };
}

async function deleteWorkspace(base: string, id: string, cascade: boolean) {
  const response = await fetch(`${base}/api/workspaces/${id}?cascade=${cascade ? '1' : '0'}`, { method: 'DELETE' });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

describe('DELETE /api/workspaces/:id', () => {
  it('refuses a non-empty workspace without cascade', async () => {
    const db = openDb();
    const seeded = seedWorkspaceWithSession(db);
    const base = await startApi(db);

    const res = await deleteWorkspace(base, seeded.workspaceId, false);

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('workspace_not_empty');
    expect(res.body.sessionCount).toBe(1);
    // 什么都没动。
    expect(db.workspaces.getWorkspace(seeded.workspaceId)).toBeTruthy();
    expect(db.sessions.listSessions(seeded.workspaceId)).toHaveLength(1);
    expect(db.runs.listEvents(seeded.runId)).toHaveLength(1);
  });

  it('cascade deletes the workspace and everything under it', async () => {
    const db = openDb();
    const seeded = seedWorkspaceWithSession(db);
    const base = await startApi(db);

    const res = await deleteWorkspace(base, seeded.workspaceId, true);

    expect(res.status).toBe(200);
    expect(res.body.deletedSessions).toBe(1);
    expect(db.workspaces.getWorkspace(seeded.workspaceId)).toBeUndefined();
    expect(db.sessions.listSessions(seeded.workspaceId)).toEqual([]);
    expect(db.runs.getRun(seeded.runId)).toBeUndefined();
    expect(db.runs.listEvents(seeded.runId)).toEqual([]);
    expect(db.messages.listMessages(seeded.sessionId)).toEqual([]);
    expect(db.sessions.hasPermissionGrant(seeded.sessionId, 'Bash')).toBe(false);
    expect(db.workspaces.listWorkspaceDirs(seeded.workspaceId)).toEqual([]);
    expect(db.workspaces.listWorkspaceShortcuts(seeded.workspaceId)).toEqual([]);
  });

  // 默认工作区可以删：daemon 先把默认标志交给另一个启用的工作区（这里是 target）。
  it('deletes the default workspace by handing the default flag to another one', async () => {
    const db = openDb();
    const seeded = seedWorkspaceWithSession(db);
    const startup = db.workspaces.getDefaultWorkspace();
    if (!startup) throw new Error('expected a default workspace');
    db.sessions.createSession({ id: 's-2', runtime: 'claude', workspaceId: startup.id, permissionMode: 'ask', cwd: startup.path });
    const base = await startApi(db);

    const res = await deleteWorkspace(base, startup.id, true);

    expect(res.status).toBe(200);
    expect(db.workspaces.getWorkspace(startup.id)).toBeUndefined();
    expect(db.workspaces.getDefaultWorkspace()?.id).toBe(seeded.workspaceId);
  });

  it('honours builtin holdDefault when only built-ins remain', async () => {
    const db = openDb();
    const user = db.workspaces.createWorkspace({ name: 'user', path: '/srv/user', isDefault: true });
    db.workspaces.createWorkspace({ name: 'life', path: '/srv/life', builtinKey: 'life', family: 'life' });
    const held = db.workspaces.createWorkspace({
      name: 'held',
      path: '/srv/held',
      builtinKey: 'held',
      builtinHoldDefault: true,
    });
    // Make life the most recently used non-default workspace. The old first-enabled
    // fallback would pick it even though `held` declares itself the default holder.
    db.workspaces.touchWorkspace(db.workspaces.listWorkspaces().find((workspace) => workspace.builtin_key === 'life')!.id);
    const base = await startApi(db);

    const res = await deleteWorkspace(base, user.id, false);

    expect(res.status).toBe(200);
    expect(db.workspaces.getDefaultWorkspace()?.id).toBe(held.id);
  });

  // 没有别的落点时仍然拒删——这条保证「零工作区」不可达。
  it('refuses to delete the last remaining workspace', async () => {
    const db = openDb();
    const startup = db.workspaces.seedDefaultWorkspace(process.cwd(), 'ask');
    if (!startup) throw new Error('expected a seeded workspace');
    const base = await startApi(db);

    const res = await deleteWorkspace(base, startup.id, true);

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('workspace_is_default');
    expect(db.workspaces.getWorkspace(startup.id)).toBeTruthy();
  });

  it('deletes a non-empty non-default workspace with cascade only', async () => {
    const db = openDb();
    const seeded = seedWorkspaceWithSession(db);
    const base = await startApi(db);

    expect((await deleteWorkspace(base, seeded.workspaceId, false)).status).toBe(409);
    expect((await deleteWorkspace(base, seeded.workspaceId, true)).status).toBe(200);
    expect(db.workspaces.getWorkspace(seeded.workspaceId)).toBeUndefined();
  });

  it('deletes an empty non-default workspace', async () => {
    const db = openDb();
    const startup = db.workspaces.seedDefaultWorkspace(process.cwd(), 'ask');
    if (!startup) throw new Error('expected a seeded workspace');
    const workspace = db.workspaces.createWorkspace({ name: 'empty', path: '/srv/empty' });
    const base = await startApi(db);

    const res = await deleteWorkspace(base, workspace.id, false);

    expect(res.status).toBe(200);
    expect(res.body.deletedSessions).toBe(0);
    expect(db.workspaces.listWorkspaces().map((w) => w.id)).toEqual([startup.id]);
  });
});
