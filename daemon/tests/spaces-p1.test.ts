import fs from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';

import type { AppContext } from '../src/app/context';
import { Db } from '../src/db/db';
import { createKnowledgeStore, KnowledgeStore } from '../src/knowledge/store';
import { PermissionManager } from '../src/permissions/permissions';
import { registerSessionRoutes } from '../src/routes/sessions';
import { registerWorkspaceRoutes } from '../src/routes/workspaces';
import { BUNDLED_SPACES_DIR } from '../src/spaces/bundled';
import { ensureBuiltinSpaces } from '../src/spaces/ensure';
import { loadSpaceDefinitions } from '../src/spaces/load';
import { readSpaceMarker } from '../src/spaces/seed';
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

function openDb(): Db {
  const db = new Db(':memory:');
  dbs.push(db);
  return db;
}

function tmpRoot(prefix = 'paboot-spaces-p1-'): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(root);
  return root;
}

function writeDefinition(
  sourceRoot: string,
  key: string,
  overrides: Record<string, unknown> = {},
  content: { workspace?: string; conventions?: Record<string, string>; knowledge?: Record<string, string> } = {},
): string {
  const dir = path.join(sourceRoot, 'spaces', key);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'space.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        key,
        name: '示例空间',
        family: 'dev',
        cwd: 'workspace',
        version: '1.0.0',
        ...overrides,
      },
      null,
      2,
    ),
  );
  if (content.workspace !== undefined) {
    fs.mkdirSync(path.join(dir, 'content'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'content', 'WORKSPACE.md'), content.workspace);
  }
  for (const [sub, files] of [
    ['conventions', content.conventions ?? {}],
    ['knowledge', content.knowledge ?? {}],
  ] as const) {
    fs.mkdirSync(path.join(dir, 'content', sub), { recursive: true });
    for (const [name, body] of Object.entries(files)) {
      fs.writeFileSync(path.join(dir, 'content', sub, name), body);
    }
  }
  return dir;
}

function load(sourceRoot: string): SpaceDefinition[] {
  return loadSpaceDefinitions([path.join(sourceRoot, 'spaces')]);
}

function knowledgeFor(db: Db, dataDir: string): KnowledgeStore {
  return new KnowledgeStore(dataDir, {
    rootForWorkspace: (workspaceId) => {
      const workspace = db.workspaces.getWorkspace(workspaceId);
      return workspace?.builtin_key ? workspace.path : undefined;
    },
  });
}

async function startApi(db: Db, dataDir: string): Promise<string> {
  const ctx = {
    db,
    knowledge: knowledgeFor(db, dataDir),
    permissions: new PermissionManager(60_000),
    config: { permissionMode: 'ask', host: '0.0.0.0', port: 4780, dataDir, tls: null },
  } as unknown as AppContext;
  const app = express();
  app.use(express.json());
  registerWorkspaceRoutes(app, ctx);
  registerSessionRoutes(app, ctx);
  const server = app.listen(0);
  servers.push(server);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('P1 space definitions', () => {
  it('loads valid definitions and skips reserved / malformed ones', () => {
    const source = tmpRoot();
    writeDefinition(source, 'demo');
    writeDefinition(source, 'life');
    writeDefinition(source, 'bad-family', { family: 'life' });
    writeDefinition(source, 'bad-schema', { schemaVersion: 2 });
    writeDefinition(source, 'parent-cwd', { cwd: '../outside' });
    writeDefinition(source, 'absolute-cwd', { cwd: tmpRoot() });
    writeDefinition(source, 'root-cwd', { cwd: '.' });
    writeDefinition(source, 'nested-cwd', { cwd: 'content/knowledge' });
    writeDefinition(source, 'escape', { content: { knowledge: '../outside' } });

    const definitions = load(source);
    expect(definitions.map((def) => def.key).sort()).toEqual(['demo', 'nested-cwd']);
    const demo = definitions.find((definition) => definition.key === 'demo');
    const nested = definitions.find((definition) => definition.key === 'nested-cwd');
    expect(demo?.sourceDir).toBe(fs.realpathSync(path.join(source, 'spaces', 'demo')));
    expect(nested?.cwd).toEqual({
      base: 'dataDir',
      path: path.join('spaces', 'nested-cwd', 'content', 'knowledge'),
    });
    expect(fs.existsSync(path.join(BUNDLED_SPACES_DIR, 'README.md'))).toBe(true);
    const bundled = loadSpaceDefinitions([BUNDLED_SPACES_DIR]);
    expect(bundled[0]).toMatchObject({
      key: 'life',
      name: '个人空间',
      family: 'life',
      order: 0,
      cwd: { base: 'dataDir', path: 'spaces/life/workspace' },
    });
    expect(bundled[0]?.content?.workspace).toBe(
      path.join(fs.realpathSync(BUNDLED_SPACES_DIR), 'life', 'content', 'WORKSPACE.md'),
    );
  });

  it('loads a shipped command directory and rejects unsafe ones', () => {
    const source = tmpRoot();
    const demoDir = writeDefinition(source, 'demo', { bin: 'bin' });
    fs.mkdirSync(path.join(demoDir, 'bin'), { recursive: true });
    writeDefinition(source, 'plain');
    writeDefinition(source, 'missing-bin', { bin: 'bin' });
    writeDefinition(source, 'escape-bin', { bin: '../bin' });
    writeDefinition(source, 'file-bin', { bin: 'space.json' });

    const definitions = load(source);
    expect(definitions.find((definition) => definition.key === 'demo')?.bin).toBe(
      fs.realpathSync(path.join(demoDir, 'bin')),
    );
    // A definition without `bin` ships no commands.
    expect(definitions.find((definition) => definition.key === 'plain')?.bin).toBeUndefined();
    expect(definitions.some((definition) => definition.key === 'missing-bin')).toBe(false);
    expect(definitions.some((definition) => definition.key === 'escape-bin')).toBe(false);
    expect(definitions.some((definition) => definition.key === 'file-bin')).toBe(false);
    const bundled = loadSpaceDefinitions([BUNDLED_SPACES_DIR]);
    expect(bundled[0]?.bin).toBeUndefined();
  });

  it('seeds shipped documents once and never overwrites a user edit', () => {
    const source = tmpRoot();
    const dataDir = tmpRoot();
    writeDefinition(
      source,
      'demo',
      {},
      {
        workspace: '# Demo\n\ncompany rules\n',
        conventions: { 'branch.md': '# Branch\n\nmain only\n' },
        knowledge: { 'notes.md': '# Notes\n\nhello\n' },
      },
    );
    const db = openDb();
    const knowledge = knowledgeFor(db, dataDir);
    let definition = load(source)[0]!;

    const [first] = ensureBuiltinSpaces(db, [definition], { dataDir, knowledge });
    const workspaceId = first!.workspace.id;
    const root = knowledge.root(workspaceId);
    const workspaceDoc = path.join(root, 'WORKSPACE.md');
    const relativeDoc = path.relative(first!.workspace.path, workspaceDoc).split(path.sep).join('/');
    expect(fs.readFileSync(workspaceDoc, 'utf8')).toContain('company rules');
    for (const fileName of ['CLAUDE.md', 'AGENTS.md']) {
      const body = fs.readFileSync(path.join(first!.workspace.path, fileName), 'utf8');
      expect(body).toContain('完整规则');
      expect(body).toContain(relativeDoc);
    }
    expect(fs.readFileSync(path.join(root, 'conventions', 'branch.md'), 'utf8')).toContain('main only');
    expect(fs.readFileSync(path.join(root, 'knowledge', 'notes.md'), 'utf8')).toContain('hello');

    fs.writeFileSync(path.join(root, 'conventions', 'branch.md'), '# Branch\n\nuser edit\n');
    fs.writeFileSync(workspaceDoc, '# Demo\n\nuser workspace edit\n');
    fs.writeFileSync(path.join(first!.workspace.path, 'CLAUDE.md'), '@custom.md\n');
    writeDefinition(source, 'demo', { version: '2.0.0' });
    definition = load(source)[0]!;
    ensureBuiltinSpaces(db, [definition], { dataDir, knowledge });
    expect(fs.readFileSync(path.join(root, 'conventions', 'branch.md'), 'utf8')).toContain('user edit');
    expect(fs.readFileSync(workspaceDoc, 'utf8')).toContain('user workspace edit');
    expect(fs.readFileSync(path.join(first!.workspace.path, 'CLAUDE.md'), 'utf8')).toBe('@custom.md\n');
    // A user-owned instruction file is never overwritten by seeding.

    expect(readSpaceMarker(root)?.version).toBe('2.0.0');
  });

  it('puts built-in knowledge in the space cwd and keeps user roots isolated', () => {
    const source = tmpRoot();
    const dataDir = tmpRoot();
    writeDefinition(
      source,
      'demo',
      {},
      { workspace: '# Demo rules\n', conventions: { 'branch.md': '# Branch\n' } },
    );
    const db = openDb();
    const knowledge = createKnowledgeStore(dataDir, (workspaceId) => {
      const workspace = db.workspaces.getWorkspace(workspaceId);
      return workspace
        ? { builtinKey: workspace.builtin_key, path: workspace.path }
        : undefined;
    });

    const [first] = ensureBuiltinSpaces(db, [load(source)[0]!], { dataDir, knowledge });
    const builtin = first!.workspace;
    expect(knowledge.root(builtin.id)).toBe(builtin.path);
    expect(fs.readFileSync(path.join(builtin.path, 'WORKSPACE.md'), 'utf8')).toContain('Demo rules');
    expect(fs.readFileSync(path.join(builtin.path, 'conventions', 'branch.md'), 'utf8')).toContain('Branch');

    const user = db.workspaces.createWorkspace({ name: 'repo', path: tmpRoot('paboot-spaces-repo-') });
    expect(knowledge.root(user.id)).toBe(path.join(dataDir, 'workspaces', user.id));
  });

  it('migrates the definition name only while the user has not renamed it', () => {
    const source = tmpRoot();
    const dataDir = tmpRoot();
    writeDefinition(source, 'demo', { name: '旧名字' });
    const db = openDb();
    const knowledge = knowledgeFor(db, dataDir);
    const [first] = ensureBuiltinSpaces(db, [load(source)[0]!], { dataDir, knowledge });
    const id = first!.workspace.id;

    writeDefinition(source, 'demo', { name: '新名字' });
    expect(
      ensureBuiltinSpaces(db, [load(source)[0]!], { dataDir, knowledge })[0]?.workspace.name,
    ).toBe('新名字');

    db.workspaces.updateWorkspace(id, { name: '我的名字' });
    writeDefinition(source, 'demo', { name: '再改一次' });
    expect(
      ensureBuiltinSpaces(db, [load(source)[0]!], { dataDir, knowledge })[0]?.workspace.name,
    ).toBe('我的名字');
  });

  it('uses the definition cwd and keeps it immutable', async () => {
    const source = tmpRoot();
    const dataDir = tmpRoot();
    writeDefinition(source, 'demo');
    const db = openDb();
    const knowledge = knowledgeFor(db, dataDir);
    const [ensured] = ensureBuiltinSpaces(db, [load(source)[0]!], { dataDir, knowledge });
    const id = ensured!.workspace.id;
    const fixedCwd = fs.realpathSync(path.join(dataDir, 'spaces', 'demo', 'workspace'));
    expect(ensured!.workspace.path).toBe(fixedCwd);
    expect(fs.statSync(fixedCwd).isDirectory()).toBe(true);

    const base = await startApi(db, dataDir);
    const repo = path.join(tmpRoot(), 'repo');
    fs.mkdirSync(repo, { recursive: true });

    const changed = await fetch(`${base}/api/workspaces/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: repo, isDefault: true }),
    });
    expect(changed.status).toBe(409);
    expect(((await changed.json()) as { code: string }).code).toBe('workspace_path_locked');
    expect(db.workspaces.getWorkspace(id)?.is_default).toBe(0);

    db.sessions.createSession({
      id: 'session-1',
      runtime: 'claude',
      workspaceId: id,
      permissionMode: 'ask',
      cwd: fixedCwd,
    });

    const extra = await fetch(`${base}/api/workspaces/${id}/dirs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: repo }),
    });
    expect(extra.status).toBe(201);
    expect(db.workspaces.listWorkspaceDirs(id)).toEqual([fs.realpathSync(repo)]);
    expect(db.workspaces.getWorkspace(id)?.path).toBe(fixedCwd);
  });
});
