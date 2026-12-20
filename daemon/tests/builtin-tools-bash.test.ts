import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import type { ProductPermissionMode } from '../src/types/api';
import {
  createBashTool,
  defaultToolApprovalPolicy,
  SpillStore,
  type AgentRunContext,
  type ToolCallContext,
} from '../src/runtimes/builtin/index';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix = 'paboot-bash-'): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

function makeAgent(options: {
  root: string;
  permissionMode?: ProductPermissionMode;
  denyRoots?: string[];
  signal?: AbortSignal;
}): AgentRunContext {
  return {
    runId: 'run-1',
    sessionId: 'session-1',
    actor: { id: 'builtin', name: 'Builtin', role: 'coder' },
    workspace: { id: 'ws-1', name: 'Acme', family: 'dev', root: options.root },
    cwd: options.root,
    extraDirs: [],
    pathPolicy: {
      mode: 'server-strict',
      grants: [{ root: options.root, capabilities: ['read', 'write', 'list'] }],
      denyRoots: options.denyRoots ?? [],
    },
    permissionMode: options.permissionMode ?? 'auto',
    signal: options.signal ?? new AbortController().signal,
    budget: { maxSteps: 10, maxToolCalls: 20 },
    eventSink: { emit: () => undefined },
    permissionBroker: { request: async () => ({ status: 'denied' }) },
  } as AgentRunContext;
}

function callContext(agent: AgentRunContext): ToolCallContext {
  return { agent, signal: agent.signal, callId: 'call-1' };
}

describe('Bash tool', () => {
  it('returns stdout and the exit code', async () => {
    const root = tempDir();
    const agent = makeAgent({ root });
    const result = await createBashTool().call(
      { command: 'node -e "console.log(\'hello\')"' },
      callContext(agent),
    );

    expect(result.isError).toBe(false);
    expect(result.content).toContain('hello');
    expect(result.content).toContain('exit code: 0');
    expect(result.meta).toMatchObject({ exitCode: 0 });
  });

  it('rejects mutating commands for a read-only agent', async () => {
    const root = tempDir();
    const agent = makeAgent({ root });
    const tool = createBashTool({ readOnly: true });

    await expect(tool.call({ command: 'rm -rf build' }, callContext(agent))).rejects.toThrow(
      /read-only/,
    );
    const ok = await tool.call({ command: 'ls' }, callContext(agent));
    expect(ok.isError).toBe(false);
  });

  it('marks a non-zero exit as an error but keeps the output', async () => {
    const root = tempDir();
    const agent = makeAgent({ root });
    const result = await createBashTool().call(
      { command: 'node -e "process.stderr.write(\'boom\'); process.exit(3)"' },
      callContext(agent),
    );

    expect(result.isError).toBe(true);
    expect(result.content).toContain('boom');
    expect(result.content).toContain('exit code: 3');
  });

  it('strips provider keys and passes only explicitly allowed env vars', async () => {
    const root = tempDir();
    const previousSecret = process.env['PABOOT_SECRET'];
    const previousAllowed = process.env['MY_ALLOWED'];
    process.env['PABOOT_SECRET'] = 'sk-leak';
    process.env['MY_ALLOWED'] = 'ok';
    try {
      const agent = makeAgent({ root });
      const result = await createBashTool({ envAllow: ['MY_ALLOWED'] }).call(
        {
          command:
            'node -e "console.log(process.env.PABOOT_SECRET ?? \'missing\'); console.log(process.env.MY_ALLOWED ?? \'missing\')"',
        },
        callContext(agent),
      );

      expect(result.content).toContain('missing');
      expect(result.content).toContain('ok');
      expect(result.content).not.toContain('sk-leak');
    } finally {
      if (previousSecret === undefined) delete process.env['PABOOT_SECRET'];
      else process.env['PABOOT_SECRET'] = previousSecret;
      if (previousAllowed === undefined) delete process.env['MY_ALLOWED'];
      else process.env['MY_ALLOWED'] = previousAllowed;
    }
  });

  it('times out and kills the process tree', async () => {
    const root = tempDir();
    const agent = makeAgent({ root });
    const started = Date.now();
    const result = await createBashTool({ defaultTimeoutMs: 100, maxTimeoutMs: 200 }).call(
      { command: 'node -e "setTimeout(() => {}, 10000)"' },
      callContext(agent),
    );

    expect(result.isError).toBe(true);
    expect(result.content).toContain('timed out');
    expect(Date.now() - started).toBeLessThan(4_000);
  });

  it('cancels an in-flight command when the run aborts', async () => {
    const root = tempDir();
    const controller = new AbortController();
    const agent = makeAgent({ root, signal: controller.signal });
    setTimeout(() => controller.abort(), 100);

    const started = Date.now();
    const result = await createBashTool().call(
      { command: 'node -e "setTimeout(() => {}, 10000)"' },
      callContext(agent),
    );

    expect(result).toMatchObject({ isError: true, interrupted: true });
    expect(result.content).toContain('cancelled');
    expect(Date.now() - started).toBeLessThan(4_000);
  });

  it('spills oversized output and returns the path', async () => {
    const root = tempDir();
    const dataDir = tempDir('paboot-bash-data-');
    const spill = new SpillStore(dataDir);
    const agent = makeAgent({ root });
    const result = await createBashTool({ maxOutputBytes: 100, spill }).call(
      { command: 'node -e "process.stdout.write(\'x\'.repeat(100000))"' },
      callContext(agent),
    );

    expect(result.isError).toBe(false);
    const spilled = (result.meta as { spilled?: { stdout?: string } }).spilled?.stdout;
    expect(spilled).toBeTruthy();
    expect(result.content).toContain('full output');
    expect(fs.readFileSync(spilled!, 'utf8').length).toBe(100000);
  });
});

describe('Bash approval policy', () => {
  it('auto-allows everyday commands and asks for dangerous ones under auto', () => {
    const root = tempDir();
    const agent = makeAgent({ root, permissionMode: 'auto' });
    const descriptor = createBashTool().descriptor;

    expect(defaultToolApprovalPolicy.decide({ descriptor, input: { command: 'ls' }, agent })).toBe(
      'allow',
    );
    expect(
      defaultToolApprovalPolicy.decide({ descriptor, input: { command: 'pnpm test' }, agent }),
    ).toBe('allow');
    expect(
      defaultToolApprovalPolicy.decide({ descriptor, input: { command: 'rm -rf build' }, agent }),
    ).toBe('ask');
    expect(
      defaultToolApprovalPolicy.decide({ descriptor, input: { command: 'git push origin main' }, agent }),
    ).toBe('ask');

    const readOnly = makeAgent({ root, permissionMode: 'readOnly' });
    expect(
      defaultToolApprovalPolicy.decide({ descriptor, input: { command: 'ls' }, agent: readOnly }),
    ).toBe('allow');
    expect(
      defaultToolApprovalPolicy.decide({
        descriptor,
        input: { command: 'rm -rf build' },
        agent: readOnly,
      }),
    ).toBe('deny');
  });

  it('gives a read-only agent inspection only', () => {
    const root = tempDir();
    const agent = { ...makeAgent({ root }), readOnly: true } as AgentRunContext;
    const descriptor = createBashTool({ readOnly: true }).descriptor;

    expect(
      defaultToolApprovalPolicy.decide({ descriptor, input: { command: 'git status' }, agent }),
    ).toBe('allow');
    expect(
      defaultToolApprovalPolicy.decide({ descriptor, input: { command: 'rm -rf build' }, agent }),
    ).toBe('deny');
    expect(
      defaultToolApprovalPolicy.decide({ descriptor, input: { command: 'ls | xargs rm' }, agent }),
    ).toBe('deny');
  });
});

describe('SpillStore', () => {
  it('writes owner-only files and removes a session directory', async () => {
    const dataDir = tempDir('paboot-spill-');
    const store = new SpillStore(dataDir);
    const file = store.writeSync('session-1', 'call-1-stdout', 'hello');

    expect(fs.readFileSync(file, 'utf8')).toBe('hello');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    store.removeSession('session-1');
    expect(fs.existsSync(file)).toBe(false);
  });

  it('prunes only files older than the retention window', () => {
    const dataDir = tempDir('paboot-spill-');
    const store = new SpillStore(dataDir, 7);
    const oldFile = store.writeSync('session-1', 'old', 'x');
    const newFile = store.writeSync('session-1', 'new', 'y');
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    fs.utimesSync(oldFile, eightDaysAgo, eightDaysAgo);

    expect(store.prune()).toBe(1);
    expect(fs.existsSync(oldFile)).toBe(false);
    expect(fs.existsSync(newFile)).toBe(true);
  });
});

describe('Bash deny roots', () => {
  it('refuses a command that names a denied path', async () => {
    const root = tempDir();
    const dataDir = tempDir('paboot-data-');
    const agent = makeAgent({ root, denyRoots: [dataDir] });
    await expect(
      createBashTool().call({ command: `cat ${dataDir}/token` }, callContext(agent)),
    ).rejects.toThrow(/denied by policy/);
  });

  it('supports optional cwd inside workspace and rejects cwd outside workspace', async () => {
    const root = tempDir();
    const sub = path.join(root, 'sub');
    fs.mkdirSync(sub);
    const outside = tempDir('paboot-outside-');
    const agent = makeAgent({ root });

    const ok = await createBashTool().call(
      { command: 'pwd', cwd: 'sub', description: 'print subdir' },
      callContext(agent),
    );
    expect(ok.isError).toBe(false);
    expect(ok.content).toContain(fs.realpathSync(sub));

    await expect(
      createBashTool().call({ command: 'pwd', cwd: outside }, callContext(agent)),
    ).rejects.toThrow();
  });

  it('passes safe proxy/toolchain env vars while still blocking secrets', async () => {
    const root = tempDir();
    const agent = makeAgent({ root });
    const tool = createBashTool({
      env: {
        ...process.env,
        HTTP_PROXY: 'http://127.0.0.1:7890',
        ANTHROPIC_API_KEY: 'sk-ant-secret',
      },
    });
    const res = await tool.call(
      { command: 'printf "%s|%s" "$HTTP_PROXY" "$ANTHROPIC_API_KEY"' },
      callContext(agent),
    );
    expect(res.isError).toBe(false);
    expect(res.content).toContain('http://127.0.0.1:7890|');
    expect(res.content).not.toContain('sk-ant-secret');
  });
});
