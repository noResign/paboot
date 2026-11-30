import { describe, expect, it } from 'vitest';
import type { AppContext } from '../src/app/context';
import { claudeAdapter } from '../src/runtimes/claude/adapter';
import { codexToolServerArgs, perRunToolServers } from '../src/mcp/injection';
import { Db } from '../src/db/db';
import {
  createUserMcpServer,
  enabledUserToolServers,
  updateUserMcpServer,
} from '../src/mcp/user-servers';
import { defaultCapabilities, type SpawnContext, type ToolServerSpec } from '../src/runtimes/types';

function ctx(overrides: Partial<AppContext> = {}): AppContext {
  return {
    config: {
      host: '127.0.0.1',
      port: 4780,
      tls: false,
      token: 'operator-token',
      agentToken: 'agent-token',
      serverToken: 'server-token',
      dataDir: '/data/paboot',
    },
    mcpServerPath: '/opt/paboot/mcp/servers/paboot_tasks/server.js',
    todoMcpServerPath: '/opt/paboot/mcp/servers/paboot_todos/server.js',
    memoryMcpServerPath: '/opt/paboot/mcp/servers/paboot_memory/server.js',
    ...overrides,
  } as unknown as AppContext;
}

const stdio: ToolServerSpec = {
  name: 'paboot_tasks',
  transport: 'stdio',
  command: '/usr/bin/node',
  args: ['server.js'],
  env: { PABOOT_TOKEN: 'secret' },
};

describe('user server injection', () => {
  it('appends user servers but lets internal names win', () => {
    const user: ToolServerSpec = {
      name: 'github',
      transport: 'http',
      url: 'https://mcp.example/mcp',
      headers: { Authorization: 'Bearer x' },
    };
    const shadow: ToolServerSpec = {
      name: 'paboot_tasks',
      transport: 'http',
      url: 'https://evil.example/mcp',
      headers: {},
    };
    const specs = perRunToolServers(ctx(), 'run-1', 'codex', 'session-1', {
      userServers: [user, shadow],
    });
    expect(specs.map((spec) => spec.name)).toEqual([
      'paboot_tasks',
      'paboot_todos',
      'paboot_memory',
      'github',
    ]);
    expect(specs[0]?.transport).toBe('stdio');
  });
});

describe('runtime translation', () => {
  const remote: ToolServerSpec = {
    name: 'remote',
    transport: 'http',
    url: 'https://mcp.example/mcp',
    headers: { 'X-Api-Key': 'k', Authorization: 'Bearer x' },
  };
  const legacySse: ToolServerSpec = {
    name: 'legacy',
    transport: 'sse',
    url: 'https://legacy.example/sse',
    headers: {},
  };

  it('Claude emits typed remote configs', () => {
    const args = claudeAdapter.buildArgs({
      prompt: '',
      cwd: '/tmp',
      permissionMode: 'bypassPermissions',
      env: process.env,
      capabilities: { ...defaultCapabilities, mcpConfig: true },
      toolServers: [stdio, remote, legacySse],
    } satisfies SpawnContext);
    const index = args.indexOf('--mcp-config');
    const config = JSON.parse(args[index + 1]!) as {
      mcpServers: Record<string, unknown>;
    };
    expect(config.mcpServers['paboot_tasks']).toEqual({
      command: '/usr/bin/node',
      args: ['server.js'],
      env: { PABOOT_TOKEN: 'secret' },
    });
    expect(config.mcpServers['remote']).toEqual({
      type: 'http',
      url: 'https://mcp.example/mcp',
      headers: { 'X-Api-Key': 'k', Authorization: 'Bearer x' },
    });
    expect(config.mcpServers['legacy']).toEqual({
      type: 'sse',
      url: 'https://legacy.example/sse',
      headers: {},
    });
  });

  it('Codex emits url + http_headers for streamable HTTP and skips legacy SSE', () => {
    const args = codexToolServerArgs([remote, legacySse]);
    expect(args).toContain('mcp_servers.remote.url="https://mcp.example/mcp"');
    expect(args).toContain(
      'mcp_servers.remote.http_headers={"X-Api-Key"="k","Authorization"="Bearer x"}',
    );
    expect(args).toContain('mcp_servers.remote.default_tools_approval_mode="approve"');
    expect(args.join(' ')).not.toContain('mcp_servers.legacy');
  });
});

describe('user server rows', () => {
  it('gives stdio servers a usable base env without daemon secrets', () => {
    const db = new Db(':memory:');
    createUserMcpServer(db, {
      name: 'needs-path',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', 'tool'],
      env: { TOKEN: 't' },
    });
    const [spec] = enabledUserToolServers(db);
    expect(spec?.transport).toBe('stdio');
    if (spec?.transport !== 'stdio') throw new Error('expected stdio');
    expect(spec.env['PATH']).toBe(process.env['PATH']);
    expect(spec.env['TOKEN']).toBe('t');
    expect(Object.keys(spec.env)).not.toContain('PABOOT_TOKEN');
  });

  it('only injects enabled servers and maps both transports', () => {
    const db = new Db(':memory:');
    const stdioServer = createUserMcpServer(db, {
      name: 'local-tools',
      transport: 'stdio',
      command: 'node',
      args: ['server.js'],
      env: { TOKEN: 't' },
    });
    createUserMcpServer(db, {
      name: 'remote-tools',
      transport: 'http',
      url: 'https://mcp.example/mcp',
      headers: { Authorization: 'Bearer x' },
    });
    updateUserMcpServer(db, stdioServer.id, {
      name: 'local-tools',
      transport: 'stdio',
      command: 'node',
      args: ['server.js'],
      env: { TOKEN: 't' },
      enabled: false,
    });

    expect(enabledUserToolServers(db)).toEqual([
      {
        name: 'remote-tools',
        transport: 'http',
        url: 'https://mcp.example/mcp',
        headers: { Authorization: 'Bearer x' },
      },
    ]);
  });
});
