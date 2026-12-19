import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { Db } from '../src/db/db';
import { createAgent } from '../src/agents';
import { createApp } from '../src/app/server';
import type { AppContext } from '../src/app/context';
import type { QuickPromptDto } from '../src/types/api';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function startHarness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paboot-qp-'));
  const cwd = path.join(dir, 'ws');
  fs.mkdirSync(cwd, { recursive: true });
  const db = new Db(path.join(dir, 'paboot.sqlite'));
  const ws = db.workspaces.createWorkspace({ name: 'test', path: cwd });
  const token = 'test-token';
  const ctx = {
    db,
    config: { token, authMaxFailures: 10, authLockoutMs: 1000, dataDir: dir },
  } as unknown as AppContext;
  const app = createApp(ctx);
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  cleanups.push(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const request = (method: string, route: string, body?: unknown) =>
    fetch(`http://127.0.0.1:${port}${route}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  return { db, workspace: ws, cwd, request };
}

describe('quick prompts API', () => {
  it('creates, lists, updates, deletes and cascades with session/agent', async () => {
    const h = await startHarness();
    const bot = createAgent(h.db, h.workspace, {
      workspaceId: h.workspace.id,
      name: '审阅',
      kind: 'runtime',
      runtime: 'claude',
      readOnly: true,
    });
    const session = h.db.sessions.createSession({
      id: 'sess-1',
      runtime: 'claude',
      workspaceId: h.workspace.id,
      permissionMode: 'ask',
      cwd: h.cwd,
    });

    // Create for Bot scope
    const createdBot = await h.request('POST', '/api/quick-prompts', {
      scopeType: 'agent',
      scopeId: bot.id,
      label: '审阅未提交改动',
      content: '审阅当前工作区的未提交改动，指出潜在 bug 和边界问题。',
    });
    expect(createdBot.status).toBe(201);
    const botPrompt = ((await createdBot.json()) as { prompt: QuickPromptDto }).prompt;
    expect(botPrompt.label).toBe('审阅未提交改动');

    // Create for session scope
    const createdSess = await h.request('POST', '/api/quick-prompts', {
      scopeType: 'session',
      scopeId: session.id,
      content: '跑 typecheck 和测试',
    });
    expect(createdSess.status).toBe(201);
    const sessPrompt = ((await createdSess.json()) as { prompt: QuickPromptDto }).prompt;
    expect(sessPrompt.label).toBe('');

    // List
    const listRes = await h.request(
      'GET',
      `/api/quick-prompts?scopeType=agent&scopeId=${encodeURIComponent(bot.id)}`,
    );
    expect(listRes.status).toBe(200);
    expect(((await listRes.json()) as { prompts: QuickPromptDto[] }).prompts).toHaveLength(1);

    // Patch
    const patchRes = await h.request('PATCH', `/api/quick-prompts/${botPrompt.id}`, {
      label: '审阅改动',
      content: '请审阅当前改动。',
    });
    expect(patchRes.status).toBe(200);
    const patched = ((await patchRes.json()) as { prompt: QuickPromptDto }).prompt;
    expect(patched.label).toBe('审阅改动');
    expect(patched.content).toBe('请审阅当前改动。');

    // Cascade delete on session deletion
    h.db.sessions.deleteSession(session.id);
    expect(h.db.quickPrompts.get(sessPrompt.id)).toBeUndefined();

    // Cascade delete on agent deletion
    h.db.agents.deleteAgentRow(bot.id);
    expect(h.db.quickPrompts.get(botPrompt.id)).toBeUndefined();
  });
});
