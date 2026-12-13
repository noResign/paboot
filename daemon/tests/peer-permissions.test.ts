import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../src/app/context';
import { Db } from '../src/db/db';
import { buildContract, evaluatePeerTool, resolveCapabilities } from '../src/peer';
import { PermissionManager } from '../src/permissions/permissions';
import { registerPermissionRoutes } from '../src/routes/permissions';
import { RunNotifier } from '../src/runs/run-notifier';
import { SessionNotifier } from '../src/runs/session-notifier';
import { blocksAfterUntrustedInput } from '../src/permissions/taint';
import { ToolExecutor } from '../src/runtimes/builtin/tools/executor';
import { createGlobTool } from '../src/runtimes/builtin/tools/glob';
import { createGrepTool } from '../src/runtimes/builtin/tools/grep';
import { NativeToolProvider } from '../src/runtimes/builtin/tools/native';
import { createReadTool } from '../src/runtimes/builtin/tools/read';
import { ToolRegistry } from '../src/runtimes/builtin/tools/registry';
import type { AgentRunContext } from '../src/runtimes/builtin/types';

const servers: Server[] = [];
const dbs: Db[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const db of dbs.splice(0)) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function harness(patch: Record<string, unknown> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'paboot-peer-perm-'));
  const dataDir = mkdtempSync(join(tmpdir(), 'paboot-peer-data-'));
  dirs.push(root, dataDir);
  writeFileSync(join(dataDir, 'token'), 'secret');
  writeFileSync(join(root, 'readme.txt'), 'hello');

  const db = new Db(':memory:');
  dbs.push(db);
  const workspace = db.workspaces.seedDefaultWorkspace(root, 'ask')!;
  const session = db.sessions.createSession({
    id: 'peer-session',
    runtime: 'builtin',
    workspaceId: workspace.id,
    permissionMode: 'ask',
    cwd: root,
    purpose: 'peer',
  });
  const contract = buildContract({
    agent: { id: 'exposed-1', name: '审阅', summary: '', kind: 'builtin' },
    workspacePath: root,
    patch,
  });
  db.peers.upsertExposedAgent({
    agent_id: 'exposed-1',
    contract_json: JSON.stringify(contract),
    enabled: 1,
    created_at: 1,
    updated_at: 1,
  });
  db.runs.createRun({
    id: 'peer-run',
    sessionId: session.id,
    runtime: 'builtin',
    model: null,
    prompt: 'hi',
    status: 'running',
    trigger: 'peer',
    agentId: 'exposed-1',
    peerId: 'peer-a',
  });

  const permissions = new PermissionManager(60_000);
  const notifier = new RunNotifier();
  const events: string[] = [];
  notifier.register('peer-run', (event) => events.push(event.type));
  const ctx = {
    db,
    permissions,
    notifier,
    sessionNotifier: new SessionNotifier(),
    config: { dataDir },
  } as unknown as AppContext;
  const app = express();
  app.use(express.json());
  registerPermissionRoutes(app, ctx);
  const server = app.listen(0);
  servers.push(server);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    db,
    permissions,
    events,
    root,
    dataDir,
    create: (toolName: string, toolInput: unknown) =>
      fetch(`${base}/api/internal/permissions/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ runId: 'peer-run', toolName, toolInput }),
      }),
  };
}

describe('peer run permissions', () => {
  it('auto-allows ordinary reads without a relay round-trip', async () => {
    const h = await harness();
    const res = await h.create('Read', { file_path: join(h.root, 'readme.txt') });
    const body = (await res.json()) as { id: string; status: string };
    expect(body.status).toBe('allowed');
    expect(h.permissions.get(body.id)?.decisionReason).toBe('peer read access');
    expect(h.events).toEqual([]);
  });

  it('denies the daemon data dir, including through a symlink', async () => {
    const h = await harness();
    const direct = await h.create('Read', { file_path: join(h.dataDir, 'token') });
    expect(((await direct.json()) as { status: string }).status).toBe('denied');

    const link = join(h.root, 'sneaky');
    symlinkSync(join(h.dataDir, 'token'), link);
    const viaLink = await h.create('Read', { file_path: link });
    expect(((await viaLink.json()) as { status: string }).status).toBe('denied');
  });

  it('denies sensitive files inside the shared workspace', async () => {
    const h = await harness();
    writeFileSync(join(h.root, '.env'), 'SECRET=1');
    const res = await h.create('Read', { file_path: join(h.root, '.env') });
    expect(((await res.json()) as { status: string }).status).toBe('denied');
  });

  it('does not mistake a ..foo directory for a parent traversal', async () => {
    const h = await harness();
    const directory = join(h.root, '..foo');
    mkdirSync(directory);
    writeFileSync(join(directory, 'inside.txt'), 'safe');
    const res = await h.create('Read', { file_path: join(directory, 'inside.txt') });
    expect(((await res.json()) as { status: string }).status).toBe('allowed');
  });

  it('denies after sharing is paused', async () => {
    const h = await harness();
    h.db.peers.setExposedAgentEnabled('exposed-1', false, Date.now());
    const res = await h.create('Read', { file_path: join(h.root, 'readme.txt') });
    const body = (await res.json()) as { id: string; status: string };
    expect(body.status).toBe('denied');
    expect(h.permissions.get(body.id)?.decisionReason).toContain('paused');
  });

  it('taints the local run after remote content is consumed', async () => {
    const h = await harness();
    h.db.runs.markRunUntrusted('peer-run');
    const res = await h.create('Write', { file_path: join(h.root, 'a.ts'), content: 'x' });
    const body = (await res.json()) as { id: string; status: string };
    expect(body.status).toBe('denied');
    expect(h.permissions.get(body.id)?.decisionReason).toContain('explicit turn');
  });
});

describe('peer capabilities', () => {
  it('taint blocks writes and shell while allowing reads and controls', () => {
    for (const name of ['Read', 'Grep', 'Glob']) {
      expect(blocksAfterUntrustedInput(name)).toBe(false);
    }
    for (const name of ['Write', 'Edit', 'Bash', 'WebFetch', 'mcp__github__create_issue']) {
      expect(blocksAfterUntrustedInput(name)).toBe(true);
    }
  });

  it('read access is read-only and currently mounts no shell', () => {
    expect(resolveCapabilities({ access: 'read' }, false)).toMatchObject({
      readOnly: true,
      tools: 'read-set',
      shell: 'none',
      pathScope: 'workspace',
    });
  });

  it('write access is explicit local execution', () => {
    expect(resolveCapabilities({ access: 'write' }, false)).toMatchObject({
      readOnly: false,
      tools: 'all',
      shell: 'full',
      pathScope: 'local',
    });
  });

  it('the local agent read-only flag cannot be upgraded by a write contract', () => {
    expect(resolveCapabilities({ access: 'write' }, true)).toMatchObject({
      access: 'read',
      readOnly: true,
      shell: 'none',
    });
  });

  it('denies writes, shell and MCP in read access', () => {
    const contract = buildContract({
      agent: { id: 'a', name: '审阅', summary: '', kind: 'builtin' },
      workspacePath: '/tmp',
    });
    const evaluate = (toolName: string) =>
      evaluatePeerTool({
        enabled: true,
        contract,
        agentReadOnly: false,
        cwd: '/tmp',
        roots: ['/tmp'],
        dataDir: '/home/u/.paboot',
        toolName,
        toolInput: { path: '/tmp/a.ts', file_path: '/tmp/a.ts' },
      }).decision;
    expect(evaluate('Read')).toBe('allow');
    expect(evaluate('Write')).toBe('deny');
    expect(evaluate('Bash')).toBe('deny');
    expect(evaluate('mcp__server__write')).toBe('deny');
  });

  it('a write contract allows the local execution surface', () => {
    const contract = buildContract({
      agent: { id: 'a', name: '审阅', summary: '', kind: 'builtin' },
      workspacePath: '/tmp',
      patch: { access: 'write' },
    });
    for (const toolName of ['Read', 'Write', 'Bash', 'mcp__server__write']) {
      expect(
        evaluatePeerTool({
          enabled: true,
          contract,
          agentReadOnly: false,
          cwd: '/tmp',
          roots: ['/tmp'],
          dataDir: '/home/u/.paboot',
          toolName,
          toolInput: { path: '/tmp/a.ts', file_path: '/tmp/a.ts' },
        }).decision,
      ).toBe('allow');
    }
  });

  it('peer denial runs before the generic read auto-allow policy', async () => {
    const root = mkdtempSync(join(tmpdir(), 'paboot-peer-boundary-'));
    dirs.push(root);
    writeFileSync(join(root, 'readme.txt'), 'hello');
    let executed = false;
    const read = createReadTool();
    const registry = new ToolRegistry([
      new NativeToolProvider([
        {
          descriptor: read.descriptor,
          call(input, context) {
            executed = true;
            return read.call(input, context);
          },
        },
      ]),
    ]);
    const events: string[] = [];
    const agent: AgentRunContext = {
      runId: 'r',
      sessionId: 's',
      actor: { id: 'a', name: 'a' },
      workspace: { id: 'w', name: 'w', family: 'dev', root },
      cwd: root,
      extraDirs: [],
      pathPolicy: {
        mode: 'local',
        readRootsOnly: true,
        protectSensitiveFiles: true,
        grants: [{ root, capabilities: ['read', 'list'] }],
        denyRoots: [],
        allowRoots: [],
        unrestrictedRoots: [],
      },
      permissionMode: 'ask',
      readOnly: true,
      signal: new AbortController().signal,
      budget: { maxSteps: 1, maxToolCalls: 1 },
      eventSink: { emit: (event) => events.push(event.type) },
      permissionBroker: {
        async request() {
          return { status: 'denied' };
        },
      },
    };
    const executor = new ToolExecutor({
      registry,
      boundaryPolicy: () => 'deny',
    });
    const result = await executor.execute(
      { id: 't1', name: 'Read', input: { file_path: join(root, 'readme.txt') } },
      agent,
    );
    expect(result.isError).toBe(true);
    expect(result.content).toContain('peer access policy');
    expect(executed).toBe(false);
    expect(events).toEqual(['tool_use', 'tool_result']);
  });

  it('Grep and Glob omit protected files from restricted peer reads', async () => {
    const root = mkdtempSync(join(tmpdir(), 'paboot-peer-sensitive-'));
    dirs.push(root);
    writeFileSync(join(root, 'visible.txt'), 'SECRET is visible');
    writeFileSync(join(root, '.env'), 'SECRET=hidden');
    mkdirSync(join(root, '.ssh'));
    writeFileSync(join(root, '.ssh', 'config'), 'SECRET ssh');
    const agent: AgentRunContext = {
      runId: 'r',
      sessionId: 's',
      actor: { id: 'a', name: 'a' },
      workspace: { id: 'w', name: 'w', family: 'dev', root },
      cwd: root,
      extraDirs: [],
      pathPolicy: {
        mode: 'local',
        readRootsOnly: true,
        protectSensitiveFiles: true,
        grants: [{ root, capabilities: ['read', 'list'] }],
        denyRoots: [],
        allowRoots: [],
        unrestrictedRoots: [],
      },
      permissionMode: 'ask',
      readOnly: true,
      signal: new AbortController().signal,
      budget: { maxSteps: 1, maxToolCalls: 1 },
      eventSink: { emit: () => undefined },
      permissionBroker: {
        async request() {
          return { status: 'denied' };
        },
      },
    };
    const context = { agent, signal: agent.signal, callId: 't1' };
    const grep = await createGrepTool({ preferRg: false }).call(
      { pattern: 'SECRET', path: root, output_mode: 'content' },
      context,
    );
    expect(grep.content).toContain('visible.txt');
    expect(grep.content).not.toContain('.env');
    expect(grep.content).not.toContain('.ssh');

    const glob = await createGlobTool().call({ pattern: '**/*', path: root }, context);
    expect(glob.content).toContain('visible.txt');
    expect(glob.content).not.toContain('.env');
    expect(glob.content).not.toContain('.ssh');
  });
});
