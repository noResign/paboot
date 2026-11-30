import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { RemoteMcpClient } from '../src/runtimes/builtin/mcp/remote-client';
import type { RemoteToolServerSpec } from '../src/runtimes/types';

const servers: http.Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    ),
  );
});

/** Minimal Streamable HTTP MCP server: JSON responses, no SSE. */
function startFakeMcp(): Promise<{ url: string; sessions: number }> {
  const state = { sessions: 0 };
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const message = JSON.parse(body) as { id?: number | string; method?: string };
      if (message.id === undefined) {
        res.writeHead(202).end();
        return;
      }
      if (message.method === 'initialize') state.sessions += 1;
      const result =
        message.method === 'initialize'
          ? {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name: 'fake-remote', version: '1.0.0' },
            }
          : message.method === 'tools/list'
            ? {
                tools: [
                  { name: 'echo', description: 'Echo input', inputSchema: { type: 'object' } },
                ],
              }
            : message.method === 'tools/call'
              ? { content: [{ type: 'text', text: 'pong' }] }
              : {};
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Mcp-Session-Id': 'session-1',
      });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
    });
  });
  servers.push(server);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({ url: `http://127.0.0.1:${port}/mcp`, sessions: state.sessions });
    });
  });
}

describe('RemoteMcpClient (Streamable HTTP)', () => {
  it('connects, lists tools and calls one', async () => {
    const { url } = await startFakeMcp();
    const spec: RemoteToolServerSpec = {
      name: 'remote',
      transport: 'http',
      url,
      headers: { Authorization: 'Bearer test' },
    };
    const client = new RemoteMcpClient(spec, { requestTimeoutMs: 5000 });
    try {
      await client.connect();
      const tools = await client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(['echo']);
      const result = await client.callTool('echo', { text: 'hi' });
      expect(result.isError).toBe(false);
      expect(result.content).toContain('pong');
    } finally {
      await client.close();
    }
  });

  it('surfaces a connection failure instead of hanging', async () => {
    const spec: RemoteToolServerSpec = {
      name: 'dead',
      transport: 'http',
      url: 'http://127.0.0.1:1/mcp',
      headers: {},
    };
    const client = new RemoteMcpClient(spec, { requestTimeoutMs: 1500 });
    await expect(client.connect()).rejects.toThrow(/failed to connect/);
    await client.close();
  });
});
