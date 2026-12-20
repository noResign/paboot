import type { AppContext } from '../app/context.js';
import { ENV_KEY_PATTERN } from './user-servers.js';
import type { ToolServerSpec } from '../runtimes/types.js';

/**
 * Runtime injection for MCP servers. This module does not implement tools; it
 * turns a server's launch spec into each runtime's configuration mechanism
 * (Claude `--mcp-config`, Codex `-c mcp_servers.*`, DeepSeek ACP
 * `session/new.mcpServers`). Adding a runtime means implementing that
 * translation, not another tool implementation.
 */
export const TASK_TOOL_SERVER = 'paboot_tasks';
export const MEMORY_TOOL_SERVER = 'paboot_memory';
export const TODO_TOOL_SERVER = 'paboot_todos';
export const PLAN_TOOL_SERVER = 'paboot_plans';

export function daemonUrlFor(config: AppContext['config']): string {
  const host = ['0.0.0.0', '::'].includes(config.host) ? '127.0.0.1' : config.host;
  return `${config.tls ? 'https' : 'http'}://${host}:${config.port}`;
}

function mcpServerEnv(ctx: AppContext, runId: string): Record<string, string> {
  return {
    // `process.execPath` is Electron's binary when the daemon is the one the
    // desktop bundled. An in-process MCP spawn (the builtin runtime) passes
    // exactly this env map, so the flag must travel with the spec or the
    // child would start a second GUI instead of a Node process.
    ...(process.env['ELECTRON_RUN_AS_NODE'] ? { ELECTRON_RUN_AS_NODE: process.env['ELECTRON_RUN_AS_NODE'] } : {}),
    PABOOT_DAEMON_URL: daemonUrlFor(ctx.config),
    // MCP servers only get the internal server token; the agent's own
    // environment carries the read-only agent token instead.
    PABOOT_TOKEN: ctx.config.serverToken,
    PABOOT_RUN_ID: runId,
  };
}

export function taskToolServer(ctx: AppContext, runId: string): ToolServerSpec {
  return {
    name: TASK_TOOL_SERVER,
    transport: 'stdio',
    command: process.execPath,
    args: [ctx.mcpServerPath],
    env: mcpServerEnv(ctx, runId),
  };
}

/**
 * Global todo tools. Like the task tools they only ever send the run id; the
 * daemon resolves the origin workspace server-side. Todos are low-risk writes,
 * so they rely on the runtime's normal MCP approval rather than self-gating.
 */
export function todoToolServer(ctx: AppContext, runId: string): ToolServerSpec {
  return {
    name: TODO_TOOL_SERVER,
    transport: 'stdio',
    command: process.execPath,
    args: [ctx.todoMcpServerPath ?? ''],
    env: mcpServerEnv(ctx, runId),
  };
}

/**
 * Memory tools call internal endpoints with the server token (the agent must
 * not be able to bypass the MCP gate by calling them directly). Read tools are
 * ungated; write tools ask the operator through `gate.ts`.
 */
/**
 * Cabinet plan tool. Mounted only for cabinet meetings; the internal endpoint
 * re-checks the session purpose and only ever writes into this workspace.
 */
export function planToolServer(ctx: AppContext, runId: string): ToolServerSpec {
  return {
    name: PLAN_TOOL_SERVER,
    transport: 'stdio',
    command: process.execPath,
    args: [ctx.planMcpServerPath ?? ''],
    env: mcpServerEnv(ctx, runId),
  };
}

export function memoryToolServer(
  ctx: AppContext,
  runId: string,
  sessionId: string,
  runtime: string,
): ToolServerSpec {
  return {
    name: MEMORY_TOOL_SERVER,
    transport: 'stdio',
    command: process.execPath,
    args: [ctx.memoryMcpServerPath ?? ''],
    env: {
      ...(process.env['ELECTRON_RUN_AS_NODE'] ? { ELECTRON_RUN_AS_NODE: process.env['ELECTRON_RUN_AS_NODE'] } : {}),
      PABOOT_DAEMON_URL: daemonUrlFor(ctx.config),
      PABOOT_TOKEN: ctx.config.serverToken,
      PABOOT_RUN_ID: runId,
      PABOOT_SESSION_ID: sessionId,
      PABOOT_RUNTIME: runtime,
    },
  };
}

export interface PerRunToolServerOptions {
  /** Space-scoped MCP servers (declarative `space.json` + registered capabilities). */
  spaceServers?: readonly ToolServerSpec[];
  /** Enabled user-managed servers, appended after internal and space servers. */
  userServers?: readonly ToolServerSpec[];
  /** Cabinet meetings get the plan tools; ordinary chats must not. */
  purpose?: string | null;
  /** Implementation sessions (bound to a plan) also get the plan tools. */
  planId?: string | null;
  /** When true, omit mutating internal (`paboot_tasks`, `paboot_todos`) and external MCP servers. */
  readOnly?: boolean;
}

/**
 * Tool servers every run gets. Paths are optional only for partial test
 * contexts; production always wires all entries.
 */
export function perRunToolServers(
  ctx: AppContext,
  runId: string,
  runtime: string,
  sessionId: string,
  options: PerRunToolServerOptions = {},
): ToolServerSpec[] {
  const servers: ToolServerSpec[] = [];
  if (!options.readOnly) {
    if (ctx.mcpServerPath) servers.push(taskToolServer(ctx, runId));
    if (ctx.todoMcpServerPath) servers.push(todoToolServer(ctx, runId));
  }
  if (ctx.memoryMcpServerPath) servers.push(memoryToolServer(ctx, runId, sessionId, runtime));
  if (ctx.planMcpServerPath && (options.purpose === 'cabinet' || options.planId)) {
    servers.push(planToolServer(ctx, runId));
  }
  if (options.readOnly) return servers;
  // Internal names always win; space/user servers cannot shadow paboot_*
  // (validation also rejects the prefix, this is the second line of defense).
  const taken = new Set(servers.map((server) => server.name));
  for (const server of [...(options.spaceServers ?? []), ...(options.userServers ?? [])]) {
    if (server.name.startsWith('paboot_') || taken.has(server.name)) continue;
    taken.add(server.name);
    servers.push(server);
  }
  return servers;
}

/** JSON string syntax is valid TOML for the strings we emit. */
function tomlString(value: string): string {
  return JSON.stringify(value);
}

/**
 * Codex reads MCP servers from `~/.codex/config.toml`; `-c` overrides are the
 * per-run, non-persistent way to add one. `approve` is required because Codex
 * refuses MCP calls under `approval_policy=never` unless the tool itself is
 * pre-approved.
 */
export function codexToolServerArgs(servers: ToolServerSpec[]): string[] {
  const args: string[] = [];
  for (const server of servers) {
    const prefix = `mcp_servers.${server.name}`;
    if (server.transport === 'stdio') {
      args.push('-c', `${prefix}.command=${tomlString(server.command)}`);
      args.push('-c', `${prefix}.args=[${server.args.map(tomlString).join(',')}]`);
      const env = Object.entries(server.env)
        .map(([key, value]) => `${ENV_KEY_PATTERN.test(key) ? key : tomlString(key)}=${tomlString(value)}`)
        .join(',');
      args.push('-c', `${prefix}.env={${env}}`);
    } else if (server.transport === 'http') {
      args.push('-c', `${prefix}.url=${tomlString(server.url)}`);
      const headers = Object.entries(server.headers)
        .map(([key, value]) => `${tomlString(key)}=${tomlString(value)}`)
        .join(',');
      if (headers) args.push('-c', `${prefix}.http_headers={${headers}}`);
    } else {
      // Codex speaks Streamable HTTP only; a legacy SSE endpoint would fail at
      // connect. Skip it rather than poisoning the whole run's MCP config.
      continue;
    }
    args.push('-c', `${prefix}.default_tools_approval_mode="approve"`);
    args.push('-c', `${prefix}.startup_timeout_sec=20`);
  }
  return args;
}
