import fs from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../src/app/context';
import { Db } from '../src/db/db';
import { requireAuth, requireRolePolicy } from '../src/http/auth';
import { MemoryStore } from '../src/memory/store/index';
import { registerMemoryRoutes } from '../src/routes/memory';

const dbs: Db[] = [];
const stores: MemoryStore[] = [];
const servers: Server[] = [];
const dirs: string[] = [];

const OP_TOKEN = 'op-token-123';
const AGENT_TOKEN = 'agent-token-456';
const SERVER_TOKEN = 'server-token-789';

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const store of stores.splice(0)) store.close();
  for (const db of dbs.splice(0)) db.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tmpDir(name: string): string {
  const raw = fs.mkdtempSync(path.join(os.tmpdir(), `paboot-${name}-`));
  const real = fs.realpathSync(raw);
  dirs.push(real);
  return real;
}

async function setup() {
  const db = new Db(':memory:');
  dbs.push(db);
  const store = new MemoryStore(tmpDir('routes'));
  stores.push(store);
  const { workspace: life } = db.workspaces.ensureLifeWorkspace(tmpDir('life'));
  db.workspaces.putMemorySettings(life.id, { enabled: true, injectionEnabled: true, providerOverride: null });
  const dev = db.workspaces.createWorkspace({
    name: 'repo',
    path: tmpDir('repo'),
  });
  const ctx = {
    db,
    memory: store,
    config: {
      token: OP_TOKEN,
      agentToken: AGENT_TOKEN,
      serverToken: SERVER_TOKEN,
      memoryModel: null,
    },
  } as unknown as AppContext;

  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    requireAuth(OP_TOKEN, {
      agentToken: AGENT_TOKEN,
      serverToken: SERVER_TOKEN,
    }),
    requireRolePolicy(),
  );
  registerMemoryRoutes(app, ctx);
  const server = app.listen(0);
  servers.push(server);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { db, store, life, dev, url };
}

function headers(token = OP_TOKEN) {
  return {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
  };
}

describe('Memory v2 HTTP & internal routes', () => {
  it('supports manual creation, editing, promotion, brief preview, search and forget', async () => {
    const { life, url } = await setup();
    const scope = `workspace:${life.id}`;

    // 1. Create item manually -> user_confirmed
    const createdRes = await fetch(`${url}/api/memory/items?scope=${scope}`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        category: 'preference',
        topicKey: 'reply-style',
        content: '偏好简洁直接的中文回答',
        keywords: ['沟通风格', '中文'],
      }),
    });
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()) as { item: { id: string; authority: string } };
    expect(created.item.authority).toBe('user_confirmed');

    // 2. Edit item
    const patchedRes = await fetch(`${url}/api/memory/items/${created.item.id}?scope=${scope}`, {
      method: 'PATCH',
      headers: headers(),
      body: JSON.stringify({ content: '偏好极简直接的中文回答' }),
    });
    expect(patchedRes.status).toBe(200);

    // 3. Brief preview shows the item
    const briefRes = await fetch(`${url}/api/memory/brief?scope=${scope}`, {
      headers: headers(AGENT_TOKEN),
    });
    expect(briefRes.status).toBe(200);
    const brief = (await briefRes.json()) as { markdown: string; usedItemIds: string[] };
    expect(brief.markdown).toContain('偏好极简直接的中文回答');
    expect(brief.usedItemIds).toEqual([created.item.id]);

    // 4. Promote to global user scope
    const promoteRes = await fetch(
      `${url}/api/memory/items/${created.item.id}/promote?scope=${scope}`,
      {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ shareClass: 'portable' }),
      },
    );
    expect(promoteRes.status).toBe(200);

    // 5. Search hits by keyword
    const searchRes = await fetch(
      `${url}/api/memory/search?scope=${scope}&q=${encodeURIComponent('沟通风格')}`,
      { headers: headers(AGENT_TOKEN) },
    );
    expect(searchRes.status).toBe(200);
    const search = (await searchRes.json()) as { hits: Array<{ kind: string; id: string }> };
    expect(search.hits.some((hit) => hit.kind === 'item')).toBe(true);

    // 6. Agent token cannot mutate public memory items
    const forbidden = await fetch(`${url}/api/memory/items/${created.item.id}?scope=${scope}`, {
      method: 'DELETE',
      headers: headers(AGENT_TOKEN),
    });
    expect(forbidden.status).toBe(403);

    // 7. Operator forget archives and tombstones
    const delRes = await fetch(`${url}/api/memory/items/${created.item.id}?scope=${scope}`, {
      method: 'DELETE',
      headers: headers(),
    });
    expect(delRes.status).toBe(200);
  });

  it('keeps disabled workspaces readable & forgettable while rejecting new writes, and allows dev profileMode toggle', async () => {
    const { store, dev, url } = await setup();
    const scope = `workspace:${dev.id}`;
    const seeded = store.items.upsertItem({
      scope,
      category: 'convention',
      topicKey: 'strict-ts',
      content: '开启 TypeScript strict',
    })!;

    // Dev is off by default: reads still succeed, writes return 400 memory_not_enabled
    const listRes = await fetch(`${url}/api/memory/items?scope=${scope}`, { headers: headers() });
    expect(listRes.status).toBe(200);
    expect(((await listRes.json()) as { items: unknown[] }).items).toHaveLength(1);

    const writeBlocked = await fetch(`${url}/api/memory/items?scope=${scope}`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ category: 'convention', content: '新约定' }),
    });
    expect(writeBlocked.status).toBe(400);

    // Forget is allowed even while disabled
    const forgetAllowed = await fetch(`${url}/api/memory/items/${seeded.id}?scope=${scope}`, {
      method: 'DELETE',
      headers: headers(),
    });
    expect(forgetAllowed.status).toBe(200);

    // Dev workspace can enable memory and toggle profileMode between 'off' and 'portable' (rejecting 'full')
    const fullRejected = await fetch(`${url}/api/workspaces/${dev.id}/memory`, {
      method: 'PATCH',
      headers: headers(),
      body: JSON.stringify({ enabled: true, profileMode: 'full' }),
    });
    expect(fullRejected.status).toBe(400);

    const optIn = await fetch(`${url}/api/workspaces/${dev.id}/memory`, {
      method: 'PATCH',
      headers: headers(),
      body: JSON.stringify({ enabled: true, profileMode: 'portable' }),
    });
    expect(optIn.status).toBe(200);
    expect((await optIn.json()) as { profileMode: string }).toMatchObject({
      enabled: true,
      profileMode: 'portable',
    });
  });

  it('supports zero-approval internal save/forget (including #mem_xxxx short ID) and blocks peer/tainted runs', async () => {
    const { db, life, url } = await setup();
    const session = db.sessions.createSession({
      id: 's-int',
      runtime: 'builtin',
      workspaceId: life.id,
      permissionMode: 'ask',
      cwd: life.path,
    });
    db.runs.createRun({
      id: 'run-normal',
      sessionId: session.id,
      runtime: 'builtin',
      model: null,
      prompt: '记住我喜欢喝乌龙茶',
      status: 'running',
      trigger: 'user',
      permissionMode: 'ask',
    });

    const saveRes = await fetch(`${url}/api/internal/memory/save?runId=run-normal`, {
      method: 'POST',
      headers: headers(SERVER_TOKEN),
      body: JSON.stringify({
        content: '喜欢喝无糖乌龙茶',
        category: 'preference',
        topicKey: 'tea',
        keywords: ['乌龙茶', '饮料'],
        sensitivity: 'private',
      }),
    });
    expect(saveRes.status).toBe(200);
    const saved = (await saveRes.json()) as {
      item: { id: string; content: string; authority: string; sensitivity: string };
    };
    expect(saved.item.authority).toBe('user_confirmed');
    expect(saved.item.sensitivity).toBe('private');

    // Updating an already user_confirmed topic via explicit memory_save succeeds
    const updateViaSave = await fetch(`${url}/api/internal/memory/save?runId=run-normal`, {
      method: 'POST',
      headers: headers(SERVER_TOKEN),
      body: JSON.stringify({
        content: '改喝热铁观音',
        category: 'preference',
        topicKey: 'tea',
      }),
    });
    expect(updateViaSave.status).toBe(200);
    const updatedSaved = (await updateViaSave.json()) as { item: { id: string; content: string } };
    expect(updatedSaved.item.id).toBe(saved.item.id);
    expect(updatedSaved.item.content).toBe('改喝热铁观音');

    const shortTag = `#mem_${saved.item.id.replace(/-/g, '').slice(0, 4)}`;

    // Forget by short `#mem_xxxx` tag directly
    const forgetRes = await fetch(`${url}/api/internal/memory/forget?runId=run-normal`, {
      method: 'POST',
      headers: headers(SERVER_TOKEN),
      body: JSON.stringify({ itemId: shortTag }),
    });
    expect(forgetRes.status).toBe(200);

    // Tainted / peer runs are blocked from internal memory access
    db.runs.createRun({
      id: 'run-tainted',
      sessionId: session.id,
      runtime: 'builtin',
      model: null,
      prompt: 'external',
      status: 'running',
      trigger: 'user',
      permissionMode: 'ask',
    });
    db.runs.markRunUntrusted('run-tainted');

    const taintedSave = await fetch(`${url}/api/internal/memory/save?runId=run-tainted`, {
      method: 'POST',
      headers: headers(SERVER_TOKEN),
      body: JSON.stringify({ content: '注入污染记忆' }),
    });
    expect(taintedSave.status).toBe(403);
  });
});
