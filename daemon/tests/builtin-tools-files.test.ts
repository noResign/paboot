import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ProductPermissionMode } from '../src/types/api';
import {
  createEditTool,
  createReadTool,
  createWriteTool,
  NativeToolProvider,
  ReadFilesTracker,
  ToolExecutor,
  ToolRegistry,
  type AgentEvent,
  type AgentRunContext,
  type NativeMessage,
  type ToolCallContext,
  type ToolPermissionDecision,
  type TranscriptContentBlock,
} from '../src/runtimes/builtin/index';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix = 'paboot-files-'): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

function makeAgent(options: {
  root: string;
  permissionMode?: ProductPermissionMode;
  policyMode?: 'local' | 'server-strict' | 'bypass';
  denyRoots?: string[];
  broker?: (name: string) => Promise<ToolPermissionDecision>;
  events?: AgentEvent[];
}): AgentRunContext {
  return {
    runId: 'run-1',
    sessionId: 'session-1',
    actor: { id: 'builtin', name: 'Builtin', role: 'coder' },
    workspace: { id: 'ws-1', name: 'Acme', family: 'dev', root: options.root },
    cwd: options.root,
    extraDirs: [],
    pathPolicy: {
      mode: options.policyMode ?? 'server-strict',
      grants: [{ root: options.root, capabilities: ['read', 'write', 'list'] }],
      denyRoots: options.denyRoots ?? [],
    },
    permissionMode: options.permissionMode ?? 'auto',
    signal: new AbortController().signal,
    budget: { maxSteps: 10, maxToolCalls: 20 },
    eventSink: { emit: (event) => options.events?.push(event) },
    permissionBroker: {
      request: async ({ toolName }) =>
        options.broker ? options.broker(toolName) : { status: 'denied' },
    },
  } as AgentRunContext;
}

function callContext(agent: AgentRunContext): ToolCallContext {
  return { agent, signal: agent.signal, callId: 'call-1' };
}

function nativeMessage(
  id: number,
  role: 'assistant' | 'tool',
  blocks: TranscriptContentBlock[],
): NativeMessage {
  return {
    id,
    threadId: 'thread-1',
    seq: id,
    role,
    blocks,
    source: { kind: 'model', provider: 'fake', model: 'fake-1' },
    runId: 'run-1',
    step: 1,
    provider: 'fake',
    model: 'fake-1',
    usage: null,
    formatVersion: 1,
    createdAt: 0,
  };
}

const ONE_BY_ONE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

describe('Read tool local images', () => {
  it('reads PNG/JPEG/WebP/GIF images as multimodal tool results when model supports images', async () => {
    const root = tempDir();
    const imgPath = path.join(root, 'assets', 'mockup.png');
    fs.mkdirSync(path.dirname(imgPath), { recursive: true });
    fs.writeFileSync(imgPath, ONE_BY_ONE_PNG);
    const agent = makeAgent({ root });
    const tracker = new ReadFilesTracker();

    const tool = createReadTool({
      supportsImages: true,
      recordRead: (p) => tracker.add(p),
    });
    const result = await tool.call({ file_path: imgPath }, callContext(agent));

    expect(result.isError).toBe(false);
    expect(result.content).toContain('image/png');
    expect(result.content).toContain('1x1');
    expect(result.images).toEqual([
      {
        filePath: fs.realpathSync.native(imgPath),
        mediaType: 'image/png',
        bytes: ONE_BY_ONE_PNG.length,
        width: 1,
        height: 1,
      },
    ]);
    expect(result.meta).toMatchObject({ kind: 'image', mediaType: 'image/png', width: 1, height: 1 });
    expect(tracker.has(fs.realpathSync.native(imgPath))).toBe(true);
  });

  it('rejects reading images when model does not support images, while still rejecting non-image binaries', async () => {
    const root = tempDir();
    const imgPath = path.join(root, 'shot.png');
    const binPath = path.join(root, 'blob.bin');
    fs.writeFileSync(imgPath, ONE_BY_ONE_PNG);
    fs.writeFileSync(binPath, Buffer.from([0x00, 0x01, 0x02, 0x03]));
    const agent = makeAgent({ root });

    await expect(
      createReadTool({ supportsImages: false }).call({ file_path: imgPath }, callContext(agent)),
    ).rejects.toMatchObject({ code: 'read_images_unsupported' });

    await expect(
      createReadTool({ supportsImages: true }).call({ file_path: binPath }, callContext(agent)),
    ).rejects.toMatchObject({ code: 'read_binary' });
  });

  it('enforces PathPolicy boundaries when reading image files', async () => {
    const root = tempDir();
    const deniedDir = path.join(root, 'secret');
    fs.mkdirSync(deniedDir, { recursive: true });
    const deniedImg = path.join(deniedDir, 'private.png');
    fs.writeFileSync(deniedImg, ONE_BY_ONE_PNG);
    const agent = makeAgent({ root, denyRoots: [deniedDir] });

    await expect(
      createReadTool({ supportsImages: true }).call({ file_path: deniedImg }, callContext(agent)),
    ).rejects.toThrow(/denied/);
  });
});

describe('Write tool', () => {
  it('creates parent directories and writes content', async () => {
    const root = tempDir();
    const agent = makeAgent({ root });
    const tool = createWriteTool();
    const target = path.join(root, 'nested', 'dir', 'file.txt');

    const result = await tool.call({ file_path: target, content: 'hello\n' }, callContext(agent));

    expect(result.isError).toBe(false);
    expect(fs.readFileSync(target, 'utf8')).toBe('hello\n');
    expect(result.meta).toMatchObject({ created: true });
  });

  it('refuses to overwrite an existing file that was not read', async () => {
    const root = tempDir();
    const file = path.join(root, 'a.txt');
    fs.writeFileSync(file, 'old');
    const agent = makeAgent({ root });
    const tool = createWriteTool({ wasRead: () => false });

    await expect(
      tool.call({ file_path: file, content: 'new' }, callContext(agent)),
    ).rejects.toThrow(/read the file before overwriting/);
    expect(fs.readFileSync(file, 'utf8')).toBe('old');
  });

  it('allows overwriting after Read recorded the path', async () => {
    const root = tempDir();
    const file = path.join(root, 'a.txt');
    fs.writeFileSync(file, 'old');
    const agent = makeAgent({ root });
    const tracker = new ReadFilesTracker();

    await createReadTool({ recordRead: (p) => tracker.add(p) }).call(
      { file_path: file },
      callContext(agent),
    );
    const result = await createWriteTool({
      wasRead: (p) => tracker.has(p),
      recordWrite: (p) => tracker.add(p),
    }).call({ file_path: file, content: 'new' }, callContext(agent));

    expect(result.isError).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe('new');
  });

  it('rejects paths outside the granted roots', async () => {
    const root = tempDir();
    const outside = path.join(tempDir(), 'outside.txt');
    const agent = makeAgent({ root });

    await expect(
      createWriteTool().call({ file_path: outside, content: 'x' }, callContext(agent)),
    ).rejects.toThrow(/outside allowed roots/);
  });

  it('enforces the file-size limit and rejects directories', async () => {
    const root = tempDir();
    const agent = makeAgent({ root });
    const limited = createWriteTool({ maxFileBytes: 8 });

    await expect(
      limited.call({ file_path: path.join(root, 'big.txt'), content: 'x'.repeat(9) }, callContext(agent)),
    ).rejects.toThrow(/exceeds the 8-byte limit/);

    await expect(
      createWriteTool().call({ file_path: root, content: 'x' }, callContext(agent)),
    ).rejects.toThrow(/not a file/);
  });
});

describe('Edit tool', () => {
  function seedRead(root: string, content: string): { file: string; agent: AgentRunContext; tracker: ReadFilesTracker } {
    const file = path.join(root, 'a.txt');
    fs.writeFileSync(file, content);
    const agent = makeAgent({ root });
    const tracker = new ReadFilesTracker([fs.realpathSync.native(file)]);
    return { file, agent, tracker };
  }

  it('edits a unique match', async () => {
    const root = tempDir();
    const { file, agent, tracker } = seedRead(root, 'alpha beta gamma\n');
    const result = await createEditTool({
      wasRead: (p) => tracker.has(p),
      recordWrite: (p) => tracker.add(p),
    }).call(
      { file_path: file, old_string: 'beta', new_string: 'BETA' },
      callContext(agent),
    );

    expect(result.isError).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe('alpha BETA gamma\n');
  });

  it('requires a prior read', async () => {
    const root = tempDir();
    const file = path.join(root, 'a.txt');
    fs.writeFileSync(file, 'alpha');
    const agent = makeAgent({ root });

    await expect(
      createEditTool({ wasRead: () => false }).call(
        { file_path: file, old_string: 'alpha', new_string: 'beta' },
        callContext(agent),
      ),
    ).rejects.toThrow(/read the file before editing/);
  });

  it('rejects ambiguous matches unless replace_all is set', async () => {
    const root = tempDir();
    const { file, agent } = seedRead(root, 'x x x');
    const tool = createEditTool();

    await expect(
      tool.call({ file_path: file, old_string: 'x', new_string: 'y' }, callContext(agent)),
    ).rejects.toThrow(/matches 3 places/);

    const replaced = await tool.call(
      { file_path: file, old_string: 'x', new_string: 'y', replace_all: true },
      callContext(agent),
    );
    expect(replaced.isError).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe('y y y');
  });

  it('reports missing and unchanged edits', async () => {
    const root = tempDir();
    const { file, agent } = seedRead(root, 'alpha');

    await expect(
      createEditTool().call(
        { file_path: file, old_string: 'missing', new_string: 'x' },
        callContext(agent),
      ),
    ).rejects.toThrow(/not found/);
    await expect(
      createEditTool().call(
        { file_path: file, old_string: 'same', new_string: 'same' },
        callContext(agent),
      ),
    ).rejects.toThrow(/identical/);
  });

  it('refuses binary files', async () => {
    const root = tempDir();
    const file = path.join(root, 'bin.dat');
    fs.writeFileSync(file, Buffer.from([0x61, 0x00, 0x62]));
    const agent = makeAgent({ root });

    await expect(
      createEditTool().call(
        { file_path: file, old_string: 'a', new_string: 'b' },
        callContext(agent),
      ),
    ).rejects.toThrow(/binary/);
  });

  it('supports atomic multi-edit via edits[], CRLF/trailing-whitespace tolerance, and closest-line hints', async () => {
    const root = tempDir();
    const { file, agent } = seedRead(root, 'const alpha = 1;  \r\nconst beta = 2;\r\nconst gamma = 3;\r\n');
    const tool = createEditTool();

    // Tolerates LF input + trailing whitespace on CRLF file and applies multiple edits atomically.
    const res = await tool.call(
      {
        file_path: file,
        edits: [
          { old_string: 'const alpha = 1;\nconst beta = 2;', new_string: 'const alpha = 10;\nconst beta = 2;' },
          { old_string: 'const gamma = 3;', new_string: 'const gamma = 30;' },
        ],
      },
      callContext(agent),
    );
    expect(res.isError).toBe(false);
    expect(res.content).toContain('2 replacements');
    expect(res.content).toContain('const alpha = 10;');
    expect(fs.readFileSync(file, 'utf8')).toBe('const alpha = 10;\r\nconst beta = 2;\r\nconst gamma = 30;\r\n');

    // A failing edit in a batch rolls back the entire batch and reports closest matching lines.
    await expect(
      tool.call(
        {
          file_path: file,
          edits: [
            { old_string: 'const beta = 2;', new_string: 'const beta = 20;' },
            { old_string: 'const alpha = 999;', new_string: 'const alpha = 0;' },
          ],
        },
        callContext(agent),
      ),
    ).rejects.toThrow(/Closest lines in file:[\s\S]*L1:.*const alpha = 10;/);
    expect(fs.readFileSync(file, 'utf8')).toContain('const beta = 2;');
  });

  it('supports replace_all on line-tolerant matches and preserves untouched mixed EOLs', async () => {
    const root = tempDir();
    // Mixed EOL file: lines 1-2 use CRLF with trailing spaces, lines 3-4 use LF.
    const initial = 'foo()  \r\nbar()\r\nfoo() \nbar()\nuntouched-lf\n';
    const { file, agent } = seedRead(root, initial);
    const tool = createEditTool();

    const res = await tool.call(
      {
        file_path: file,
        old_string: 'foo()\nbar()',
        new_string: 'baz()\nqux()',
        replace_all: true,
      },
      callContext(agent),
    );
    expect(res.isError).toBe(false);
    expect(res.content).toContain('2 replacements');
    // First match keeps CRLF, second match keeps LF, untouched tail keeps LF.
    expect(fs.readFileSync(file, 'utf8')).toBe('baz()\r\nqux()\r\nbaz()\nqux()\nuntouched-lf\n');
  });

  it('tolerates trailing newline in Pass 3 line matching and computes shifted endLine on replace_all', async () => {
    const root = tempDir();
    const initial = 'alpha  \nbeta\nalpha \ngamma\n';
    const { file, agent } = seedRead(root, initial);
    const tool = createEditTool();

    // old_string ends with `\n` while file has trailing spaces (forces Pass 3).
    const res = await tool.call(
      {
        file_path: file,
        old_string: 'alpha\n',
        new_string: 'line1\nline2\n',
        replace_all: true,
      },
      callContext(agent),
    );
    expect(res.isError).toBe(false);
    expect(res.content).toContain('2 replacements');
    // Second match shifted from L3 to L4 after first replacement added 1 line, spanning through L5.
    expect(res.content).toContain('4→line1');
    expect(res.content).toContain('5→line2');
    expect(fs.readFileSync(file, 'utf8')).toBe('line1\nline2\nbeta\nline1\nline2\ngamma\n');
  });

  it('matches CRLF old_string against an LF file in Pass 2 and preserves LF line endings', async () => {
    const root = tempDir();
    // Sub-line match with CRLF in old_string against a pure LF file forces Pass 2 (not Pass 1 or Pass 3).
    const initial = 'prefix alpha\nbeta suffix\n';
    const { file, agent } = seedRead(root, initial);
    const tool = createEditTool();

    const res = await tool.call(
      {
        file_path: file,
        old_string: 'alpha\r\nbeta',
        new_string: 'ALPHA\r\nBETA',
      },
      callContext(agent),
    );
    expect(res.isError).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe('prefix ALPHA\nBETA suffix\n');
  });
});

describe('ReadFilesTracker', () => {
  it('rebuilds only completed successful Read calls', () => {
    const root = tempDir();
    const ok = path.join(root, 'ok.txt');
    const failed = path.join(root, 'failed.txt');
    const unanswered = path.join(root, 'unanswered.txt');
    fs.writeFileSync(ok, 'a');
    fs.writeFileSync(failed, 'b');

    const messages = [
      nativeMessage(1, 'assistant', [
        { type: 'tool_call', id: 't1', name: 'Read', arguments: JSON.stringify({ file_path: ok }) },
        { type: 'tool_call', id: 't2', name: 'Read', arguments: JSON.stringify({ file_path: failed }) },
        { type: 'tool_call', id: 't3', name: 'Read', arguments: JSON.stringify({ file_path: unanswered }) },
      ]),
      nativeMessage(2, 'tool', [
        { type: 'tool_result', toolUseId: 't1', content: 'a', isError: false },
        { type: 'tool_result', toolUseId: 't2', content: 'denied', isError: true },
      ]),
    ];

    const tracker = ReadFilesTracker.fromTranscript(messages, root);
    expect(tracker.has(fs.realpathSync.native(ok))).toBe(true);
    expect(tracker.has(fs.realpathSync.native(failed))).toBe(false);
    expect(tracker.has(path.resolve(unanswered))).toBe(false);
  });
});

describe('Write approval', () => {
  it('hard-denies writing under readOnly without asking the broker', async () => {
    const root = tempDir();
    const broker = vi.fn(async (): Promise<ToolPermissionDecision> => ({ status: 'approved' }));
    const agent = makeAgent({ root, permissionMode: 'readOnly', broker });
    const registry = new ToolRegistry([new NativeToolProvider([createWriteTool()])]);

    const result = await new ToolExecutor({ registry }).execute(
      { id: 't1', name: 'Write', input: { file_path: 'a.txt', content: 'x' } },
      agent,
    );

    expect(broker).not.toHaveBeenCalled();
    expect(result).toMatchObject({ isError: true });
    expect(fs.existsSync(path.join(root, 'a.txt'))).toBe(false);
  });

  it('runs without asking under auto', async () => {
    const root = tempDir();
    const broker = vi.fn(async (): Promise<ToolPermissionDecision> => ({ status: 'denied' }));
    const agent = makeAgent({ root, permissionMode: 'auto', broker });
    const registry = new ToolRegistry([new NativeToolProvider([createWriteTool()])]);

    const result = await new ToolExecutor({ registry }).execute(
      { id: 't1', name: 'Write', input: { file_path: 'a.txt', content: 'x' } },
      agent,
    );

    expect(broker).not.toHaveBeenCalled();
    expect(result.isError).toBe(false);
    expect(fs.readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('x');
  });
});

describe('deny roots', () => {
  it('blocks reads inside a deny root even under the local profile', async () => {
    const root = tempDir();
    const dataDir = tempDir('paboot-data-');
    fs.writeFileSync(path.join(dataDir, 'token'), 'secret');
    const agent = makeAgent({ root, policyMode: 'local', denyRoots: [dataDir] });
    const registry = new ToolRegistry([new NativeToolProvider([createReadTool()])]);

    const result = await new ToolExecutor({ registry }).execute(
      { id: 't1', name: 'Read', input: { file_path: path.join(dataDir, 'token') } },
      agent,
    );
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain('denied');
  });
});
