import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../src/app/context';
import { Db } from '../src/db/db';
import { registerMcpServerRoutes } from '../src/routes/mcp-servers';
import type {
  McpServerDetailDto,
  McpServerDto,
  McpServersResponse,
  McpServerTestResponse,
} from '../src/types/api';

const tempDirs: string[] = [];
const servers: import('node:http').Server[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    ),
  );
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const FAKE_MCP = `
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
rl.on('line', (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  if (message.method === 'initialize') {
    reply(message.id, { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1.0.0' } });
  } else if (message.method === 'tools/list') {
    reply(message.id, { tools: [{ name: 'echo', description: 'echo input', inputSchema: { type: 'object' } }] });
  } else {
    reply(message.id, {});
  }
});
`;

async function startApi(
  role: 'operator' | 'agent' = 'operator',
  overrides: Partial<AppContext> = {},
) {
  const db = new Db(':memory:');
  const dataDir = tempDir('paboot-mcp-api-');
  const ctx = { db, config: { dataDir }, ...overrides } as unknown as AppContext;
  const app = express();
  app.use(express.json());
  // Production mounts requireAuth before these routes; mirror its role here.
  let currentRole = role;
  app.use((_req, res, next) => {
    res.locals.authRole = currentRole;
    next();
  });
  registerMcpServerRoutes(app, ctx);
  const server = app.listen(0);
  servers.push(server);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const request = (method: string, url: string, body?: unknown) =>
    fetch(`${base}${url}`, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return {
    db,
    request,
    setRole: (next: 'operator' | 'agent') => {
      currentRole = next;
    },
  };
}

describe('mcp server routes', () => {
  it('creates a stdio server, masks secrets in the list, and reveals them in detail', async () => {
    const h = await startApi();
    const created = await h.request('POST', '/api/mcp-servers', {
      name: 'github',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-github'],
      env: { GITHUB_TOKEN: 'secret-token' },
    });
    expect(created.status).toBe(201);
    const detail = (await created.json()) as { server: McpServerDetailDto };
    expect(detail.server.env).toEqual({ GITHUB_TOKEN: 'secret-token' });

    const list = (await (await h.request('GET', '/api/mcp-servers')).json()) as McpServersResponse;
    expect(list.servers).toHaveLength(1);
    expect(list.servers[0]?.envKeys).toEqual(['GITHUB_TOKEN']);
    expect(JSON.stringify(list.servers)).not.toContain('secret-token');

    const one = (await (await h.request('GET', `/api/mcp-servers/${detail.server.id}`)).json()) as {
      server: McpServerDetailDto;
    };
    expect(one.server.env.GITHUB_TOKEN).toBe('secret-token');
  });

  it('never exposes env/header values to the agent token', async () => {
    const h = await startApi();
    const created = await h.request('POST', '/api/mcp-servers', {
      name: 'secret',
      transport: 'stdio',
      command: 'node',
      env: { TOKEN: 'shh' },
    });
    const detail = (await created.json()) as { server: McpServerDetailDto };

    h.setRole('agent');
    // List stays readable (masked), detail does not.
    const list = await h.request('GET', '/api/mcp-servers');
    expect(list.status).toBe(200);
    expect(JSON.stringify(await list.json())).not.toContain('shh');
    expect((await h.request('GET', `/api/mcp-servers/${detail.server.id}`)).status).toBe(403);
  });

  it('supports remote servers and partial patches', async () => {
    const h = await startApi();
    const created = await h.request('POST', '/api/mcp-servers', {
      name: 'linear',
      transport: 'http',
      url: 'https://mcp.linear.app/mcp',
      headers: { Authorization: 'Bearer abc' },
    });
    expect(created.status).toBe(201);
    const detail = (await created.json()) as { server: McpServerDetailDto };
    expect(detail.server.headerKeys).toEqual(['Authorization']);

    const patched = await h.request('PATCH', `/api/mcp-servers/${detail.server.id}`, {
      enabled: false,
    });
    expect(patched.status).toBe(200);
    const updated = (await patched.json()) as { server: McpServerDetailDto };
    expect(updated.server.enabled).toBe(false);
    expect(updated.server.url).toBe('https://mcp.linear.app/mcp');
  });

  it('rejects reserved names, duplicate names, PABOOT_ env, and bad URLs', async () => {
    const h = await startApi();
    const reserved = await h.request('POST', '/api/mcp-servers', {
      name: 'paboot_tasks',
      transport: 'stdio',
      command: 'node',
    });
    expect(reserved.status).toBe(409);

    const env = await h.request('POST', '/api/mcp-servers', {
      name: 'sneaky',
      transport: 'stdio',
      command: 'node',
      env: { PABOOT_TOKEN: 'x' },
    });
    expect(env.status).toBe(400);

    const url = await h.request('POST', '/api/mcp-servers', {
      name: 'bad',
      transport: 'sse',
      url: 'file:///etc/passwd',
    });
    expect(url.status).toBe(400);

    const ok = await h.request('POST', '/api/mcp-servers', {
      name: 'dup',
      transport: 'stdio',
      command: 'node',
    });
    expect(ok.status).toBe(201);
    const duplicate = await h.request('POST', '/api/mcp-servers', {
      name: 'dup',
      transport: 'stdio',
      command: 'node',
    });
    expect(duplicate.status).toBe(409);
  });

  it('tests a server by spawning it and listing tools', async () => {
    const h = await startApi();
    const created = await h.request('POST', '/api/mcp-servers', {
      name: 'fake',
      transport: 'stdio',
      command: process.execPath,
      args: ['-e', FAKE_MCP],
    });
    const detail = (await created.json()) as { server: McpServerDetailDto };

    const tested = await h.request('POST', `/api/mcp-servers/${detail.server.id}/test`);
    expect(tested.status).toBe(200);
    const result = (await tested.json()) as McpServerTestResponse;
    expect(result.ok).toBe(true);
    expect(result.tools.map((tool) => tool.name)).toEqual(['echo']);
  });

  it('deletes a server', async () => {
    const h = await startApi();
    const created = await h.request('POST', '/api/mcp-servers', {
      name: 'temp',
      transport: 'stdio',
      command: 'node',
    });
    const detail = (await created.json()) as { server: McpServerDetailDto };
    expect(
      (await h.request('DELETE', `/api/mcp-servers/${detail.server.id}`)).status,
    ).toBe(200);
    const list = (await (await h.request('GET', '/api/mcp-servers')).json()) as McpServersResponse;
    expect(list.servers as McpServerDto[]).toEqual([]);
  });
});
