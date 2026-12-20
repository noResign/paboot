import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Db } from '../src/db/db';
import type { LlmProvider } from '../src/llm/types';
import { captureRunMessages } from '../src/memory/ingest';
import type { MemoryModelSelection } from '../src/memory/model';
import { captureRunObservation, extractToolFiles } from '../src/memory/observe';
import { resolveRunMemoryScope } from '../src/memory/scope-resolver';
import { MemoryStore } from '../src/memory/store/index';
import { MemoryWorker } from '../src/memory/worker';

const dbs: Db[] = [];
const stores: MemoryStore[] = [];
const dirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const db of dbs.splice(0)) db.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tmpDir(name: string): string {
  const raw = fs.mkdtempSync(path.join(os.tmpdir(), `paboot-${name}-`));
  const real = fs.realpathSync(raw);
  dirs.push(real);
  return real;
}

describe('L3 Episode mechanical capture & LLM refinement', () => {
  it('extracts structured Read/Write/Edit files without guessing from Bash', () => {
    const events = [
      {
        id: 1,
        run_id: 'r1',
        seq: 1,
        type: 'tool_use',
        payload: JSON.stringify({ name: 'Read', input: { file_path: 'src/a.ts' } }),
        created_at: 1,
      },
      {
        id: 2,
        run_id: 'r1',
        seq: 2,
        type: 'tool_use',
        payload: JSON.stringify({ name: 'Edit', input: { file_path: 'src/b.ts' } }),
        created_at: 2,
      },
      {
        id: 3,
        run_id: 'r1',
        seq: 3,
        type: 'tool_use',
        payload: JSON.stringify({ name: 'Bash', input: { command: 'cat src/secret.ts' } }),
        created_at: 3,
      },
    ];
    expect(extractToolFiles(events)).toEqual({
      filesRead: ['src/a.ts'],
      filesModified: ['src/b.ts'],
    });
  });

  it('maintains one mechanical episode per session and preserves files after LLM refinement', async () => {
    const db = new Db(':memory:');
    dbs.push(db);
    const store = new MemoryStore(tmpDir('observe'));
    stores.push(store);
    const { workspace } = db.workspaces.ensureLifeWorkspace(tmpDir('life'));
    db.workspaces.putMemorySettings(workspace.id, { enabled: true, injectionEnabled: true, providerOverride: null });
    const settings = db.workspaces.getMemorySettings(workspace.id);
    const session = db.sessions.createSession({
      id: 's-obs',
      runtime: 'claude',
      workspaceId: workspace.id,
      permissionMode: 'ask',
      cwd: workspace.path,
      title: '调试登录逻辑',
    });

    db.messages.addMessage(session.id, 'user', '帮我修复登录重定向问题');
    db.messages.addMessage(session.id, 'assistant', '已定位并修改 auth.ts，还剩单测未跑');

    const messages = db.messages.listMessages(session.id);
    captureRunMessages({ store, session, workspace, messages, runId: 'r-1', settings });
    const scope = resolveRunMemoryScope(session, workspace, 'r-1', settings)!;

    const observed = captureRunObservation({
      store,
      scope,
      sessionTitle: session.title,
      messages,
      toolEvents: [
        {
          id: 1,
          run_id: 'r-1',
          seq: 1,
          type: 'tool_use',
          payload: JSON.stringify({ name: 'Read', input: { file_path: 'src/auth.ts' } }),
          created_at: 1,
        },
        {
          id: 2,
          run_id: 'r-1',
          seq: 2,
          type: 'tool_use',
          payload: JSON.stringify({ name: 'Edit', input: { file_path: 'src/auth.ts' } }),
          created_at: 2,
        },
      ],
    });
    expect(observed.episode?.filesRead).toEqual(['src/auth.ts']);
    expect(observed.episode?.filesModified).toEqual(['src/auth.ts']);

    const provider: LlmProvider = {
      id: 'fake',
      kind: 'openai',
      available: true,
      async *stream() {},
      async complete() {
        return {
          text: JSON.stringify({
            operations: [],
            episode: {
              title: '修复登录重定向',
              summary: '修复了 token 过期后的跳转死循环',
              outcomes: ['更新 src/auth.ts 重定向判断'],
              handoff: '还需补充登录重定向回归测试',
            },
          }),
          toolCalls: [],
          finishReason: 'stop',
          usage: null,
        };
      },
    };
    const worker = new MemoryWorker({
      store,
      resolveModel: async () =>
        ({
          provider,
          providerId: 'fake',
          model: 'fake-1',
          modelId: 'fake:fake-1',
          providerConfig: { id: 'fake' },
          modelConfig: { id: 'fake-1' },
        }) as unknown as MemoryModelSelection,
    });
    await worker.runOnce();

    const episodes = store.episodes.listEpisodes(`workspace:${workspace.id}`);
    expect(episodes).toHaveLength(1);
    expect(episodes[0]).toMatchObject({
      title: '修复登录重定向',
      handoff: '还需补充登录重定向回归测试',
      filesRead: ['src/auth.ts'],
      filesModified: ['src/auth.ts'],
    });
  });
});
