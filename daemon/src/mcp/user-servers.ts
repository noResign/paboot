import { randomUUID } from 'node:crypto';

import type { Db, McpServerRow } from '../db/db.js';
import type { StdioToolServerSpec, RemoteToolServerSpec, ToolServerSpec } from '../runtimes/types.js';

export type McpTransport = 'stdio' | 'http' | 'sse';

export const MCP_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
export const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const HEADER_KEY_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const NAME_PATTERN = MCP_NAME_PATTERN;
const RESERVED_PREFIX = 'paboot_';

export type McpServerErrorCode =
  | 'invalid_mcp_server'
  | 'reserved_name'
  | 'duplicate_name'
  | 'mcp_server_not_found';

export class McpServerError extends Error {
  constructor(
    message: string,
    readonly code: McpServerErrorCode,
    readonly status: number,
  ) {
    super(message);
    this.name = 'McpServerError';
  }
}

export interface UserMcpServer {
  id: string;
  name: string;
  transport: McpTransport;
  command: string | null;
  args: string[];
  env: Record<string, string>;
  url: string | null;
  headers: Record<string, string>;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface McpServerInput {
  name: string;
  transport: McpTransport;
  command?: string | null;
  args?: string[] | null;
  env?: Record<string, string> | null;
  url?: string | null;
  headers?: Record<string, string> | null;
  enabled?: boolean;
}

export function listUserMcpServers(db: Db): UserMcpServer[] {
  return db.mcp.listMcpServers().map(toUserMcpServer);
}

export function getUserMcpServer(db: Db, id: string): UserMcpServer | null {
  const row = db.mcp.getMcpServer(id);
  return row ? toUserMcpServer(row) : null;
}

export function createUserMcpServer(db: Db, input: McpServerInput): UserMcpServer {
  const normalized = normalizeInput(input, null);
  assertNameAvailable(db, normalized.name, null);
  const now = Date.now();
  const row = toRow({ id: randomUUID(), ...normalized, createdAt: now, updatedAt: now });
  db.mcp.createMcpServer(row);
  return toUserMcpServer(row);
}

export function updateUserMcpServer(db: Db, id: string, input: McpServerInput): UserMcpServer {
  const existing = db.mcp.getMcpServer(id);
  if (!existing) throw notFound(id);
  const normalized = normalizeInput(input, existing);
  assertNameAvailable(db, normalized.name, id);
  const row = toRow({
    id,
    ...normalized,
    createdAt: existing.created_at,
    updatedAt: Date.now(),
  });
  db.mcp.updateMcpServer(row);
  return toUserMcpServer(row);
}

export function deleteUserMcpServer(db: Db, id: string): boolean {
  return db.mcp.deleteMcpServer(id);
}

/** Enabled rows translated to run injection specs (builtin names are never rows). */
export function enabledUserToolServers(db: Db): ToolServerSpec[] {
  const specs: ToolServerSpec[] = [];
  for (const server of listUserMcpServers(db)) {
    if (!server.enabled) continue;
    const spec = toToolServerSpec(server);
    if (spec) specs.push(spec);
  }
  return specs;
}

/**
 * The daemon spawns with an explicit `env`, which replaces the child's
 * environment entirely. A user server like `npx …` still needs PATH/HOME
 * (and the Windows system vars), so pass a curated base and never inherit
 * daemon secrets such as PABOOT_TOKEN or provider API keys.
 */
const INHERITED_ENV_KEYS = new Set([
  'PATH',
  'PATHEXT',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'TMP',
  'TEMP',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'SYSTEMROOT',
  'SYSTEMDRIVE',
  'WINDIR',
  'COMSPEC',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'PROGRAMW6432',
  'HOMEDRIVE',
  'HOMEPATH',
]);

export function inheritedMcpEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (key.toUpperCase().startsWith('PABOOT_')) continue;
    if (INHERITED_ENV_KEYS.has(key.toUpperCase()) || /^npm(_config)?_/i.test(key)) {
      out[key] = value;
    }
  }
  return out;
}

export function toToolServerSpec(server: UserMcpServer): ToolServerSpec | null {
  if (server.transport === 'stdio') {
    if (!server.command) return null;
    const spec: StdioToolServerSpec = {
      name: server.name,
      transport: 'stdio',
      command: server.command,
      args: [...server.args],
      env: { ...inheritedMcpEnv(), ...server.env },
    };
    return spec;
  }
  if (!server.url) return null;
  const spec: RemoteToolServerSpec = {
    name: server.name,
    transport: server.transport,
    url: server.url,
    headers: { ...server.headers },
  };
  return spec;
}

interface NormalizedInput {
  name: string;
  transport: McpTransport;
  command: string | null;
  args: string[];
  env: Record<string, string>;
  url: string | null;
  headers: Record<string, string>;
  enabled: boolean;
}

function normalizeInput(input: McpServerInput, existing: McpServerRow | null): NormalizedInput {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!NAME_PATTERN.test(name)) {
    throw invalid('name must match ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$');
  }
  if (name.toLowerCase().startsWith(RESERVED_PREFIX)) {
    throw new McpServerError(`name is reserved for internal servers: ${name}`, 'reserved_name', 409);
  }
  const transport = input.transport;
  if (transport !== 'stdio' && transport !== 'http' && transport !== 'sse') {
    throw invalid('transport must be stdio, http, or sse');
  }
  const enabled =
    input.enabled === undefined ? (existing ? existing.enabled === 1 : true) : input.enabled;

  if (transport === 'stdio') {
    const command = typeof input.command === 'string' ? input.command.trim() : '';
    if (!command) throw invalid('stdio servers require a command');
    const args = normalizeStringArray(input.args, 'args');
    const env = normalizeEnv(input.env);
    return { name, transport, command, args, env, url: null, headers: {}, enabled };
  }

  const url = typeof input.url === 'string' ? input.url.trim() : '';
  if (!isHttpUrl(url)) throw invalid('remote servers require an absolute http(s) URL');
  const headers = normalizeHeaders(input.headers);
  return { name, transport, command: null, args: [], env: {}, url, headers, enabled };
}

function normalizeStringArray(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw invalid(`${field} must be an array of strings`);
  }
  return value as string[];
}

function normalizeEnv(value: unknown): Record<string, string> {
  const record = normalizeStringMap(value, 'env');
  for (const key of Object.keys(record)) {
    if (!ENV_KEY_PATTERN.test(key)) throw invalid(`invalid env key: ${key}`);
    if (key.toUpperCase().startsWith('PABOOT_')) throw invalid(`env key is reserved: ${key}`);
  }
  return record;
}

function normalizeHeaders(value: unknown): Record<string, string> {
  const record = normalizeStringMap(value, 'headers');
  for (const [key, headerValue] of Object.entries(record)) {
    if (!HEADER_KEY_PATTERN.test(key)) throw invalid(`invalid header name: ${key}`);
    if (/[\r\n]/.test(headerValue)) throw invalid(`invalid header value for ${key}`);
  }
  return record;
}

function normalizeStringMap(value: unknown, field: string): Record<string, string> {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw invalid(`${field} must be an object of string values`);
  }
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (typeof item !== 'string') throw invalid(`${field}.${key} must be a string`);
    out[key] = item;
  }
  return out;
}

/**
 * Validate a dynamically-constructed external `ToolServerSpec` (e.g. returned
 * by a space capability module) against the same name, env, header, and URL
 * hygiene enforced on user/space-configured MCP servers.
 */
export function isValidExternalToolServerSpec(spec: unknown): spec is ToolServerSpec {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return false;
  const rec = spec as Record<string, unknown>;
  if (typeof rec['name'] !== 'string') return false;
  const name = rec['name'].trim();
  if (!NAME_PATTERN.test(name) || name.toLowerCase().startsWith(RESERVED_PREFIX)) return false;

  const transport = rec['transport'];
  if (transport === 'stdio') {
    if (typeof rec['command'] !== 'string' || !rec['command'].trim()) return false;
    if (!Array.isArray(rec['args']) || !rec['args'].every((item) => typeof item === 'string')) return false;
    if (!rec['env'] || typeof rec['env'] !== 'object' || Array.isArray(rec['env'])) return false;
    for (const [key, value] of Object.entries(rec['env'] as Record<string, unknown>)) {
      if (typeof value !== 'string') return false;
      if (!ENV_KEY_PATTERN.test(key) || key.toUpperCase().startsWith('PABOOT_')) return false;
    }
    return true;
  }
  if (transport === 'http' || transport === 'sse') {
    if (typeof rec['url'] !== 'string' || !isHttpUrl(rec['url'].trim())) return false;
    if (!rec['headers'] || typeof rec['headers'] !== 'object' || Array.isArray(rec['headers'])) return false;
    for (const [key, value] of Object.entries(rec['headers'] as Record<string, unknown>)) {
      if (typeof value !== 'string') return false;
      if (!HEADER_KEY_PATTERN.test(key) || /[\r\n]/.test(value)) return false;
    }
    return true;
  }
  return false;
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function assertNameAvailable(db: Db, name: string, selfId: string | null): void {
  const row = db.mcp.getMcpServerByName(name);
  if (row && row.id !== selfId) {
    throw new McpServerError(`an MCP server named ${name} already exists`, 'duplicate_name', 409);
  }
}

function toUserMcpServer(row: McpServerRow): UserMcpServer {
  return {
    id: row.id,
    name: row.name,
    transport: row.transport,
    command: row.command,
    args: parseJson<string[]>(row.args) ?? [],
    env: parseJson<Record<string, string>>(row.env) ?? {},
    url: row.url,
    headers: parseJson<Record<string, string>>(row.headers) ?? {},
    enabled: row.enabled === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toRow(server: UserMcpServer): McpServerRow {
  return {
    id: server.id,
    name: server.name,
    transport: server.transport,
    command: server.command,
    args: server.args.length > 0 ? JSON.stringify(server.args) : null,
    env: Object.keys(server.env).length > 0 ? JSON.stringify(server.env) : null,
    url: server.url,
    headers: Object.keys(server.headers).length > 0 ? JSON.stringify(server.headers) : null,
    enabled: server.enabled ? 1 : 0,
    created_at: server.createdAt,
    updated_at: server.updatedAt,
  };
}

function parseJson<T>(value: string | null): T | null {
  if (!value) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

function invalid(message: string): McpServerError {
  return new McpServerError(message, 'invalid_mcp_server', 400);
}

function notFound(id: string): McpServerError {
  return new McpServerError(`MCP server not found: ${id}`, 'mcp_server_not_found', 404);
}
