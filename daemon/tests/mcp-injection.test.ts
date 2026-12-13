import { describe, expect, it } from 'vitest';
import type { AppContext } from '../src/app/context';
import { perRunToolServers, taskToolServer } from '../src/mcp/injection';

function ctx(overrides: Partial<AppContext> = {}): AppContext {
  return {
    config: {
      host: '127.0.0.1',
      port: 4780,
      tls: false,
      token: 'operator-token',
      agentToken: 'agent-token',
      serverToken: 'server-token',
    },
    mcpServerPath: '/opt/paboot/mcp/servers/paboot_tasks/server.js',
    todoMcpServerPath: '/opt/paboot/mcp/servers/paboot_todos/server.js',
    memoryMcpServerPath: '/opt/paboot/mcp/servers/paboot_memory/server.js',
    planMcpServerPath: '/opt/paboot/mcp/servers/paboot_plans/server.js',
    ...overrides,
  } as unknown as AppContext;
}

describe('taskToolServer', () => {
  it('injects the server token, never the operator or agent token', () => {
    const spec = taskToolServer(ctx(), 'run-1');
    expect(spec.env.PABOOT_TOKEN).toBe('server-token');
    expect(spec.env.PABOOT_TOKEN).not.toBe('operator-token');
    expect(spec.env.PABOOT_TOKEN).not.toBe('agent-token');
    expect(spec.env.PABOOT_RUN_ID).toBe('run-1');
  });
});

describe('perRunToolServers', () => {
  it('mounts tasks, todos, and memory', () => {
    const specs = perRunToolServers(ctx(), 'run-1', 'builtin', 'session-1');
    expect(specs.map((spec) => spec.name)).toEqual([
      'paboot_tasks',
      'paboot_todos',
      'paboot_memory',
    ]);
    expect(specs[2]?.env).toMatchObject({
      PABOOT_SESSION_ID: 'session-1',
      PABOOT_TOKEN: 'server-token',
      PABOOT_RUNTIME: 'builtin',
    });
  });

  it('omits entries whose path is not wired (partial test contexts)', () => {
    const specs = perRunToolServers(
      ctx({
        mcpServerPath: '',
        todoMcpServerPath: '',
        memoryMcpServerPath: '',
        planMcpServerPath: '',
      }),
      'run-1',
      'claude',
      'session-1',
    );
    expect(specs).toEqual([]);
  });


  it('mounts the plan tool only for cabinet meetings', () => {
    const base = ctx();
    expect(
      perRunToolServers(base, 'run-1', 'builtin', 'session-1', { purpose: 'cabinet' }).map(
        (spec) => spec.name,
      ),
    ).toContain('paboot_plans');
    expect(
      perRunToolServers(base, 'run-1', 'builtin', 'session-1', { purpose: null }).map(
        (spec) => spec.name,
      ),
    ).not.toContain('paboot_plans');
    expect(
      perRunToolServers(base, 'run-1', 'builtin', 'session-1').map((spec) => spec.name),
    ).not.toContain('paboot_plans');
  });
});
