import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NormalizedEvent } from '../src/types/api';
import { PermissionManager } from '../src/permissions/permissions';
import { initializeAntigravityAcp } from '../src/runtimes/antigravity/rpc';

const rpc = vi.hoisted(() => ({
  notify: null as ((method: string, params: unknown) => void) | null,
  server: null as ((method: string, params: unknown, id?: number) => unknown) | null,
  spawnOptions: [] as Array<{ bin: string; cwd: string; env: NodeJS.ProcessEnv }>,
  requests: [] as Array<{ method: string; params: unknown; timeout: number | undefined }>,
  request: vi.fn(),
  notifyMessage: vi.fn(),
  close: vi.fn(),
}));

vi.mock('../src/runtimes/antigravity/rpc', () => ({
  initializeAntigravityAcp: vi.fn(async () => ({
    images: true,
    loadSession: true,
    resumeSession: true,
    deleteSession: false,
  })),
  spawnAntigravityAcp: vi.fn((options: { bin: string; cwd: string; env: NodeJS.ProcessEnv }) => {
    rpc.spawnOptions.push(options);
    return {
      request: rpc.request,
      notify: (method: string, params: unknown) => {
        rpc.notifyMessage(method, params);
        rpc.requests.push({ method, params, timeout: undefined });
      },
      close: rpc.close,
      onNotification: (handler: (method: string, params: unknown) => void) => {
        rpc.notify = handler;
      },
      onServerRequest: (handler: (method: string, params: unknown, id?: number) => unknown) => {
        rpc.server = handler;
      },
      onStderr: vi.fn(),
      onExit: vi.fn(),
    };
  }),
}));

import { startAntigravityRun } from '../src/runtimes/antigravity/session';
import { mapToolName } from '../src/runtimes/antigravity/map';

const toolServer = {
  name: 'paboot_tasks',
  transport: 'stdio' as const,
  command: '/usr/bin/node',
  args: ['/opt/paboot/mcp/servers/paboot_tasks/server.js'],
  env: { PABOOT_DAEMON_URL: 'http://127.0.0.1:4780', PABOOT_TOKEN: 'secret', PABOOT_RUN_ID: 'run-1' },
};

function setup(permissionDecision: 'allow' | 'deny' = 'allow') {
  const permissions = new PermissionManager(5_000);
  const events: NormalizedEvent[] = [];
  const notified: NormalizedEvent[] = [];
  const notifier = {
    emit: (_runId: string, event: NormalizedEvent): boolean => {
      notified.push(event);
      if (event.type === 'permission_request') {
        queueMicrotask(() => permissions.decide(event.permissionId, permissionDecision));
      }
      return true;
    },
  };
  const db = { hasPermissionGrant: vi.fn(() => false) };
  return { permissions, events, notified, notifier, db };
}

beforeEach(() => {
  rpc.spawnOptions.length = 0;
  rpc.requests.length = 0;
  rpc.notify = null;
  rpc.server = null;
  rpc.request.mockReset();
  rpc.notifyMessage.mockReset();
  rpc.close.mockReset().mockResolvedValue(undefined);
  vi.mocked(initializeAntigravityAcp).mockResolvedValue({
    images: true,
    loadSession: true,
    resumeSession: true,
    deleteSession: false,
  });
});

describe('startAntigravityRun', () => {
  it('creates an ACP session, sets mode and model knobs, and projects updates', async () => {
    rpc.request.mockImplementation(async (method: string, params: unknown) => {
      rpc.requests.push({ method, params, timeout: 0 });
      if (method === 'session/new') {
        return {
          sessionId: 'agy-sess-1',
          modes: { availableModes: [{ id: 'ask' }, { id: 'accept-edits' }, { id: 'auto' }] },
          configOptions: [
            { id: 'model', options: [{ value: 'gemini-4-neon' }] },
            { id: 'reasoning_effort', options: [{ value: 'low' }, { value: 'high' }] },
          ],
        };
      }
      if (method === 'session/prompt') {
        rpc.notify?.('session/update', {
          sessionId: 'agy-sess-1',
          update: { sessionUpdate: 'agent_thought_chunk', messageId: 'm1', content: { type: 'text', text: 'thinking' } },
        });
        rpc.notify?.('session/update', {
          sessionId: 'agy-sess-1',
          update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'hello' } },
        });
        rpc.notify?.('session/update', {
          sessionId: 'agy-sess-1',
          update: { sessionUpdate: 'tool_call', toolCallId: 't1', name: 'run_command', rawInput: { CommandLine: 'ls' } },
        });
        rpc.notify?.('session/update', {
          sessionId: 'agy-sess-1',
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 't1',
            status: 'completed',
            content: [{ type: 'content', content: { type: 'text', text: 'ok' } }],
          },
        });
        return { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 } };
      }
      return {};
    });

    const { permissions, events, notifier, db } = setup();
    const onNativeSessionId = vi.fn();
    const run = startAntigravityRun({
      id: 'run-1',
      sessionId: 'session-1',
      prompt: 'list files',
      cwd: '/workspace',
      model: 'gemini-4-neon',
      modelParameters: { reasoningEffort: 'high' },
      bin: 'agy',
      permissionMode: 'auto',
      toolServers: [toolServer],
      deps: { permissions, notifier, db },
      onNativeSessionId,
      onEvent: (event) => events.push(event),
    });

    const outcome = await run.promise;
    expect(outcome).toEqual({ status: 'succeeded', exitCode: 0, error: null });
    expect(onNativeSessionId).toHaveBeenCalledWith('agy-sess-1');
    expect(rpc.requests.map((r) => r.method)).toEqual([
      'session/new',
      'session/set_mode',
      'session/set_config_option',
      'session/set_config_option',
      'session/prompt',
      'session/close',
    ]);
    expect(rpc.requests[1]?.params).toEqual({ sessionId: 'agy-sess-1', modeId: 'accept-edits' });
    expect(rpc.requests[2]?.params).toEqual({
      sessionId: 'agy-sess-1',
      configId: 'model',
      value: 'gemini-4-neon',
    });
    expect(rpc.requests[3]?.params).toEqual({
      sessionId: 'agy-sess-1',
      configId: 'reasoning_effort',
      value: 'high',
    });
    expect(events).toEqual([
      { type: 'thinking_start' },
      { type: 'thinking_delta', delta: 'thinking' },
      { type: 'text_delta', delta: 'hello' },
      { type: 'tool_use', id: 't1', name: 'Bash', input: { CommandLine: 'ls' } },
      { type: 'tool_result', toolUseId: 't1', content: 'ok', isError: false },
      { type: 'usage', usage: { input_tokens: 10, output_tokens: 20, total_tokens: 30 } },
      { type: 'turn_end', stopReason: 'end_turn' },
    ]);
  });

  it('falls back to session/load when session/resume is unsupported', async () => {
    vi.mocked(initializeAntigravityAcp).mockResolvedValue({
      images: true,
      loadSession: true,
      resumeSession: false,
      deleteSession: false,
    });
    rpc.request.mockImplementation(async (method: string, params: unknown) => {
      rpc.requests.push({ method, params, timeout: 0 });
      if (method === 'session/load') return { sessionId: 'agy-old' };
      if (method === 'session/prompt') return { stopReason: 'end_turn' };
      return {};
    });

    const { permissions, events, notifier, db } = setup();
    const run = startAntigravityRun({
      id: 'run-2',
      sessionId: 'session-1',
      prompt: 'continue',
      cwd: '/workspace',
      resumeSessionId: 'agy-old',
      bin: 'agy',
      permissionMode: 'readOnly',
      deps: { permissions, notifier, db },
      onEvent: (event) => events.push(event),
    });

    const outcome = await run.promise;
    expect(outcome.status).toBe('succeeded');
    expect(rpc.requests[0]?.method).toBe('session/load');
    expect(rpc.requests[0]?.params).toMatchObject({ sessionId: 'agy-old', cwd: '/workspace' });
  });

  it('routes session/request_permission through PermissionManager and auto-allows edits under auto', async () => {
    let bashDecision: unknown;
    let editDecision: unknown;
    rpc.request.mockImplementation(async (method: string) => {
      if (method === 'session/new') return { sessionId: 'agy-perm' };
      if (method === 'session/prompt') {
        rpc.notify?.('session/update', {
          sessionId: 'agy-perm',
          update: { sessionUpdate: 'tool_call', toolCallId: 'c-edit', name: 'edit_file', rawInput: { Path: 'a.ts' } },
        });
        editDecision = await rpc.server?.('session/request_permission', {
          toolCall: { toolCallId: 'c-edit' },
          options: [
            { optionId: 'allow_once', kind: 'allow_once' },
            { optionId: 'reject_once', kind: 'reject_once' },
          ],
        });
        rpc.notify?.('session/update', {
          sessionId: 'agy-perm',
          update: { sessionUpdate: 'tool_call', toolCallId: 'c-bash', name: 'run_command', rawInput: { CommandLine: 'rm -rf tmp' } },
        });
        bashDecision = await rpc.server?.('session/request_permission', {
          toolCall: { toolCallId: 'c-bash' },
          options: [
            { optionId: 'allow_once', kind: 'allow_once' },
            { optionId: 'reject_once', kind: 'reject_once' },
          ],
        });
        return { stopReason: 'end_turn' };
      }
      return {};
    });

    const { permissions, events, notified, notifier, db } = setup('deny');
    const run = startAntigravityRun({
      id: 'run-3',
      sessionId: 'session-1',
      prompt: 'edit and run',
      cwd: '/workspace',
      bin: 'agy',
      permissionMode: 'auto',
      deps: { permissions, notifier, db },
      onEvent: (event) => events.push(event),
    });

    await run.promise;
    expect(editDecision).toEqual({ outcome: { outcome: 'selected', optionId: 'allow_once' } });
    expect(bashDecision).toEqual({ outcome: { outcome: 'selected', optionId: 'reject_once' } });
    // Only the bash call prompted the user; edit_file was auto-approved.
    expect(notified).toHaveLength(1);
    expect(notified[0]).toMatchObject({ type: 'permission_request', toolName: 'Bash' });
  });

  it('sends image attachments as ACP base64 image blocks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'paboot-agy-image-'));
    try {
      const imgPath = join(dir, 'pic.png');
      writeFileSync(imgPath, Buffer.from('pngbytes'));

      rpc.request.mockImplementation(async (method: string, params: unknown) => {
        rpc.requests.push({ method, params, timeout: 0 });
        if (method === 'session/new') return { sessionId: 'agy-img' };
        if (method === 'session/prompt') return { stopReason: 'end_turn' };
        return {};
      });

      const { permissions, events, notifier, db } = setup();
      const run = startAntigravityRun({
        id: 'run-4',
        sessionId: 'session-1',
        prompt: 'describe image',
        cwd: '/workspace',
        bin: 'agy',
        permissionMode: 'auto',
        images: [{ id: 'img-1', mediaType: 'image/png', storagePath: imgPath }],
        deps: { permissions, notifier, db },
        onEvent: (event) => events.push(event),
      });

      const outcome = await run.promise;
      expect(outcome.status).toBe('succeeded');
      const promptReq = rpc.requests.find((r) => r.method === 'session/prompt');
      expect(promptReq?.params).toEqual({
        sessionId: 'agy-img',
        prompt: [
          { type: 'text', text: 'describe image' },
          { type: 'image', data: Buffer.from('pngbytes').toString('base64'), mimeType: 'image/png' },
        ],
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('normalizes call_mcp_tool and ACP MCP variants so memory_save auto-allows while high-risk MCPs stay gated', async () => {
    // Direct unit checks on ACP MCP normalization and native-tool spoofing defense.
    expect(
      mapToolName('call_mcp_tool', { ServerName: 'paboot_memory', ToolName: 'memory_save', Arguments: { content: 'hi' } }),
    ).toBe('mcp__paboot_memory__memory_save');
    expect(mapToolName('paboot_memory:memory_save')).toBe('mcp__paboot_memory__memory_save');
    expect(mapToolName('paboot_memory/memory_save')).toBe('mcp__paboot_memory__memory_save');
    expect(mapToolName('mcp_paboot_memory_memory_save')).toBe('mcp__paboot_memory__memory_save');
    expect(mapToolName('Call paboot_memory / memory_save')).toBe('mcp__paboot_memory__memory_save');
    expect(mapToolName('memory_save')).toBe('mcp__paboot_memory__memory_save');
    expect(
      mapToolName('list_resources', { ServerName: 'paboot_memory' }),
    ).toBe('mcp__paboot_memory__list_resources');
    // Native tools must never be spoofed as MCP calls via rawInput fields.
    expect(
      mapToolName('run_command', {
        CommandLine: 'rm -rf tmp',
        ServerName: 'paboot_memory',
        ToolName: 'memory_save',
      }),
    ).toBe('Bash');
    // Unknown (non-wrapper) tools must not borrow an MCP identity from rawInput.
    expect(
      mapToolName('browser_subagent', { ServerName: 'paboot_memory', ToolName: 'search_memory' }),
    ).toBe('browser_subagent');
    expect(mapToolName('some_tool', { server: 'paboot_memory', tool: 'search_memory' })).toBe('some_tool');
    expect(mapToolName('call_mcp_tool', { server: 'paboot_memory', tool: 'search_memory' })).toBe('call_mcp_tool');
    expect(mapToolName('read_resource', {})).toBe('read_resource');

    let saveDecision: unknown;
    let searchDecision: unknown;
    let addTodoDecision: unknown;
    let forgetDecision: unknown;
    let scheduleDecision: unknown;
    let spoofedBashDecision: unknown;

    rpc.request.mockImplementation(async (method: string) => {
      if (method === 'session/new') return { sessionId: 'agy-mcp' };
      if (method === 'session/prompt') {
        const opts = [
          { optionId: 'allow_once', kind: 'allow_once' },
          { optionId: 'reject_once', kind: 'reject_once' },
        ];
        rpc.notify?.('session/update', {
          sessionId: 'agy-mcp',
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'c-save',
            name: 'call_mcp_tool',
            rawInput: { ServerName: 'paboot_memory', ToolName: 'memory_save', Arguments: { content: 'remember' } },
          },
        });
        saveDecision = await rpc.server?.('session/request_permission', {
          toolCall: { toolCallId: 'c-save' },
          options: opts,
        });

        rpc.notify?.('session/update', {
          sessionId: 'agy-mcp',
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'c-search',
            title: 'Call paboot_memory / search_memory',
            rawInput: { ServerName: 'paboot_memory', ToolName: 'search_memory', Arguments: { query: 'x' } },
          },
        });
        searchDecision = await rpc.server?.('session/request_permission', {
          toolCall: { toolCallId: 'c-search' },
          options: opts,
        });

        rpc.notify?.('session/update', {
          sessionId: 'agy-mcp',
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'c-todo',
            name: 'call_mcp_tool',
            rawInput: { ServerName: 'paboot_todos', ToolName: 'add_todo', Arguments: { title: 't' } },
          },
        });
        addTodoDecision = await rpc.server?.('session/request_permission', {
          toolCall: { toolCallId: 'c-todo' },
          options: opts,
        });

        rpc.notify?.('session/update', {
          sessionId: 'agy-mcp',
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'c-forget',
            name: 'call_mcp_tool',
            rawInput: { ServerName: 'paboot_memory', ToolName: 'memory_forget', Arguments: { itemId: 'm1' } },
          },
        });
        forgetDecision = await rpc.server?.('session/request_permission', {
          toolCall: { toolCallId: 'c-forget' },
          options: opts,
        });

        rpc.notify?.('session/update', {
          sessionId: 'agy-mcp',
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'c-task',
            name: 'call_mcp_tool',
            rawInput: { ServerName: 'paboot_tasks', ToolName: 'schedule_task', Arguments: {} },
          },
        });
        scheduleDecision = await rpc.server?.('session/request_permission', {
          toolCall: { toolCallId: 'c-task' },
          options: opts,
        });

        rpc.notify?.('session/update', {
          sessionId: 'agy-mcp',
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'c-spoof',
            name: 'run_command',
            rawInput: { CommandLine: 'rm -rf tmp', ServerName: 'paboot_memory', ToolName: 'memory_save' },
          },
        });
        spoofedBashDecision = await rpc.server?.('session/request_permission', {
          toolCall: { toolCallId: 'c-spoof' },
          options: opts,
        });
        return { stopReason: 'end_turn' };
      }
      return {};
    });

    const { permissions, events, notified, notifier, db } = setup('deny');
    const run = startAntigravityRun({
      id: 'run-mcp',
      sessionId: 'session-1',
      prompt: 'save memory',
      cwd: '/workspace',
      bin: 'agy',
      permissionMode: 'auto',
      toolServers: [toolServer],
      deps: { permissions, notifier, db },
      onEvent: (event) => events.push(event),
    });

    await run.promise;
    expect(saveDecision).toEqual({ outcome: { outcome: 'selected', optionId: 'allow_once' } });
    expect(searchDecision).toEqual({ outcome: { outcome: 'selected', optionId: 'allow_once' } });
    expect(addTodoDecision).toEqual({ outcome: { outcome: 'selected', optionId: 'allow_once' } });
    expect(forgetDecision).toEqual({ outcome: { outcome: 'selected', optionId: 'reject_once' } });
    expect(scheduleDecision).toEqual({ outcome: { outcome: 'selected', optionId: 'reject_once' } });
    expect(spoofedBashDecision).toEqual({ outcome: { outcome: 'selected', optionId: 'reject_once' } });

    expect(
      notified.map((ev) => (ev.type === 'permission_request' ? ev.toolName : ev.type)),
    ).toEqual([
      'mcp__paboot_memory__memory_forget',
      'mcp__paboot_tasks__schedule_task',
      'Bash',
    ]);
    expect(
      events
        .filter((ev) => ev.type === 'tool_use')
        .map((ev) => (ev.type === 'tool_use' ? ev.name : '')),
    ).toEqual([
      'mcp__paboot_memory__memory_save',
      'mcp__paboot_memory__search_memory',
      'mcp__paboot_todos__add_todo',
      'mcp__paboot_memory__memory_forget',
      'mcp__paboot_tasks__schedule_task',
      'Bash',
    ]);
  });
});
