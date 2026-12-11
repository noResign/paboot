import fs from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../src/app/context';
import { Db } from '../src/db/db';
import { registerConfigRoutes } from '../src/routes/config';
import { registerWorkspaceRoutes } from '../src/routes/workspaces';

const dbs: Db[] = [];
const servers: Server[] = [];
const tmpDirs: string[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise((resolve) => server.close(resolve));
  }
  for (const db of dbs.splice(0)) db.close();
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function openDb(): Db {
  const db = new Db(':memory:');
  dbs.push(db);
  return db;
}

function tmpRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'paboot-p02-'));
  tmpDirs.push(root);
  return root;
}

function tmpDir(name: string): string {
  const dir = path.join(tmpRoot(), name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function seedDev(db: Db) {
  const ws = db.workspaces.seedDefaultWorkspace(tmpDir('repo'), 'ask');
  if (!ws) throw new Error('expected seedDefaultWorkspace to create a workspace');
  return ws;
}

async function startApi(db: Db): Promise<string> {
  const ctx = {
    db,
    permissions: { clearSession: () => {} },
    config: { permissionMode: 'ask', host: '0.0.0.0', port: 4780, dataDir: '/tmp/paboot', tls: null },
  } as unknown as AppContext;
  const app = express();
  app.use(express.json());
  registerWorkspaceRoutes(app, ctx);
  registerConfigRoutes(app, ctx);
  const server = app.listen(0);
  servers.push(server);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('P0.2 data model', () => {
  it('fills D35 defaults for new workspaces and sessions', () => {
    const db = openDb();
    const ws = seedDev(db);

    expect(ws.family).toBe('dev');
    expect(ws.profile_mode).toBe('portable');
    expect(ws.life_readable).toBe(0);

    db.sessions.createSession({
      id: 's-1',
      runtime: 'claude',
      workspaceId: ws.id,
      permissionMode: 'ask',
      cwd: ws.path,
    });
    const session = db.sessions.getSession('s-1');
    expect(session?.end_id).toBeNull();
    expect(session?.memory_mode).toBe('normal');
  });

  it('ensures exactly one built-in life workspace and one life end', () => {
    const db = openDb();
    const dataDir = tmpRoot();

    const first = db.ends.ensureLifeWorkspace(dataDir);
    expect(first.workspace.family).toBe('life');
    expect(first.workspace.name).toBe('个人空间');
    expect(first.workspace.is_builtin).toBe(1);
    expect(first.workspace.profile_mode).toBe('portable');
    const runtimePath = path.join(dataDir, 'spaces', 'life', 'workspace');
    expect(first.workspace.path).toBe(fs.realpathSync(runtimePath));
    expect(first.end.family).toBe('life');
    expect(first.end.kind).toBe('life');
    expect(first.end.status).toBe('active');

    const second = db.ends.ensureLifeWorkspace(dataDir);
    expect(second.workspace.id).toBe(first.workspace.id);
    expect(second.end.id).toBe(first.end.id);
    expect(db.ends.listEnds(first.workspace.id)).toHaveLength(1);
  });

  it('migrates the old default life display name without overriding custom names', () => {
    const db = openDb();
    const lifePath = path.join(tmpRoot(), 'life');
    const first = db.ends.ensureLifeWorkspace(lifePath);
    db.workspaces.updateWorkspace(first.workspace.id, { name: '生活' });

    expect(db.ends.ensureLifeWorkspace(lifePath).workspace.name).toBe('个人空间');

    db.workspaces.updateWorkspace(first.workspace.id, { name: '我的空间' });
    expect(db.ends.ensureLifeWorkspace(lifePath).workspace.name).toBe('我的空间');
  });

  it('rejects ends whose family does not match the workspace', () => {
    const db = openDb();
    const dev = seedDev(db);
    const life = db.ends.ensureLifeWorkspace(path.join(tmpRoot(), 'life'));

    expect(() =>
      db.ends.createEnd({ workspaceId: dev.id, family: 'life', kind: 'life', name: '个人空间' }),
    ).toThrow(/end family mismatch/);
    expect(() =>
      db.ends.createEnd({ workspaceId: life.workspace.id, family: 'dev', kind: 'android', name: 'app' }),
    ).toThrow(/end family mismatch/);
    // A missing workspace must fail too, not silently create a dangling end.
    expect(() =>
      db.ends.createEnd({ workspaceId: 'missing', family: 'dev', kind: 'android', name: 'ghost' }),
    ).toThrow(/end family mismatch/);

    expect(db.ends.createEnd({ workspaceId: dev.id, family: 'dev', kind: 'android', name: 'app' }).id).toBeTruthy();
  });

  it('allows only one life end per workspace', () => {
    const db = openDb();
    const life = db.ends.ensureLifeWorkspace(path.join(tmpRoot(), 'life'));

    expect(() =>
      db.ends.createEnd({ workspaceId: life.workspace.id, family: 'life', kind: 'life', name: 'second' }),
    ).toThrow();
    expect(db.ends.listEnds(life.workspace.id)).toHaveLength(1);
  });

  it('cleans ends when a dev workspace is deleted', () => {
    const db = openDb();
    const dev = seedDev(db);
    db.ends.createEnd({ workspaceId: dev.id, family: 'dev', kind: 'android', name: 'app' });

    db.workspaces.deleteWorkspace(dev.id);

    expect(db.workspaces.getWorkspace(dev.id)).toBeUndefined();
    expect(db.ends.listEnds(dev.id)).toEqual([]);
  });

  it('keeps the life workspace and every dev workspace visible', () => {
    const db = openDb();
    const dev = seedDev(db);
    const life = db.ends.ensureLifeWorkspace(path.join(tmpRoot(), 'life'));
    const visible = db.workspaces.listVisibleWorkspaces().map((w) => w.id);
    expect(visible).toEqual(expect.arrayContaining([dev.id, life.workspace.id]));
  });

  it('creates the memory settings and outbox tables', () => {
    const file = path.join(tmpRoot(), 'paboot.sqlite');
    const db = new Db(file);
    db.close();

    const raw = new DatabaseSync(file);
    const tables = (raw.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as unknown as {
      name: string;
    }[]).map((row) => row.name);
    raw.close();

    expect(tables).toEqual(
      expect.arrayContaining([
        'ends',
        'end_roots',
        'memory_settings',
        'notification_outbox',
        'deletion_outbox',
      ]),
    );
  });

  it('allows the life workspace to be default and deactivated, but protects it from delete', async () => {
    const db = openDb();
    const life = db.ends.ensureLifeWorkspace(path.join(tmpRoot(), 'life'));
    const base = await startApi(db);

    const list = (await (await fetch(`${base}/api/workspaces`)).json()) as {
      workspaces: {
        id: string;
        family?: string;
        profileMode?: string;
        lifeReadable?: boolean;
      }[];
    };
    const dto = list.workspaces.find((w) => w.id === life.workspace.id);
    expect(dto?.family).toBe('life');
    expect(dto?.profileMode).toBe('portable');
    expect(dto?.lifeReadable).toBe(false);

    const patch = (body: unknown) =>
      fetch(`${base}/api/workspaces/${life.workspace.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

    expect((await patch({ enabled: false })).status).toBe(200);
    expect(db.workspaces.getWorkspace(life.workspace.id)?.enabled).toBe(0);
    expect((await patch({ enabled: true })).status).toBe(200);
    expect((await patch({ isDefault: true })).status).toBe(200);
    expect((await patch({ name: '个人空间' })).status).toBe(200);

    expect((await fetch(`${base}/api/workspaces/${life.workspace.id}`, { method: 'DELETE' })).status).toBe(409);

    // Extra dirs are allowed for life too: they widen the same access the dev
    // workspaces get; only deletion is restricted once the space exists.
    const extra = tmpDir('extra');
    const addDir = await fetch(`${base}/api/workspaces/${life.workspace.id}/dirs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: extra }),
    });
    expect(addDir.status).toBe(201);
    expect(((await addDir.json()) as { dirs: string[] }).dirs).toEqual([fs.realpathSync(extra)]);

    const removeDir = await fetch(`${base}/api/workspaces/${life.workspace.id}/dirs`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: extra }),
    });
    expect(removeDir.status).toBe(200);

    const cfg = await fetch(`${base}/api/config`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ defaultWorkspaceId: life.workspace.id }),
    });
    expect(cfg.status).toBe(200);
  });
});

describe('peer schema migration (P3)', () => {
  it('opens a P3.1 database whose peers table predates server_id', () => {
    const file = path.join(tmpRoot(), 'paboot.sqlite');
    // P3.1 shipped `peers` without server_id / remote_agent_id and with a
    // machine-wide row per peer. Indexing server_id before the ALTER would
    // fail the whole constructor with "no such column: server_id".
    const legacy = new DatabaseSync(file);
    legacy.exec(`
      CREATE TABLE peers (
        id          TEXT PRIMARY KEY,
        direction   TEXT NOT NULL,
        label       TEXT NOT NULL DEFAULT '',
        base_url    TEXT NOT NULL,
        fingerprint TEXT,
        token_cipher TEXT,
        last_seen_at INTEGER,
        created_at  INTEGER NOT NULL
      );
      CREATE INDEX idx_peers_direction ON peers (direction, created_at DESC);
      INSERT INTO peers (id, direction, label, base_url, created_at)
        VALUES ('peer-1', 'in', 'old', 'http://127.0.0.1:4780', 1);
    `);
    legacy.close();

    const db = new Db(file);
    dbs.push(db);
    const row = db.peers.getPeer('peer-1');
    expect(row?.server_id).toBe('peer-1');
    expect(row?.remote_agent_id).toBeNull();
    db.close();
    dbs.splice(dbs.indexOf(db), 1);

    // A second boot on the migrated file must stay a no-op.
    const reopened = new Db(file);
    dbs.push(reopened);
    expect(reopened.peers.listPeers().map((peer) => peer.id)).toEqual(['peer-1']);
  });
});

describe('agents schema migration (panel scope)', () => {
  it('rebuilds a legacy agents table without losing columns this tree no longer names', () => {
    const file = path.join(tmpRoot(), 'paboot.sqlite');
    // Older builds carried tools_allow/tools_deny. The rebuild only changes the
    // UNIQUE constraint, so deriving agents_new from the live CREATE TABLE is
    // what keeps those columns (and their data) alive.
    const legacy = new DatabaseSync(file);
    legacy.exec(`
      CREATE TABLE agents (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        name TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        avatar TEXT,
        kind TEXT NOT NULL,
        runtime TEXT,
        peer_id TEXT,
        remote_agent_id TEXT,
        model TEXT,
        model_parameters TEXT,
        instructions TEXT NOT NULL DEFAULT '',
        cwd TEXT,
        extra_dirs TEXT,
        read_only INTEGER NOT NULL DEFAULT 0,
        permission_ceiling TEXT NOT NULL DEFAULT 'ask',
        tools_allow TEXT,
        tools_deny TEXT,
        skills TEXT,
        budget_json TEXT,
        heavy INTEGER NOT NULL DEFAULT 0,
        is_implicit INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1,
        version INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE (workspace_id, name)
      );
      INSERT INTO agents (id, workspace_id, name, kind, tools_allow, created_at, updated_at)
        VALUES ('a1', 'w1', 'old', 'runtime', 'Read', 1, 1);
    `);
    legacy.close();

    const db = new Db(file);
    dbs.push(db);
    expect((db.agents.getAgent('a1') as unknown as { tools_allow?: string })?.tools_allow).toBe('Read');
    db.close();
    dbs.splice(dbs.indexOf(db), 1);

    const raw = new DatabaseSync(file);
    expect(raw.prepare(`SELECT sql FROM sqlite_master WHERE name = 'agents'`).get()).toBeTruthy();
    const indexes = (
      raw.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'agents'`).all() as unknown as {
        name: string;
      }[]
    ).map((index) => index.name);
    expect(indexes).toEqual(expect.arrayContaining(['ux_agents_workspace_name', 'ux_agents_panel_name']));
    raw.close();

    // A second boot on the migrated file must stay a no-op.
    const reopened = new Db(file);
    dbs.push(reopened);
    expect(reopened.agents.getAgent('a1')?.name).toBe('old');
  });
});
