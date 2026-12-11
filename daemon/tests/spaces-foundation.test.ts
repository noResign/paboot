import fs from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';

import type { AppContext } from '../src/app/context';
import { Db, WorkspaceBuiltinLockedError } from '../src/db/db';
import { registerWorkspaceRoutes } from '../src/routes/workspaces';
import { LIFE_DEFINITION } from '../src/spaces/definitions';
import { ensureBuiltinSpaces } from '../src/spaces/ensure';
import {
  isBuiltinSpace,
  isPersonalSpace,
} from '../src/spaces/identity';
import type { SpaceDefinition } from '../src/types/spaces';

const dbs: Db[] = [];
const servers: Server[] = [];
const tmpDirs: string[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const db of dbs.splice(0)) db.close();
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function openDb(file = ':memory:'): Db {
  const db = new Db(file);
  dbs.push(db);
  return db;
}

function tmpRoot(prefix = 'paboot-spaces-'): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(root);
  return root;
}

function demoDefinition(overrides: Partial<SpaceDefinition> = {}): SpaceDefinition {
  return {
    schemaVersion: 1,
    key: 'demo',
    name: '示例空间',
    order: 100,
    family: 'dev',
    cwd: { base: 'dataDir', path: path.join('spaces', 'demo', 'workspace') },
    version: '1',
    holdDefault: false,
    ...overrides,
  };
}

async function startApi(db: Db): Promise<string> {
  const ctx = {
    db,
    config: { permissionMode: 'ask', host: '0.0.0.0', port: 4780, dataDir: '/tmp/paboot', tls: null },
  } as unknown as AppContext;
  const app = express();
  app.use(express.json());
  registerWorkspaceRoutes(app, ctx);
  const server = app.listen(0);
  servers.push(server);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('P0 built-in space foundation', () => {
  it('A: ensure + legacy cleanup are idempotent for a built-in dev space', () => {
    const dataDir = tmpRoot();
    const db = openDb();
    const definition = demoDefinition();

    let ensuredId: string | null = null;
    for (let round = 0; round < 3; round += 1) {
      const [ensured] = ensureBuiltinSpaces(db, [definition], { dataDir });
      db.workspaces.migrateLegacyBuiltinFallback();
      expect(ensured?.workspace.builtin_key).toBe('demo');
      expect(ensured?.workspace.is_builtin).toBe(1);
      expect(ensured?.workspace.path).toBe(
        fs.realpathSync(path.join(dataDir, 'spaces', 'demo', 'workspace')),
      );
      ensuredId ??= ensured!.workspace.id;
      expect(ensured?.workspace.id).toBe(ensuredId);
    }
    expect(db.workspaces.getWorkspaceByBuiltinKey('demo')?.id).toBe(ensuredId);
  });

  it('B: delete is locked at the DB layer, disable is allowed', () => {
    const dataDir = tmpRoot();
    const db = openDb();
    const [ensured] = ensureBuiltinSpaces(db, [demoDefinition()], { dataDir });
    const id = ensured!.workspace.id;

    expect(() => db.workspaces.deleteWorkspace(id)).toThrow(WorkspaceBuiltinLockedError);
    db.workspaces.updateWorkspace(id, { enabled: false });
    expect(db.workspaces.getWorkspace(id)?.enabled).toBe(0);
  });

  it('C: an old database without builtin columns migrates and keeps legacy semantics', () => {
    const root = tmpRoot('paboot-spaces-legacy-');
    const file = path.join(root, 'old.sqlite');
    const raw = new DatabaseSync(file);
    raw.exec(`
      CREATE TABLE workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        path TEXT NOT NULL UNIQUE,
        is_default INTEGER NOT NULL DEFAULT 0,
        is_builtin INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER NOT NULL
      );
    `);
    const insert = raw.prepare(
      `INSERT INTO workspaces (id, name, path, is_default, is_builtin, enabled, created_at, last_used_at)
       VALUES (?, ?, ?, 0, 1, 1, 1, 1)`,
    );
    insert.run('legacy-empty', '旧内置', path.join(root, 'empty'));
    insert.run('legacy-owned', '旧内置', path.join(root, 'owned'));
    raw.close();
    fs.mkdirSync(path.join(root, 'empty'), { recursive: true });
    fs.mkdirSync(path.join(root, 'owned'), { recursive: true });

    const db = openDb(file);
    db.sessions.createSession({
      id: 'session-1',
      runtime: 'claude',
      workspaceId: 'legacy-owned',
      permissionMode: 'ask',
      cwd: path.join(root, 'owned'),
    });
    db.workspaces.migrateLegacyBuiltinFallback();

    expect(db.workspaces.getWorkspace('legacy-empty')).toBeUndefined();
    expect(db.workspaces.getWorkspace('legacy-owned')?.is_builtin).toBe(0);
    expect(db.workspaces.getWorkspace('legacy-owned')?.name).toBe('旧内置');
  });

  it('D: a holdDefault built-in wins only when no user dev space exists', () => {
    const userDb = openDb();
    const dataDir = tmpRoot();
    ensureBuiltinSpaces(userDb, [LIFE_DEFINITION], { dataDir });
    ensureBuiltinSpaces(userDb, [demoDefinition({ holdDefault: true })], { dataDir });
    expect(userDb.workspaces.finalizeWorkspaceDefaults('ask')?.builtin_key).toBe('demo');

    const mixedDb = openDb();
    const mixedRoot = tmpRoot();
    const userSpace = mixedDb.workspaces.createWorkspace({ name: 'repo', path: mixedRoot });
    ensureBuiltinSpaces(mixedDb, [LIFE_DEFINITION], { dataDir: mixedRoot });
    ensureBuiltinSpaces(mixedDb, [demoDefinition({ holdDefault: true })], { dataDir: mixedRoot });
    expect(mixedDb.workspaces.finalizeWorkspaceDefaults('ask')?.id).toBe(userSpace.id);
  });

  it('D2: creating the first user workspace does not steal a held default', async () => {
    const dataDir = tmpRoot();
    const db = openDb();
    ensureBuiltinSpaces(db, [LIFE_DEFINITION], { dataDir });
    const [held] = ensureBuiltinSpaces(db, [demoDefinition({ holdDefault: true })], { dataDir });
    db.workspaces.setDefaultWorkspace(held!.workspace.id);
    const base = await startApi(db);
    const dir = path.join(dataDir, 'repo');
    fs.mkdirSync(dir, { recursive: true });

    const response = await fetch(`${base}/api/workspaces`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'repo', path: dir }),
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { workspace: { id: string; isDefault: boolean } };
    expect(body.workspace.isDefault).toBe(false);
    expect(db.workspaces.getWorkspace(body.workspace.id)?.is_default).toBe(0);
  });

  it('E: identity helpers keep management and personal semantics separate', () => {
    const builtinDev = { builtin_key: 'demo', family: 'dev' } as const;
    expect(isBuiltinSpace(builtinDev)).toBe(true);
    expect(isPersonalSpace(builtinDev)).toBe(false);

    const personal = { builtin_key: 'life', family: 'life' } as const;
    expect(isBuiltinSpace(personal)).toBe(true);
    expect(isPersonalSpace(personal)).toBe(true);

    const user = { builtin_key: null, family: 'dev' } as const;
    expect(isBuiltinSpace(user)).toBe(false);
    expect(isPersonalSpace(user)).toBe(false);
  });
});
