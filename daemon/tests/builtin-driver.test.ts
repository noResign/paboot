import fs from 'node:fs';
import http, { type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import type { AppContext } from '../src/app/context';
import { AttachmentStore } from '../src/attachments/store';
import { Db } from '../src/db/db';
import { KnowledgeStore } from '../src/knowledge/store';
import { PermissionManager } from '../src/permissions/permissions';
import { RunNotifier } from '../src/runs/run-notifier';
import { SessionNotifier } from '../src/runs/session-notifier';
import { startSessionRun, type RunSink } from '../src/runs/run-service';
import { getActiveRun } from '../src/runtimes/active-runs';
import { DEFAULT_BUILTIN_CONFIG, type BuiltinRuntimeConfig } from '../src/runtimes/builtin/config';
import { createBuiltinDriver } from '../src/runtimes/builtin/driver';
import { resetTokenCalibration } from '../src/runtimes/builtin/tokens';
import type { ProductPermissionMode } from '../src/permissions/permission-mode';
import { createRegistry } from '../src/runtimes/registry';
import { createAgent } from '../src/agents/service';
import type { Agent } from '../src/agents/types';
import type { SseFrame } from '../src/types/api';

const dbs: Db[] = [];
const servers: Server[] = [];
const dirs: string[] = [];
const envBackup = new Map<string, string | undefined>();

afterEach(async () => {
  resetTokenCalibration();
  for (const [key, value] of envBackup) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  envBackup.clear();
  for (const db of dbs.splice(0)) db.close();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix = 'paboot-builtin-driver-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function setEnv(key: string, value: string | undefined): void {
  if (!envBackup.has(key)) envBackup.set(key, process.env[key]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

function pngBytes(): Buffer {
  const buffer = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(1, 16);
  buffer.writeUInt32BE(1, 20);
  buffer[24] = 8;
  buffer[25] = 6;
  return buffer;
}

interface FakeProvider {
  url: string;
  requests: Array<Record<string, unknown>>;
  paths: string[];
  requestCount: number;
}

async function fakeProvider(responder: (request: Record<string, unknown>, index: number, res: http.ServerResponse) => void): Promise<FakeProvider> {
  const state: FakeProvider = { url: '', requests: [], paths: [], requestCount: 0 };
  const server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      state.requestCount += 1;
      const parsed = JSON.parse(body) as Record<string, unknown>;
      state.requests.push(parsed);
      state.paths.push(req.url ?? '');
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      responder(parsed, state.requestCount, res);
    });
  });
  servers.push(server);
  server.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  state.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return state;
}

function sse(res: http.ServerResponse, data: unknown): void {
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function finishText(res: http.ServerResponse, text: string): void {
  sse(res, { choices: [{ delta: { content: text }, finish_reason: null }] });
  sse(res, { choices: [{ delta: {}, finish_reason: 'stop' }] });
  sse(res, { choices: [], usage: { prompt_tokens: 10, completion_tokens: 4 } });
  res.write('data: [DONE]\n\n');
  res.end();
}

function fakeToolCall(res: http.ServerResponse): void {
  fakeToolCalls(res, [
    { id: 'call_read', name: 'Read', arguments: '{"file_path":"hello.txt"}' },
  ]);
}

function fakeToolCalls(
  res: http.ServerResponse,
  calls: Array<{ id: string; name: string; arguments: string }>,
): void {
  sse(res, {
    choices: [{
      delta: {
        tool_calls: calls.map((call, index) => ({
          index,
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: call.arguments },
        })),
      },
      finish_reason: null,
    }],
  });
  sse(res, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] });
  sse(res, { choices: [], usage: { prompt_tokens: 8, completion_tokens: 2 } });
  res.write('data: [DONE]\n\n');
  res.end();
}

interface Harness {
  ctx: AppContext;
  db: Db;
  store: AttachmentStore;
  workspaceId: string;
  sessionId: string;
  root: string;
}

function harness(
  builtinConfig?: BuiltinRuntimeConfig,
  sessionTitle: string | null = 'Session under test',
): Harness {
  const root = tempDir('paboot-builtin-workspace-');
  const dataDir = tempDir('paboot-builtin-data-');
  const db = new Db(':memory:');
  dbs.push(db);
  const workspace = db.workspaces.seedDefaultWorkspace(root, 'ask');
  if (!workspace) throw new Error('workspace not created');
  const session = db.sessions.createSession({
    id: 'session-1',
    runtime: 'builtin',
    workspaceId: workspace.id,
    permissionMode: 'ask',
    cwd: root,
    model: 'fake:fake-model',
    // A non-default title keeps the auto-title request out of scripted runs.
    title: sessionTitle,
  });
  const notifier = new RunNotifier();
  const sessionNotifier = new SessionNotifier();
  const permissions = new PermissionManager(1_000);
  const knowledge = new KnowledgeStore(dataDir);
  const attachments = new AttachmentStore(db, dataDir);
  const registry = createRegistry();
  const ctx = {
    config: {
      dataDir,
      host: '127.0.0.1',
      port: 0,
      token: 'test-token',
      agentToken: 'agent-token',
      serverToken: 'server-token',
      permissionMode: 'ask',
      runIdleTimeoutMs: 0,
    },
    db,
    knowledge,
    attachments,
    registry,
    builtinConfig,
    permissions,
    notifier,
    sessionNotifier,
    hookPath: '/missing-hook.js',
    mcpServerPath: '/missing-mcp-server.js',
  } as unknown as AppContext;
  registry.registerDriver(createBuiltinDriver(ctx));
  return { ctx, db, store: attachments, workspaceId: workspace.id, sessionId: session.id, root };
}

function sinkFrames(frames: SseFrame[], onFrame?: (frame: SseFrame) => void): RunSink {
  return {
    begin: () => undefined,
    frame: (frame) => {
      frames.push(frame);
      onFrame?.(frame);
    },
    end: () => undefined,
  };
}

async function start(h: Harness, options: {
  prompt: string;
  model?: string | null;
  permissionMode?: ProductPermissionMode;
  attachmentIds?: string[];
  frames: SseFrame[];
  onFrame?: (frame: SseFrame) => void;
  agent?: Agent;
  roomSystem?: string;
  roomContext?: string;
}) {
  const session = h.db.sessions.getSession(h.sessionId)!;
  const workspace = h.db.workspaces.getWorkspace(h.workspaceId)!;
  const driver = h.ctx.registry.driver('builtin')!;
  return startSessionRun(h.ctx, {
    session,
    workspace,
    prompt: options.prompt,
    driver,
    permissionMode: options.permissionMode ?? 'ask',
    model: options.model === undefined ? session.model : options.model,
    modelParameters: null,
    attachmentIds: options.attachmentIds,
    trigger: 'user',
    ...(options.agent ? { agent: options.agent } : {}),
    ...(options.roomSystem ? { roomSystem: options.roomSystem } : {}),
    ...(options.roomContext ? { roomContext: options.roomContext } : {}),
    sink: sinkFrames(options.frames, options.onFrame),
  });
}

describe('builtin driver E2E with fake provider', () => {
  it('runs text -> Read tool -> tool result -> final text and persists transcript', async () => {
    const provider = await fakeProvider((_body, index, res) => {
      if (index === 1) fakeToolCall(res);
      else finishText(res, 'The file says hello from the file.');
    });
    setEnv('PABOOT_LLM_PROVIDERS', JSON.stringify({
      providers: [{
        id: 'fake',
        kind: 'openai',
        baseUrl: provider.url,
        apiKey: 'fake-key',
        models: [{
          id: 'fake-model',
          supportsTools: true,
          supportsImages: true,
          price: { inputPerMTok: 1, outputPerMTok: 2 },
        }],
      }],
    }));
    setEnv('PABOOT_LLM_PROVIDERS_FILE', path.join(tempDir('paboot-builtin-empty-'), 'missing.json'));

    const h = harness();
    fs.writeFileSync(path.join(h.root, 'hello.txt'), 'hello from the file\n');
    const frames: SseFrame[] = [];
    const handle = await start(h, { prompt: 'Read hello.txt', frames });
    const outcome = await handle.done;

    expect(outcome).toMatchObject({ status: 'succeeded', error: null });
    expect(provider.requestCount).toBe(2);
    const eventTypes = frames.map((frame) => frame.event.type);
    expect(eventTypes).toContain('text_delta');
    expect(eventTypes).toContain('tool_use');
    expect(eventTypes).toContain('tool_result');
    expect(eventTypes).toContain('turn_end');

    const usage = frames
      .filter((frame) => frame.event.type === 'usage')
      .map((frame) => frame.event as Extract<SseFrame['event'], { type: 'usage' }>);
    // Mid-run frames only carry context occupancy; the cumulative token total
    // is emitted once, when the turn ends (same timing as Claude / Codex).
    expect(usage.filter((frame) => frame.usage === null).length).toBeGreaterThan(0);
    const finalUsage = usage.filter((frame) => frame.usage !== null).at(-1);
    expect(finalUsage?.usage).toMatchObject({ input_tokens: 18, output_tokens: 6 });
    expect(finalUsage?.costUsd).toBeCloseTo(0.00003, 9);
    expect(frames.find((frame) => frame.event.type === 'tool_result')?.event).toMatchObject({
      toolUseId: 'call_read',
      isError: false,
    });
    expect(JSON.stringify(frames.find((frame) => frame.event.type === 'tool_result')?.event)).toContain(
      'hello from the file',
    );

    const second = provider.requests[1] as { messages: Array<Record<string, unknown>> };
    expect(JSON.stringify(second.messages)).toContain('hello from the file');
    expect((h.db.runs.getRun(handle.runId)?.status)).toBe('succeeded');

    const thread = h.db.messages.getNativeThreadForSession(h.sessionId, 'builtin');
    const messages = h.db.messages.listNativeMessages(thread!.id);
    expect(messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'tool',
      'assistant',
    ]);
    // Runtime context belongs to the system prompt now, not the transcript.
    expect(messages.some((message) => message.source.kind === 'runtime-context')).toBe(false);
    expect(messages[1]?.blocks).toContainEqual(
      expect.objectContaining({ type: 'tool_call', name: 'Read', id: 'call_read' }),
    );
    expect(messages[2]?.blocks).toContainEqual(
      expect.objectContaining({ type: 'tool_result', toolUseId: 'call_read' }),
    );
  });

  it('generates a session title on the first turn with a tool-free request', async () => {
    const provider = await fakeProvider((body, _index, res) => {
      // The title call never declares tools; the agent turn always does.
      if (!Array.isArray(body['tools'])) finishText(res, 'Title: "Fix login error"');
      else finishText(res, 'Fixed.');
    });
    setEnv('PABOOT_LLM_PROVIDERS', JSON.stringify({
      providers: [{
        id: 'fake',
        kind: 'openai',
        baseUrl: provider.url,
        apiKey: 'fake-key',
        models: [{ id: 'fake-model', supportsTools: true, supportsImages: true }],
      }],
    }));
    setEnv('PABOOT_LLM_PROVIDERS_FILE', path.join(tempDir('paboot-builtin-empty-'), 'missing.json'));

    const h = harness(undefined, null);
    const frames: SseFrame[] = [];
    const handle = await start(h, { prompt: 'Fix the login 500 error', frames });
    await handle.done;

    expect(h.db.sessions.getSession(h.sessionId)?.title).toBe('Fix login error');
    const titleRequest = provider.requests.find((request) => !Array.isArray(request['tools']));
    expect(titleRequest).toMatchObject({
      model: 'fake-model',
      max_completion_tokens: 48,
      temperature: 0,
    });
  });

  it('derives the title from the raw prompt even when per-turn context is prepended', async () => {
    const provider = await fakeProvider((body, _index, res) => {
      if (!Array.isArray(body['tools'])) finishText(res, 'Better login fix');
      else finishText(res, 'Fixed.');
    });
    setEnv('PABOOT_LLM_PROVIDERS', JSON.stringify({
      providers: [{
        id: 'fake',
        kind: 'openai',
        baseUrl: provider.url,
        apiKey: 'fake-key',
        models: [{ id: 'fake-model', supportsTools: true, supportsImages: true }],
      }],
    }));
    setEnv('PABOOT_LLM_PROVIDERS_FILE', path.join(tempDir('paboot-builtin-empty-'), 'missing.json'));

    const h = harness(undefined, 'Fix the login 500 error');
    const frames: SseFrame[] = [];
    const handle = await start(h, {
      prompt: 'Fix the login 500 error',
      frames,
      roomContext: '## Room timeline\n- other agent: hello',
    });
    await handle.done;

    expect(h.db.sessions.getSession(h.sessionId)?.title).toBe('Better login fix');
    const titleRequest = provider.requests.find((request) => !Array.isArray(request['tools']));
    const serialized = JSON.stringify(titleRequest);
    expect(serialized).toContain('Fix the login 500 error');
    expect(serialized).not.toContain('Room timeline');
  });

  it('reconstructs earlier turns from the durable transcript on the next run', async () => {
    let call = 0;
    const provider = await fakeProvider((_body, _index, res) => {
      call += 1;
      finishText(res, call === 1 ? 'first answer' : 'second answer');
    });
    setEnv('PABOOT_LLM_PROVIDERS', JSON.stringify({
      providers: [{
        id: 'fake',
        kind: 'openai',
        baseUrl: provider.url,
        apiKey: 'fake-key',
        models: [{ id: 'fake-model', supportsTools: true, supportsImages: true }],
      }],
    }));
    setEnv('PABOOT_LLM_PROVIDERS_FILE', path.join(tempDir('paboot-builtin-empty-'), 'missing.json'));

    const h = harness();
    const firstFrames: SseFrame[] = [];
    await (await start(h, { prompt: 'first prompt', frames: firstFrames })).done;
    const secondFrames: SseFrame[] = [];
    const second = await start(h, { prompt: 'second prompt', frames: secondFrames });
    await second.done;

    const secondRequest = provider.requests[1] as { messages: Array<Record<string, unknown>> };
    const serialized = JSON.stringify(secondRequest.messages);
    expect(serialized).toContain('first prompt');
    expect(serialized).toContain('first answer');
    expect(serialized).toContain('second prompt');
    expect(secondFrames.some(
      (frame) => frame.event.type === 'text_delta' && frame.event.delta === 'second answer',
    )).toBe(true);
  });

  it('sends image refs to a vision model and binds the attachment', async () => {
    const provider = await fakeProvider((_body, _index, res) => {
      finishText(res, 'I can see the image.');
    });
    setEnv('PABOOT_LLM_PROVIDERS', JSON.stringify({
      providers: [{
        id: 'fake',
        kind: 'openai',
        baseUrl: provider.url,
        apiKey: 'fake-key',
        models: [{ id: 'fake-model', supportsTools: true, supportsImages: true }],
      }],
    }));
    setEnv('PABOOT_LLM_PROVIDERS_FILE', path.join(tempDir('paboot-builtin-empty-'), 'missing.json'));

    const h = harness();
    const attachment = await h.store.saveImage(pngBytes(), 'image/png');
    const frames: SseFrame[] = [];
    const handle = await start(h, {
      prompt: 'What is in this image?',
      attachmentIds: [attachment.id],
      frames,
    });
    const outcome = await handle.done;

    expect(outcome.status).toBe('succeeded');
    const first = provider.requests[0] as { messages: Array<Record<string, unknown>> };
    const serialized = JSON.stringify(first.messages);
    expect(serialized).toContain('"type":"image_url"');
    expect(serialized).toContain('data:image/png;base64,');
    expect(h.store.get(attachment.id)).toMatchObject({
      sessionId: h.sessionId,
      workspaceId: h.workspaceId,
    });
  });

  it('cancels a live stream and ends the run without a hanging tool call', async () => {
    const provider = await fakeProvider((_body, _index, res) => {
      sse(res, { choices: [{ delta: { content: 'partial output' }, finish_reason: null }] });
      // Keep the response open until the client aborts.
      res.on('close', () => res.end());
    });
    setEnv('PABOOT_LLM_PROVIDERS', JSON.stringify({
      providers: [{
        id: 'fake',
        kind: 'openai',
        baseUrl: provider.url,
        apiKey: 'fake-key',
        models: [{ id: 'fake-model', supportsTools: true, supportsImages: true }],
      }],
    }));
    setEnv('PABOOT_LLM_PROVIDERS_FILE', path.join(tempDir('paboot-builtin-empty-'), 'missing.json'));

    const h = harness();
    const frames: SseFrame[] = [];
    let handle: Awaited<ReturnType<typeof start>> | null = null;
    let cancelled = false;
    handle = await start(h, {
      prompt: 'Stream until cancelled',
      frames,
      onFrame: (frame) => {
        if (!cancelled && frame.event.type === 'text_delta') {
          cancelled = true;
          getActiveRun(handle!.runId)?.cancel('test cancel');
        }
      },
    });
    const outcome = await handle.done;

    expect(outcome.status).toBe('cancelled');
    expect(h.db.runs.getRun(handle.runId)?.status).toBe('cancelled');
    expect(frames.some((frame) => frame.event.type === 'tool_use')).toBe(false);
    expect(frames.some(
      (frame) => frame.event.type === 'turn_end' && frame.event.stopReason === 'cancelled',
    )).toBe(true);
    expect(provider.requestCount).toBe(1);
  });

  it('pairs every tool call when a batch is cancelled, keeping the session usable', async () => {
    const provider = await fakeProvider((_body, index, res) => {
      if (index === 1) {
        fakeToolCalls(res, [
          { id: 'call_a', name: 'Read', arguments: '{"file_path":"a.txt"}' },
          { id: 'call_b', name: 'Read', arguments: '{"file_path":"b.txt"}' },
        ]);
      } else {
        finishText(res, 'continued after cancel');
      }
    });
    setEnv('PABOOT_LLM_PROVIDERS', JSON.stringify({
      providers: [{
        id: 'fake',
        kind: 'openai',
        baseUrl: provider.url,
        apiKey: 'fake-key',
        models: [{ id: 'fake-model', supportsTools: true, supportsImages: true }],
      }],
    }));
    setEnv('PABOOT_LLM_PROVIDERS_FILE', path.join(tempDir('paboot-builtin-empty-'), 'missing.json'));

    const h = harness();
    fs.writeFileSync(path.join(h.root, 'a.txt'), 'a\n');
    fs.writeFileSync(path.join(h.root, 'b.txt'), 'b\n');

    const frames: SseFrame[] = [];
    let cancelled = false;
    const first = await start(h, {
      prompt: 'read both files',
      frames,
      onFrame: (frame) => {
        if (!cancelled && frame.event.type === 'tool_use') {
          cancelled = true;
          getActiveRun(frame.runId)?.cancel('test cancel');
        }
      },
    });
    expect((await first.done).status).toBe('cancelled');

    const thread = h.db.messages.getNativeThreadForSession(h.sessionId, 'builtin')!;
    const messages = h.db.messages.listNativeMessages(thread.id);
    const callIds = messages
      .flatMap((message) => message.blocks)
      .filter((block): block is Extract<typeof block, { type: 'tool_call' }> => block.type === 'tool_call')
      .map((block) => block.id);
    const resultIds = messages
      .flatMap((message) => message.blocks)
      .filter((block): block is Extract<typeof block, { type: 'tool_result' }> => block.type === 'tool_result')
      .map((block) => block.toolUseId);
    expect(callIds).toEqual(['call_a', 'call_b']);
    expect(resultIds).toEqual(expect.arrayContaining(['call_a', 'call_b']));

    const second = await start(h, { prompt: 'continue', frames: [] });
    expect((await second.done).status).toBe('succeeded');
    const followUp = provider.requests[1] as { messages: Array<Record<string, unknown>> };
    const serialized = JSON.stringify(followUp.messages);
    expect(serialized).toContain('"tool_call_id":"call_a"');
    expect(serialized).toContain('"tool_call_id":"call_b"');
  });

  it('calibrates token estimates from real provider usage across steps', async () => {
    const provider = await fakeProvider((_body, index, res) => {
      if (index === 1) {
        sse(res, {
          choices: [{
            delta: {
              tool_calls: [{
                index: 0,
                id: 'call_read',
                type: 'function',
                function: { name: 'Read', arguments: '{"file_path":"hello.txt"}' },
              }],
            },
            finish_reason: null,
          }],
        });
        sse(res, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] });
        // Deliberately far above the text estimate so the calibrator clamps up.
        sse(res, { choices: [], usage: { prompt_tokens: 100_000, completion_tokens: 2 } });
        res.write('data: [DONE]\n\n');
        res.end();
      } else {
        finishText(res, 'done');
      }
    });
    setEnv('PABOOT_LLM_PROVIDERS', JSON.stringify({
      providers: [{
        id: 'fake',
        kind: 'openai',
        baseUrl: provider.url,
        apiKey: 'fake-key',
        models: [{
          id: 'fake-model',
          contextWindow: 128_000,
          supportsTools: true,
          supportsImages: true,
        }],
      }],
    }));
    setEnv('PABOOT_LLM_PROVIDERS_FILE', path.join(tempDir('paboot-builtin-empty-'), 'missing.json'));

    const h = harness();
    fs.writeFileSync(path.join(h.root, 'hello.txt'), 'hello\n');
    fs.writeFileSync(
      path.join(h.root, 'CLAUDE.md'),
      `# Instructions\n${'x'.repeat(32 * 1024)}`,
    );

    const handle = await start(h, { prompt: 'Read hello.txt', frames: [] });
    expect((await handle.done).status).toBe('succeeded');

    const docsLength = (request: Record<string, unknown>): number => {
      const messages = (request['messages'] ?? []) as Array<{ content: unknown }>;
      for (const message of messages) {
        const serialized = JSON.stringify(message.content);
        if (serialized.includes('Project instructions')) return serialized.length;
      }
      return 0;
    };
    const first = docsLength(provider.requests[0] as Record<string, unknown>);
    const second = docsLength(provider.requests[1] as Record<string, unknown>);
    expect(first).toBeGreaterThan(0);
    expect(second).toBeGreaterThan(0);
    expect(second).toBeLessThan(first);
  });

  it('compacts older turns before the request when the context is near the window', async () => {
    const provider = await fakeProvider((body, _index, res) => {
      const tools = body['tools'];
      if (!Array.isArray(tools) || tools.length === 0) {
        // Summary request from the compactor: no tool schemas.
        finishText(res, 'SUMMARY_MARKER');
        return;
      }
      finishText(res, 'done');
    });
    setEnv('PABOOT_LLM_PROVIDERS', JSON.stringify({
      providers: [{
        id: 'fake',
        kind: 'openai',
        baseUrl: provider.url,
        apiKey: 'fake-key',
        models: [{ id: 'fake-model', contextWindow: 2_000, supportsTools: true }],
      }],
    }));
    setEnv('PABOOT_LLM_PROVIDERS_FILE', path.join(tempDir('paboot-builtin-empty-'), 'missing.json'));

    const config: BuiltinRuntimeConfig = {
      ...DEFAULT_BUILTIN_CONFIG,
      context: {
        ...DEFAULT_BUILTIN_CONFIG.context,
        compaction: {
          ...DEFAULT_BUILTIN_CONFIG.context.compaction,
          triggerAt: 0.2,
          keepRecentRatio: 0.001,
          minCompactTokens: 1,
          maxSummaryTokens: 128,
        },
      },
    };
    const h = harness(config);
    const thread = h.db.messages.createNativeThread({ sessionId: h.sessionId, agentId: 'builtin' });
    h.db.messages.appendNativeMessage({
      threadId: thread.id,
      role: 'user',
      blocks: [{ type: 'text', text: `OLD_MARKER ${'old context '.repeat(200)}` }],
      source: { kind: 'user' },
      runId: null,
      step: null,
    });
    h.db.messages.appendNativeMessage({
      threadId: thread.id,
      role: 'assistant',
      blocks: [{ type: 'text', text: 'old answer' }],
      source: { kind: 'model', provider: 'fake', model: 'fake-model' },
      runId: null,
      step: null,
    });
    h.db.messages.appendNativeMessage({
      threadId: thread.id,
      role: 'user',
      blocks: [{ type: 'text', text: 'earlier turn' }],
      source: { kind: 'user' },
      runId: null,
      step: null,
    });
    h.db.messages.appendNativeMessage({
      threadId: thread.id,
      role: 'assistant',
      blocks: [{ type: 'text', text: 'earlier answer' }],
      source: { kind: 'model', provider: 'fake', model: 'fake-model' },
      runId: null,
      step: null,
    });

    const frames: SseFrame[] = [];
    const handle = await start(h, { prompt: 'continue now', frames });
    expect((await handle.done).status).toBe('succeeded');

    const compactions = h.db.messages.listNativeCompactions(thread.id);
    expect(compactions).toHaveLength(1);
    expect(compactions[0]!.summary).toBe('SUMMARY_MARKER');
    expect(frames.map((frame) => frame.event)).toContainEqual(
      expect.objectContaining({ type: 'context_compacted' }),
    );

    const summaryRequest = JSON.stringify(provider.requests[0]);
    expect(summaryRequest).toContain('OLD_MARKER');
    const agentRequest = JSON.stringify(provider.requests.at(-1));
    expect(agentRequest).toContain('SUMMARY_MARKER');
    expect(agentRequest).not.toContain('OLD_MARKER');
  });

  it('blocks on AskUserQuestion and feeds the answer back to the model', async () => {
    const questions = [
      {
        question: 'Which database?',
        header: 'DB',
        multiSelect: false,
        options: [{ label: 'SQLite' }, { label: 'Postgres' }],
      },
    ];
    const provider = await fakeProvider((_body, index, res) => {
      if (index === 1) {
        fakeToolCalls(res, [
          {
            id: 'call_question',
            name: 'AskUserQuestion',
            arguments: JSON.stringify({ questions }),
          },
        ]);
      } else {
        finishText(res, 'done');
      }
    });
    setEnv('PABOOT_LLM_PROVIDERS', JSON.stringify({
      providers: [{
        id: 'fake',
        kind: 'openai',
        baseUrl: provider.url,
        apiKey: 'fake-key',
        models: [{ id: 'fake-model', contextWindow: 128_000, supportsTools: true }],
      }],
    }));
    setEnv('PABOOT_LLM_PROVIDERS_FILE', path.join(tempDir('paboot-builtin-empty-'), 'missing.json'));

    const h = harness();
    const frames: SseFrame[] = [];
    const handle = await start(h, { prompt: 'pick one', frames });
    const answering = (async () => {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const question = frames.find((frame) => frame.event.type === 'question')?.event;
        if (question && question.type === 'question' && question.permissionId) {
          h.ctx.permissions.decide(question.permissionId, 'allow', undefined, {
            answers: { q0: { answers: ['SQLite'] } },
          });
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('question event never arrived');
    })();

    expect((await handle.done).status).toBe('succeeded');
    await answering;
    expect(frames.map((frame) => frame.event)).toContainEqual(
      expect.objectContaining({ type: 'question', toolUseId: 'call_question' }),
    );
    expect(JSON.stringify(provider.requests[1])).toContain('用户回答');
    expect(JSON.stringify(provider.requests[1])).toContain('SQLite');
  });

  it('fetches WebFetch pages through the provider web API and feeds the text back', async () => {
    let chatCalls = 0;
    const provider = await fakeProvider((body, _index, res) => {
      if (!Array.isArray(body['messages'])) {
        // WebFetch backend call: POST <webApiBase>/fetch { url }.
        res.end(JSON.stringify({ content: 'PAGE_BODY_MARKER' }));
        return;
      }
      chatCalls += 1;
      if (chatCalls === 1) {
        fakeToolCalls(res, [{
          id: 'call_web',
          name: 'WebFetch',
          arguments: JSON.stringify({ url: 'https://example.com/page' }),
        }]);
      } else {
        finishText(res, 'done');
      }
    });
    setEnv('PABOOT_LLM_PROVIDERS', JSON.stringify({
      providers: [{
        id: 'fake',
        kind: 'openai',
        baseUrl: provider.url,
        apiKey: 'fake-key',
        models: [{ id: 'fake-model', contextWindow: 128_000, supportsTools: true }],
      }],
    }));
    setEnv('PABOOT_LLM_PROVIDERS_FILE', path.join(tempDir('paboot-builtin-empty-'), 'missing.json'));

    const h = harness({
      ...DEFAULT_BUILTIN_CONFIG,
      web: {
        fetch: {
          ...DEFAULT_BUILTIN_CONFIG.web.fetch,
          provider: 'provider',
          baseUrl: `${provider.url}/v1/tools`,
        },
        search: { ...DEFAULT_BUILTIN_CONFIG.web.search },
      },
    });
    const handle = await start(h, {
      prompt: 'fetch the page',
      permissionMode: 'bypass',
      frames: [],
    });
    expect((await handle.done).status).toBe('succeeded');

    expect(provider.paths).toContain('/v1/tools/fetch');
    expect(provider.requests.some((request) => Array.isArray(request['messages'])
      ? JSON.stringify(request).includes('PAGE_BODY_MARKER')
      : false)).toBe(true);
  });

  it('silently downgrades bypass under server-strict and blocks outside reads', async () => {
    const outside = tempDir('paboot-outside-');
    const outsideFile = path.join(outside, 'secret.txt');
    fs.writeFileSync(outsideFile, 'OUTSIDE_MARKER');
    const provider = await fakeProvider((_body, index, res) => {
      if (index === 1) {
        fakeToolCalls(res, [{
          id: 'call_outside',
          name: 'Read',
          arguments: JSON.stringify({ file_path: outsideFile }),
        }]);
      } else {
        finishText(res, 'done');
      }
    });
    setEnv('PABOOT_LLM_PROVIDERS', JSON.stringify({
      providers: [{
        id: 'fake',
        kind: 'openai',
        baseUrl: provider.url,
        apiKey: 'fake-key',
        models: [{ id: 'fake-model', contextWindow: 128_000, supportsTools: true }],
      }],
    }));
    setEnv('PABOOT_LLM_PROVIDERS_FILE', path.join(tempDir('paboot-builtin-empty-'), 'missing.json'));

    const h = harness({
      ...DEFAULT_BUILTIN_CONFIG,
      securityProfile: 'server-strict',
      allowServerBypass: false,
    });
    const frames: SseFrame[] = [];
    const handle = await start(h, {
      prompt: 'read the secret',
      permissionMode: 'bypass',
      frames,
    });
    expect((await handle.done).status).toBe('succeeded');

    expect(h.db.runs.getRun(handle.runId)?.permission_mode).toBe('acceptEdits');
    const toolResult = frames.find((frame) => frame.event.type === 'tool_result')?.event;
    expect(toolResult).toMatchObject({ isError: true });
    expect(JSON.stringify(toolResult)).toContain('outside allowed roots');
    expect(JSON.stringify(frames)).not.toContain('OUTSIDE_MARKER');
  });

  it('honours bypass on server-strict when allowServerBypass is explicitly enabled', async () => {
    const outside = tempDir('paboot-outside-');
    const outsideFile = path.join(outside, 'secret.txt');
    fs.writeFileSync(outsideFile, 'OUTSIDE_MARKER');
    const provider = await fakeProvider((_body, index, res) => {
      if (index === 1) {
        fakeToolCalls(res, [{
          id: 'call_outside',
          name: 'Read',
          arguments: JSON.stringify({ file_path: outsideFile }),
        }]);
      } else {
        finishText(res, 'done');
      }
    });
    setEnv('PABOOT_LLM_PROVIDERS', JSON.stringify({
      providers: [{
        id: 'fake',
        kind: 'openai',
        baseUrl: provider.url,
        apiKey: 'fake-key',
        models: [{ id: 'fake-model', contextWindow: 128_000, supportsTools: true }],
      }],
    }));
    setEnv('PABOOT_LLM_PROVIDERS_FILE', path.join(tempDir('paboot-builtin-empty-'), 'missing.json'));

    const h = harness({
      ...DEFAULT_BUILTIN_CONFIG,
      securityProfile: 'server-strict',
      allowServerBypass: true,
    });
    const frames: SseFrame[] = [];
    const handle = await start(h, {
      prompt: 'read the secret',
      permissionMode: 'bypass',
      frames,
    });
    expect((await handle.done).status).toBe('succeeded');

    expect(h.db.runs.getRun(handle.runId)?.permission_mode).toBe('bypass');
    const toolResult = frames.find((frame) => frame.event.type === 'tool_result')?.event;
    expect(toolResult).toMatchObject({ isError: false });
    expect(JSON.stringify(toolResult)).toContain('OUTSIDE_MARKER');
  });

  it('injects the agent persona into the system prompt on every turn', async () => {
    const provider = await fakeProvider((_body, _index, res) => finishText(res, 'ok'));
    setEnv('PABOOT_LLM_PROVIDERS', JSON.stringify({
      providers: [{
        id: 'fake',
        kind: 'openai',
        baseUrl: provider.url,
        apiKey: 'fake-key',
        models: [{ id: 'fake-model', contextWindow: 32_000, supportsTools: true }],
      }],
    }));
    setEnv('PABOOT_LLM_PROVIDERS_FILE', path.join(tempDir('paboot-builtin-empty-'), 'missing.json'));

    const h = harness();
    const workspace = h.db.workspaces.getWorkspace(h.workspaceId)!;
    const agent = createAgent(h.db, workspace, {
      workspaceId: workspace.id,
      name: 'Advisor',
      summary: 'reviewer',
      kind: 'builtin',
      instructions: 'You are the reviewer. PERSONA_MARKER',
      readOnly: true,
      enabled: true,
    });

    const frames: SseFrame[] = [];
    await (await start(h, { prompt: 'first turn', frames, agent })).done;
    await (await start(h, { prompt: 'second turn', frames, agent })).done;

    const messagesOf = (index: number) =>
      (provider.requests[index] as { messages: Array<{ role: string; content: string }> }).messages;
    for (const index of [0, 1]) {
      const system = messagesOf(index)[0]?.content ?? '';
      expect(system).toContain("You are paboot's builtin agent");
      expect(system).toContain('PERSONA_MARKER');
    }
    const firstUser = messagesOf(0).find((message) => message.role === 'user');
    expect(firstUser?.content ?? '').not.toContain('PERSONA_MARKER');
  });

  it('injects the room roster and room instructions into the system prompt', async () => {
    const provider = await fakeProvider((_body, _index, res) => finishText(res, 'ok'));
    setEnv('PABOOT_LLM_PROVIDERS', JSON.stringify({
      providers: [{
        id: 'fake',
        kind: 'openai',
        baseUrl: provider.url,
        apiKey: 'fake-key',
        models: [{ id: 'fake-model', contextWindow: 32_000, supportsTools: true }],
      }],
    }));
    setEnv('PABOOT_LLM_PROVIDERS_FILE', path.join(tempDir('paboot-builtin-empty-'), 'missing.json'));

    const h = harness();
    const roomSystem = [
      '<room-agents you="审阅">',
      '本房间的其他助手（你可以建议用户找他们，但你的 @ 不会召唤任何人 —— 需要补充时请让用户自己 @）：',
      '- 默认 (claude)：主答',
      '- 远端联调助手（远端）：读写 paboot 工作区',
      '</room-agents>',
    ].join('\n');
    const frames: SseFrame[] = [];
    await (await start(h, { prompt: 'hi', frames, roomSystem })).done;

    const messages = (provider.requests[0] as {
      messages: Array<{ role: string; content: string }>;
    }).messages;
    const system = messages[0]?.content ?? '';
    expect(system).toContain('<room-agents you="审阅">');
    expect(system).toContain('远端联调助手（远端）');
    // Room instructions are system context, never folded into the user message.
    const user = messages.find((message) => message.role === 'user');
    expect(user?.content ?? '').not.toContain('<room-agents');
  });
});
