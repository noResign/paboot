import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { LlmProvider, LlmRequest } from '../src/llm/types';
import {
  buildExtractionPrompt,
  extractionSystemPrompt,
  parseExtractionResult,
} from '../src/memory/extract';
import type { MemoryModelSelection } from '../src/memory/model';
import { MemoryStore } from '../src/memory/store/index';
import type { MemorySource } from '../src/memory/types';
import { MemoryWorker } from '../src/memory/worker';

const stores: MemoryStore[] = [];
const dirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tmpDir(name: string): string {
  const raw = fs.mkdtempSync(path.join(os.tmpdir(), `paboot-${name}-`));
  const real = fs.realpathSync(raw);
  dirs.push(real);
  return real;
}

function addSource(
  store: MemoryStore,
  scope: `workspace:${string}`,
  content: string,
  messageId = 1,
  runId = 'r-1',
): MemorySource {
  return store.sources.insertSource({
    scope,
    workspaceId: scope.slice('workspace:'.length),
    endId: null,
    kind: 'message',
    sourceTable: 'messages',
    sessionId: 's-1',
    runId,
    messageId,
    occurredAt: 1_700_000_000_000 + messageId,
    content,
  }).source;
}

function fakeProvider(respond: (request: LlmRequest) => string, calls: LlmRequest[] = []): LlmProvider {
  return {
    id: 'fake',
    kind: 'openai',
    available: true,
    async *stream() {},
    async complete(request) {
      calls.push(request);
      return { text: respond(request), toolCalls: [], finishReason: 'stop', usage: null };
    },
  };
}

function model(provider: LlmProvider): MemoryModelSelection {
  return {
    provider,
    providerId: 'fake',
    model: 'fake-1',
    modelId: 'fake:fake-1',
    providerConfig: { id: 'fake' },
    modelConfig: { id: 'fake-1', contextWindow: 32_000 },
  } as unknown as MemoryModelSelection;
}

describe('Memory v2 extraction & Read-Modify-Write consolidation', () => {
  it('switches extraction prompts and categories between life and dev workspaces', () => {
    const lifePrompt = extractionSystemPrompt('life');
    const devPrompt = extractionSystemPrompt('dev');
    expect(lifePrompt).toContain('identity | preference | relationship | context');
    expect(devPrompt).toContain('convention | architecture | gotcha | workflow');
  });

  it('validates quotes, drops secret items, and parses episode handoff', () => {
    const store = new MemoryStore(tmpDir('parse'));
    stores.push(store);
    const s1 = addSource(store, 'workspace:life-1', '我养了一只柯基叫旺财，我的密码是 hunter2');

    const result = parseExtractionResult(
      JSON.stringify({
        operations: [
          {
            op: 'add',
            category: 'relationship',
            topicKey: 'pet-dog',
            content: '养了一只名叫旺财的柯基犬',
            keywords: ['狗', '宠物', '柯基', '旺财'],
            sensitivity: 'normal',
            evidence: [{ sourceId: s1.id, quote: '我养了一只柯基叫旺财' }],
          },
          {
            op: 'add',
            category: 'identity',
            topicKey: 'password',
            content: '密码 hunter2',
            sensitivity: 'secret',
            evidence: [{ sourceId: s1.id, quote: '我的密码是 hunter2' }],
          },
          {
            op: 'add',
            category: 'preference',
            topicKey: 'hallucinated',
            content: '喜欢滑雪',
            evidence: [{ sourceId: s1.id, quote: '不存在的原话' }],
          },
        ],
        episode: {
          title: '宠物日常交流',
          summary: '介绍了家里的柯基旺财',
          outcomes: ['记录宠物信息'],
          handoff: '下次推荐上海宠物友好公园',
        },
      }),
      [s1],
      'life',
    );

    expect(result.operations).toHaveLength(1);
    expect(result.operations[0]).toMatchObject({
      category: 'relationship',
      topicKey: 'pet-dog',
      keywords: ['狗', '宠物', '柯基', '旺财'],
    });
    expect(result.episode?.handoff).toBe('下次推荐上海宠物友好公园');
  });

  it('passes existing active items into consolidation and updates them in place', async () => {
    const store = new MemoryStore(tmpDir('consolidate'));
    stores.push(store);
    const existing = store.items.upsertItem({
      scope: 'workspace:dev-1',
      category: 'convention',
      topicKey: 'db-migration',
      content: '表结构变更需要写 migration',
      keywords: ['migration'],
    })!;
    const s1 = addSource(
      store,
      'workspace:dev-1',
      '记住：migrations.ts 只能追加新版本，严禁修改已发布的 migration',
    );

    const calls: LlmRequest[] = [];
    const provider = fakeProvider((req) => {
      expect(req.system).toContain('convention | architecture | gotcha | workflow');
      expect(String(req.messages[0]?.content)).toContain(existing.id);
      return JSON.stringify({
        operations: [
          {
            op: 'update',
            targetId: existing.id,
            category: 'convention',
            topicKey: 'db-migration',
            content: 'migrations.ts 只能追加新版本，严禁修改已发布 migration',
            keywords: ['migrations.ts', '数据库'],
            confidence: 0.95,
            importance: 0.9,
            sensitivity: 'normal',
            evidence: [{ sourceId: s1.id, quote: 'migrations.ts 只能追加新版本，严禁修改已发布的 migration' }],
          },
        ],
        episode: {
          title: '明确数据库迁移规范',
          summary: '确立 append-only migration 约束',
          outcomes: ['更新迁移规范'],
          handoff: '接下来检查 schema v2',
        },
      });
    }, calls);

    const worker = new MemoryWorker({
      store,
      resolveModel: async () => model(provider),
      resolveFamily: () => 'dev',
    });
    const res = await worker.runOnce();
    expect(res.extracted).toBe(1);
    expect(calls).toHaveLength(1);

    const items = store.items.listItems('workspace:dev-1');
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: existing.id,
      content: 'migrations.ts 只能追加新版本，严禁修改已发布 migration',
    });
    expect(items[0]!.keywords).toEqual(['migration', 'migrations.ts', '数据库']);

    const episodes = store.episodes.listEpisodes('workspace:dev-1');
    expect(episodes).toHaveLength(1);
    expect(episodes[0]!.handoff).toBe('接下来检查 schema v2');
  });

  it('includes existing memories block in buildExtractionPrompt', () => {
    const store = new MemoryStore(tmpDir('prompt'));
    stores.push(store);
    const s1 = addSource(store, 'workspace:life-1', '我现在改喝茶了');
    const prompt = buildExtractionPrompt([s1], [], [
      { id: 'i1', category: 'preference', topicKey: 'drink', content: '喜欢喝咖啡' },
    ]);
    expect(prompt).toContain('[existing_memories]');
    expect(prompt).toContain('preference/drink');
  });
});
