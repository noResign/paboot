import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.join(here, '../src/mcp/servers/paboot_memory/server.ts');
const tsxBin = path.join(here, '../node_modules/.bin/tsx');

interface JsonRpcResponse {
  id: number | string;
  result?: any;
  error?: { code: number; message: string };
}

interface Client {
  rpc(method: string, params?: unknown): Promise<JsonRpcResponse>;
  stop(): void;
}

const servers: Server[] = [];
const children: ChildProcessWithoutNullStreams[] = [];
const calls: Array<{ method: string; path: string; query: Record<string, unknown> }> = [];

afterEach(async () => {
  for (const child of children.splice(0)) child.kill();
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
  calls.splice(0);
});

async function fakeDaemon(): Promise<string> {
  const app = express();
  app.use(express.json());
  app.get('/api/internal/memory/search', (req, res) => {
    calls.push({ method: 'GET', path: req.path, query: req.query });
    res.json({ hits: [{ kind: 'item', id: 'i1', title: '现居上海' }] });
  });
  app.get('/api/internal/memory/episodes', (req, res) => {
    calls.push({ method: 'GET', path: req.path, query: req.query });
    res.json({ episodes: [{ id: 'ep1', title: '修复登录页', handoff: '待补测试' }] });
  });
  app.get('/api/internal/memory/sources/:id', (req, res) => {
    calls.push({ method: 'GET', path: req.path, query: req.query });
    res.json({ source: { id: req.params.id, content: '我搬到上海了' } });
  });
  app.post('/api/internal/memory/save', (req, res) => {
    calls.push({ method: 'POST', path: req.path, query: { ...req.query, ...req.body } });
    res.json({ ok: true, item: { id: 'i-saved', content: req.body?.content } });
  });
  app.post('/api/internal/memory/forget', (req, res) => {
    calls.push({ method: 'POST', path: req.path, query: { ...req.query, ...req.body } });
    res.json({ ok: true, id: req.body?.itemId });
  });
  app.post('/api/internal/permissions/create', (req, res) => {
    calls.push({ method: 'POST', path: req.path, query: req.body });
    res.json({ id: 'p1', status: 'allowed' });
  });
  app.get('/api/internal/permissions/:id/status', (req, res) => {
    calls.push({ method: 'GET', path: req.path, query: {} });
    res.json({ id: req.params.id, status: 'allowed' });
  });
  const server = app.listen(0);
  servers.push(server);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function startClient(env: NodeJS.ProcessEnv): Client {
  const child = spawn(tsxBin, [serverPath], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  children.push(child);
  const pending = new Map<number, (message: JsonRpcResponse) => void>();
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    let newline: number;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      const message = JSON.parse(line) as JsonRpcResponse;
      if (typeof message.id === 'number') pending.get(message.id)?.(message);
    }
  });

  let nextId = 1;
  return {
    rpc(method, params) {
      const id = nextId++;
      return new Promise<JsonRpcResponse>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`timed out waiting for ${method}`));
        }, 4000);
        pending.set(id, (message) => {
          clearTimeout(timer);
          pending.delete(id);
          resolve(message);
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    },
    stop() {
      child.kill();
    },
  };
}

function daemonEnv(url: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    PABOOT_DAEMON_URL: url,
    PABOOT_TOKEN: 'server-token',
    PABOOT_RUN_ID: 'run-1',
    PABOOT_SESSION_ID: 'session-1',
  };
}

describe('paboot_memory MCP server v2', () => {
  it('lists the 5 Memory v2 tools', async () => {
    const client = startClient(daemonEnv(await fakeDaemon()));
    const init = await client.rpc('initialize', { protocolVersion: '2025-06-18' });
    expect(init.result.serverInfo).toMatchObject({ name: 'paboot_memory' });
    const list = await client.rpc('tools/list');
    expect(list.result.tools.map((tool: { name: string }) => tool.name)).toEqual([
      'search_memory',
      'memory_timeline',
      'memory_source',
      'memory_save',
      'memory_forget',
      'session_overview_get',
      'session_overview_update',
    ]);
    client.stop();
  });

  it('executes search, timeline, source and memory_save directly while gating memory_forget', async () => {
    const client = startClient(daemonEnv(await fakeDaemon()));
    const search = await client.rpc('tools/call', {
      name: 'search_memory',
      arguments: { query: '上海', category: 'identity' },
    });
    expect(search.result.content[0].text).toContain('现居上海');

    const timeline = await client.rpc('tools/call', {
      name: 'memory_timeline',
      arguments: { limit: 10 },
    });
    expect(timeline.result.content[0].text).toContain('待补测试');

    const saved = await client.rpc('tools/call', {
      name: 'memory_save',
      arguments: {
        content: '现居上海',
        category: 'identity',
        topicKey: 'residence',
        keywords: ['上海'],
      },
    });
    expect(saved.result.isError).toBeUndefined();
    // Search, timeline, and memory_save do not trigger the approval gate.
    expect(calls.some((call) => call.path === '/api/internal/permissions/create')).toBe(false);

    const forgotten = await client.rpc('tools/call', {
      name: 'memory_forget',
      arguments: { itemId: '#mem_1234', reason: '搬家了' },
    });
    expect(forgotten.result.isError).toBeUndefined();

    // memory_forget must pass through the permission gate before mutating.
    expect(
      calls.some(
        (call) =>
          call.path === '/api/internal/permissions/create' &&
          call.query['toolName'] === 'mcp__paboot_memory__memory_forget',
      ),
    ).toBe(true);
    client.stop();
  });

  it('fails closed without a run id', async () => {
    const env = daemonEnv(await fakeDaemon());
    delete env.PABOOT_RUN_ID;
    const client = startClient(env);
    const response = await client.rpc('tools/call', {
      name: 'search_memory',
      arguments: { query: '上海' },
    });
    expect(response.result.isError).toBe(true);
    expect(response.result.content[0].text).toContain('PABOOT_RUN_ID');
    client.stop();
  });
});
