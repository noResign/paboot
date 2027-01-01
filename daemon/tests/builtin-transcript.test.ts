import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { Db } from '../src/db/db';
import {
  createToolFileImageResolver,
  createTranscriptStore,
  projectActiveMessages,
  renderTranscriptMessages,
  selectActiveRuntimeContext,
  type NativeMessage,
  type NativeMessageSource,
  type TranscriptContentBlock,
} from '../src/runtimes/builtin/transcript/index';

const dbs: Db[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) {
    try {
      db.close();
    } catch {
      // already closed
    }
  }
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function openDb(file = ':memory:'): Db {
  const db = new Db(file);
  dbs.push(db);
  return db;
}

function seed(db: Db, sessionId = 's-1'): void {
  const workspace = db.workspaces.seedDefaultWorkspace(process.cwd(), 'ask');
  if (!workspace) throw new Error('expected workspace');
  db.sessions.createSession({
    id: sessionId,
    runtime: 'builtin',
    workspaceId: workspace.id,
    permissionMode: 'ask',
    cwd: workspace.path,
  });
}

function message(
  seq: number,
  role: NativeMessage['role'],
  blocks: TranscriptContentBlock[],
  source: NativeMessageSource,
): NativeMessage {
  return {
    id: seq,
    threadId: 'thread-1',
    seq,
    role,
    blocks,
    source,
    runId: 'run-1',
    step: 1,
    provider: null,
    model: null,
    usage: null,
    formatVersion: 1,
    createdAt: seq,
  };
}

describe('native transcript store', () => {
  it('allocates per-thread sequence numbers and round-trips neutral blocks', () => {
    const db = openDb();
    seed(db);
    const store = createTranscriptStore(db);
    const thread = store.getOrCreateThread({ sessionId: 's-1', agentId: 'builtin' });
    expect(store.getOrCreateThread({ sessionId: 's-1', agentId: 'builtin' }).id).toBe(thread.id);

    const user = store.append({
      threadId: thread.id,
      role: 'user',
      blocks: [
        { type: 'text', text: 'look' },
        {
          type: 'image',
          attachmentId: 'att-1',
          mediaType: 'image/png',
          bytes: 68,
          width: 1,
          height: 1,
        },
      ],
      source: { kind: 'user' },
      runId: 'run-1',
      step: 1,
    });
    const assistant = store.append({
      threadId: thread.id,
      role: 'assistant',
      blocks: [
        { type: 'text', text: 'reading' },
        { type: 'tool_call', id: 'tool-1', name: 'Read', arguments: '{"file_path":"a.ts"}' },
      ],
      source: { kind: 'model', provider: 'anthropic', model: 'claude-sonnet-4-6' },
      runId: 'run-1',
      step: 1,
      provider: 'anthropic',
      model: 'claude-sonnet-4-6',
      usage: { inputTokens: 10, outputTokens: 3 },
    });

    expect(user.seq).toBe(1);
    expect(assistant.seq).toBe(2);
    const rows = store.list(thread.id);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      seq: 1,
      role: 'user',
      blocks: user.blocks,
      source: { kind: 'user' },
    });
    expect(rows[1]).toMatchObject({
      seq: 2,
      provider: 'anthropic',
      usage: { inputTokens: 10, outputTokens: 3 },
    });
    expect(store.list(thread.id, 1).map((row) => row.seq)).toEqual([2]);

    db.sessions.deleteSession('s-1');
    expect(store.list(thread.id)).toEqual([]);
    expect(db.messages.listNativeThreads('s-1')).toEqual([]);
  });

  it('survives a daemon restart from the same SQLite file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paboot-transcript-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'paboot.sqlite');
    const first = new Db(file);
    seed(first);
    const firstStore = createTranscriptStore(first);
    const thread = firstStore.getOrCreateThread({ sessionId: 's-1', agentId: 'builtin' });
    firstStore.append({
      threadId: thread.id,
      role: 'user',
      blocks: [{ type: 'text', text: 'remember me' }],
      source: { kind: 'user' },
    });
    first.close();

    const second = openDb(file);
    const secondStore = createTranscriptStore(second);
    const reopened = secondStore.getOrCreateThread({ sessionId: 's-1', agentId: 'builtin' });
    expect(reopened.id).toBe(thread.id);
    expect(secondStore.list(reopened.id)).toMatchObject([
      { seq: 1, role: 'user', blocks: [{ type: 'text', text: 'remember me' }] },
    ]);
  });

  it('stores compaction boundaries without deleting source messages', () => {
    const db = openDb();
    seed(db);
    const store = createTranscriptStore(db);
    const thread = store.getOrCreateThread({ sessionId: 's-1', agentId: 'builtin' });
    for (let seq = 1; seq <= 3; seq += 1) {
      store.append({
        threadId: thread.id,
        role: 'user',
        blocks: [{ type: 'text', text: `m${seq}` }],
        source: { kind: 'user' },
      });
    }

    const compaction = store.appendCompaction({
      threadId: thread.id,
      summary: 'summary',
      throughSeq: 2,
      tokensBefore: 100,
      tokensAfter: 10,
    });
    expect(compaction).toMatchObject({ threadId: thread.id, throughSeq: 2, summary: 'summary' });
    expect(store.listCompactions(thread.id)).toHaveLength(1);
    expect(store.list(thread.id).map((row) => row.seq)).toEqual([1, 2, 3]);
  });
});

describe('transcript request projection', () => {
  it('drops runtime-context snapshots from the request (they live in the system prompt)', () => {
    const messages = [
      message(1, 'user', [{ type: 'text', text: 'old context' }], {
        kind: 'runtime-context',
        sourceKey: 'runtime',
        version: 'v1',
      }),
      message(2, 'user', [{ type: 'text', text: 'hello' }], { kind: 'user' }),
      message(3, 'user', [{ type: 'text', text: 'new context' }], {
        kind: 'runtime-context',
        sourceKey: 'runtime',
        version: 'v2',
      }),
    ];

    expect(selectActiveRuntimeContext(messages)?.seq).toBe(3);
    expect(projectActiveMessages(messages).map((row) => row.seq)).toEqual([2]);
  });

  it('renders user, assistant tool calls, tool results and images for providers', async () => {
    const messages = [
      message(
        1,
        'user',
        [
          { type: 'text', text: 'look' },
          {
            type: 'image',
            attachmentId: 'att-1',
            mediaType: 'image/png',
            bytes: 68,
            width: 1,
            height: 1,
          },
        ],
        { kind: 'user' },
      ),
      message(
        2,
        'assistant',
        [
          { type: 'text', text: 'reading' },
          { type: 'tool_call', id: 'tool-1', name: 'Read', arguments: '{"file_path":"a.ts"}' },
          { type: 'reasoning', text: 'not replayed' },
        ],
        { kind: 'model', provider: 'anthropic', model: 'claude-sonnet-4-6' },
      ),
      message(
        3,
        'tool',
        [{ type: 'tool_result', toolUseId: 'tool-1', content: 'file body', isError: false }],
        { kind: 'tool', callId: 'tool-1' },
      ),
      message(4, 'user', [{ type: 'text', text: 'thanks' }], { kind: 'user' }),
    ];

    const rendered = await renderTranscriptMessages(messages, {
      resolveImage: (block) => ({
        type: 'image',
        mediaType: block.mediaType,
        data: 'iVBORw0KGgo=',
      }),
    });

    expect(rendered).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'look' },
          { type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=' },
        ],
      },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'reading' },
          { type: 'tool_use', id: 'tool-1', name: 'Read', input: { file_path: 'a.ts' } },
        ],
      },
      {
        role: 'user',
        content: [{ type: 'tool_result', toolUseId: 'tool-1', content: 'file body' }],
      },
      { role: 'user', content: [{ type: 'text', text: 'thanks' }] },
    ]);
  });

  it('synthesizes results for tool calls left dangling by a crash or cancellation', async () => {
    const messages = [
      message(1, 'user', [{ type: 'text', text: 'do two things' }], { kind: 'user' }),
      message(
        2,
        'assistant',
        [
          { type: 'tool_call', id: 'tool-a', name: 'Read', arguments: '{"file_path":"a.ts"}' },
          { type: 'tool_call', id: 'tool-b', name: 'Read', arguments: '{"file_path":"b.ts"}' },
        ],
        { kind: 'model', provider: 'anthropic', model: 'claude-sonnet-4-6' },
      ),
      message(
        3,
        'tool',
        [{ type: 'tool_result', toolUseId: 'tool-a', content: 'a body', isError: false }],
        { kind: 'tool', callId: 'tool-a' },
      ),
    ];

    const rendered = await renderTranscriptMessages(messages);

    expect(rendered).toHaveLength(3);
    expect(rendered[1]).toMatchObject({ role: 'assistant' });
    expect(rendered[2]).toEqual({
      role: 'user',
      content: [
        { type: 'tool_result', toolUseId: 'tool-a', content: 'a body' },
        {
          type: 'tool_result',
          toolUseId: 'tool-b',
          content: 'interrupted: no result was recorded for this tool call',
          isError: true,
        },
      ],
    });
  });

  it('falls back to a placeholder when an image cannot be loaded', async () => {
    const rendered = await renderTranscriptMessages(
      [
        message(
          1,
          'user',
          [
            {
              type: 'image',
              attachmentId: 'att-missing',
              mediaType: 'image/png',
              bytes: 68,
              width: 1,
              height: 1,
            },
          ],
          { kind: 'user' },
        ),
      ],
      {
        resolveImage: () => {
          throw new Error('attachment data is missing');
        },
      },
    );

    expect(rendered).toEqual([
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: '[image att-missing omitted: image/png, 1x1; image data is unavailable]',
          },
        ],
      },
    ]);
  });

  it('uses a text placeholder when no image resolver is available', async () => {
    const rendered = await renderTranscriptMessages([
      message(
        1,
        'user',
        [
          {
            type: 'image',
            attachmentId: 'att-1',
            mediaType: 'image/webp',
            bytes: 10,
            width: 2,
            height: 3,
          },
        ],
        { kind: 'user' },
      ),
    ]);
    expect(rendered).toEqual([
      {
        role: 'user',
        content: [{ type: 'text', text: '[image att-1 omitted: image/webp, 2x3; image data is unavailable]' }],
      },
    ]);
  });

  it('resolves local tool_result images on demand, prunes old images, and degrades cleanly on missing/denied files', async () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'paboot-tool-img-')));
    tempDirs.push(tmp);
    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    );
    const imgPath = path.join(tmp, 'ui.png');
    fs.writeFileSync(imgPath, pngBytes);

    const resolver = createToolFileImageResolver({
      policy: {
        mode: 'server-strict',
        grants: [{ root: tmp, capabilities: ['read'] }],
        denyRoots: [],
        allowRoots: [],
        unrestrictedRoots: [],
      },
      cwd: tmp,
    });

    const messages = [
      message(1, 'user', [{ type: 'text', text: 'check ui.png' }], { kind: 'user' }),
      message(
        2,
        'assistant',
        [{ type: 'tool_call', id: 'tool-img', name: 'Read', arguments: JSON.stringify({ file_path: imgPath }) }],
        { kind: 'model', provider: 'anthropic', model: 'claude-sonnet-4-6' },
      ),
      message(
        3,
        'tool',
        [
          {
            type: 'tool_result',
            toolUseId: 'tool-img',
            content: `[image: ${imgPath} (image/png, 1x1, ${pngBytes.length} bytes)]`,
            images: [
              {
                filePath: imgPath,
                mediaType: 'image/png',
                bytes: pngBytes.length,
                width: 1,
                height: 1,
              },
            ],
          },
        ],
        { kind: 'tool', callId: 'tool-img' },
      ),
    ];

    // 1. Live resolution attaches base64 image block to tool_result.
    const rendered = await renderTranscriptMessages(messages, {
      supportsImages: true,
      resolveToolImage: resolver,
    });
    expect(rendered[2]).toEqual({
      role: 'user',
      content: [
        {
          type: 'tool_result',
          toolUseId: 'tool-img',
          content: `[image: ${imgPath} (image/png, 1x1, ${pngBytes.length} bytes)]`,
          images: [{ type: 'image', mediaType: 'image/png', data: pngBytes.toString('base64') }],
        },
      ],
    });

    // 2. Stage-1 pruning strips tool-result images even when text is short.
    const pruned = await renderTranscriptMessages(messages, {
      supportsImages: true,
      resolveToolImage: resolver,
      pruneToolResultsThroughSeq: 3,
    });
    expect(pruned[2]).toEqual({
      role: 'user',
      content: [
        {
          type: 'tool_result',
          toolUseId: 'tool-img',
          content: `[image: ${imgPath} (image/png, 1x1, ${pngBytes.length} bytes)]\n[earlier tool image omitted to save context]`,
        },
      ],
    });

    // 3. Non-vision model degrades to a text note without throwing.
    const noVision = await renderTranscriptMessages(messages, {
      supportsImages: false,
      resolveToolImage: resolver,
    });
    expect(noVision[2]).toMatchObject({
      role: 'user',
      content: [
        {
          type: 'tool_result',
          toolUseId: 'tool-img',
          content: expect.stringContaining('current model does not support images'),
        },
      ],
    });

    // 4. Deleted image on disk degrades gracefully instead of breaking resume.
    fs.unlinkSync(imgPath);
    const missing = await renderTranscriptMessages(messages, {
      supportsImages: true,
      resolveToolImage: resolver,
    });
    expect(missing[2]).toMatchObject({
      role: 'user',
      content: [
        {
          type: 'tool_result',
          toolUseId: 'tool-img',
          content: expect.stringContaining('image data is unavailable'),
        },
      ],
    });
  });

  it('replays unsigned reasoning only for the same provider within the active tool-use turn', async () => {
    const messages = [
      message(1, 'user', [{ type: 'text', text: 'first turn' }], { kind: 'user' }),
      message(
        2,
        'assistant',
        [
          { type: 'reasoning', text: 'old thought', provider: 'deepseek' },
          { type: 'text', text: 'first answer' },
        ],
        { kind: 'model', provider: 'deepseek', model: 'deepseek-flash' },
      ),
      message(3, 'user', [{ type: 'text', text: 'second turn' }], { kind: 'user' }),
      message(
        4,
        'assistant',
        [
          { type: 'reasoning', text: 'step 1 plan', provider: 'deepseek' },
          { type: 'tool_call', id: 'call-1', name: 'Bash', arguments: '{"command":"agy -p"}' },
        ],
        { kind: 'model', provider: 'deepseek', model: 'deepseek-flash' },
      ),
      message(
        5,
        'tool',
        [{ type: 'tool_result', toolUseId: 'call-1', content: 'location not eligible', isError: true }],
        { kind: 'tool', callId: 'call-1' },
      ),
    ];

    const sameProvider = await renderTranscriptMessages(messages, { provider: 'deepseek' });
    expect(sameProvider[1]).toEqual({
      role: 'assistant',
      content: [{ type: 'text', text: 'first answer' }],
    });
    expect(sameProvider[3]).toEqual({
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'step 1 plan' },
        { type: 'tool_use', id: 'call-1', name: 'Bash', input: { command: 'agy -p' } },
      ],
    });

    const switchedProvider = await renderTranscriptMessages(messages, { provider: 'openai' });
    expect(switchedProvider[3]).toEqual({
      role: 'assistant',
      content: [{ type: 'tool_use', id: 'call-1', name: 'Bash', input: { command: 'agy -p' } }],
    });
  });
});
