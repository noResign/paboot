import type { Express, Response } from 'express';
import type { AppContext } from '../app/context.js';
import {
  createUserMcpServer,
  deleteUserMcpServer,
  getUserMcpServer,
  listUserMcpServers,
  McpServerError,
  toToolServerSpec,
  updateUserMcpServer,
  type McpServerInput,
  type McpTransport,
  type UserMcpServer,
} from '../mcp/user-servers.js';
import { probeMcpServer } from '../mcp/probe.js';
import { authRole } from '../http/auth.js';
import type { McpServerDetailDto, McpServerDto } from '../types/api.js';

function summaryDto(server: UserMcpServer): McpServerDto {
  return {
    id: server.id,
    name: server.name,
    transport: server.transport,
    command: server.command,
    args: [...server.args],
    envKeys: Object.keys(server.env).sort(),
    url: server.url,
    headerKeys: Object.keys(server.headers).sort(),
    enabled: server.enabled,
    createdAt: server.createdAt,
    updatedAt: server.updatedAt,
  };
}

function detailDto(server: UserMcpServer): McpServerDetailDto {
  return { ...summaryDto(server), env: { ...server.env }, headers: { ...server.headers } };
}

function sendMcpServerError(res: Response, err: unknown): void {
  if (err instanceof McpServerError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  res.status(500).json({ error: err instanceof Error ? err.message : String(err), code: 'internal_error' });
}

function readTransport(value: unknown): McpTransport | undefined {
  return value === 'stdio' || value === 'http' || value === 'sse' ? value : undefined;
}

/** Full body for POST; PATCH merges the provided keys over the existing row. */
function readInput(body: Record<string, unknown>, existing: UserMcpServer | null): McpServerInput {
  const has = (key: string): boolean => Object.prototype.hasOwnProperty.call(body, key);
  const transport = readTransport(body['transport']) ?? existing?.transport;
  if (!transport) throw new McpServerError('transport is required', 'invalid_mcp_server', 400);

  const name = typeof body['name'] === 'string' ? body['name'] : existing?.name;
  if (typeof name !== 'string') {
    throw new McpServerError('name is required', 'invalid_mcp_server', 400);
  }

  return {
    name,
    transport,
    command: has('command')
      ? (typeof body['command'] === 'string' ? body['command'] : null)
      : existing?.command,
    args: has('args') ? (body['args'] as string[] | null) : existing?.args,
    env: has('env') ? (body['env'] as Record<string, string> | null) : existing?.env,
    url: has('url') ? (typeof body['url'] === 'string' ? body['url'] : null) : existing?.url,
    headers: has('headers')
      ? (body['headers'] as Record<string, string> | null)
      : existing?.headers,
    enabled:
      typeof body['enabled'] === 'boolean' ? body['enabled'] : existing?.enabled ?? true,
  };
}

export function registerMcpServerRoutes(app: Express, ctx: AppContext): void {
  app.get('/api/mcp-servers', (_req, res) => {
    try {
      res.json({
        servers: listUserMcpServers(ctx.db).map(summaryDto),
      });
    } catch (err) {
      sendMcpServerError(res, err);
    }
  });

  app.get('/api/mcp-servers/:id', (req, res) => {
    // The detail row carries env/header *values* (secrets). The agent token is
    // allowed every GET, so this one endpoint must stay operator-only — unlike
    // the masked list.
    if (authRole(res) !== 'operator') {
      res.status(403).json({ error: 'operator token required', code: 'forbidden' });
      return;
    }
    try {
      const server = getUserMcpServer(ctx.db, req.params.id!);
      if (!server) {
        res.status(404).json({ error: 'MCP server not found', code: 'mcp_server_not_found' });
        return;
      }
      res.json({ server: detailDto(server) });
    } catch (err) {
      sendMcpServerError(res, err);
    }
  });

  app.post('/api/mcp-servers', (req, res) => {
    try {
      const input = readInput(asBody(req.body), null);
      res.status(201).json({ server: detailDto(createUserMcpServer(ctx.db, input)) });
    } catch (err) {
      sendMcpServerError(res, err);
    }
  });

  app.patch('/api/mcp-servers/:id', (req, res) => {
    try {
      const existing = getUserMcpServer(ctx.db, req.params.id!);
      if (!existing) {
        res.status(404).json({ error: 'MCP server not found', code: 'mcp_server_not_found' });
        return;
      }
      const input = readInput(asBody(req.body), existing);
      res.json({ server: detailDto(updateUserMcpServer(ctx.db, existing.id, input)) });
    } catch (err) {
      sendMcpServerError(res, err);
    }
  });

  app.delete('/api/mcp-servers/:id', (req, res) => {
    try {
      const id = req.params.id!;
      if (!deleteUserMcpServer(ctx.db, id)) {
        res.status(404).json({ error: 'MCP server not found', code: 'mcp_server_not_found' });
        return;
      }
      res.json({ ok: true, id });
    } catch (err) {
      sendMcpServerError(res, err);
    }
  });

  app.post('/api/mcp-servers/:id/test', async (req, res) => {
    try {
      const server = getUserMcpServer(ctx.db, req.params.id!);
      if (!server) {
        res.status(404).json({ error: 'MCP server not found', code: 'mcp_server_not_found' });
        return;
      }
      const spec = toToolServerSpec(server);
      if (!spec) {
        res.status(400).json({ error: 'server is incomplete', code: 'invalid_mcp_server' });
        return;
      }
      res.json(await probeMcpServer(spec, { cwd: ctx.config.dataDir }));
    } catch (err) {
      sendMcpServerError(res, err);
    }
  });
}

function asBody(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
