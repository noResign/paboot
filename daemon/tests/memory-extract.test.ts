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

  it('includes existing memories block and speaker roles in buildExtractionPrompt', () => {
    const store = new MemoryStore(tmpDir('prompt'));
    stores.push(store);
    const s1 = store.sources.insertSource({
      scope: 'workspace:life-1',
      workspaceId: 'life-1',
      endId: null,
      kind: 'message',
      sourceTable: 'messages',
      sessionId: 's-1',
      runId: 'r-1',
      messageId: 1,
      occurredAt: 1_700_000_000_001,
      content: '我现在改喝茶了',
      meta: { role: 'user' },
    }).source;
    const s2 = store.sources.insertSource({
      scope: 'workspace:life-1',
      workspaceId: 'life-1',
      endId: null,
      kind: 'message',
      sourceTable: 'messages',
      sessionId: 's-1',
      runId: 'r-1',
      messageId: 2,
      occurredAt: 1_700_000_000_002,
      content: '好的，以后推荐茶饮',
      meta: { role: 'assistant' },
    }).source;
    const prompt = buildExtractionPrompt([s1, s2], [], [
      { id: 'i1', category: 'preference', topicKey: 'drink', content: '喜欢喝咖啡' },
    ]);
    expect(prompt).toContain('[existing_memories]');
    expect(prompt).toContain('preference/drink');
    expect(prompt).toContain('role=user');
    expect(prompt).toContain('role=assistant');
  });

  it('drops operations backed exclusively by assistant sources while keeping user-backed ones', () => {
    const store = new MemoryStore(tmpDir('assistant-guard'));
    stores.push(store);
    const userMsg = store.sources.insertSource({
      scope: 'workspace:dev-1',
      workspaceId: 'dev-1',
      kind: 'message',
      sessionId: 's-1',
      runId: 'r-1',
      messageId: 1,
      occurredAt: 1_700_000_000_001,
      content: '帮我排查 no_converter_match，另外以后发版统一走 chat-deploy.sh',
      meta: { role: 'user' },
    }).source;
    const assistantMsg = store.sources.insertSource({
      scope: 'workspace:dev-1',
      workspaceId: 'dev-1',
      kind: 'message',
      sessionId: 's-1',
      runId: 'r-1',
      messageId: 2,
      occurredAt: 1_700_000_000_002,
      content: 'no_converter_match 周会表述：与 empty_extra 同源重复上报，6.8.0 去除重复上报。',
      meta: { role: 'assistant' },
    }).source;

    const result = parseExtractionResult(
      JSON.stringify({
        operations: [
          {
            op: 'add',
            category: 'workflow',
            topicKey: 'weekly-report-draft',
            content: 'no_converter_match 周会表述：与 empty_extra 同源重复上报',
            keywords: ['no_converter_match', '周会'],
            evidence: [{ sourceId: assistantMsg.id, quote: 'no_converter_match 周会表述：与 empty_extra 同源重复上报' }],
          },
          {
            op: 'add',
            category: 'workflow',
            topicKey: 'deploy-script',
            content: '发版统一走 chat-deploy.sh',
            keywords: ['发版', 'chat-deploy.sh'],
            evidence: [{ sourceId: userMsg.id, quote: '以后发版统一走 chat-deploy.sh' }],
          },
        ],
        episode: {
          title: '排查 no_converter_match',
          summary: '整理了周会表述并确认发版脚本',
          outcomes: ['完成原因定位'],
          handoff: '',
        },
      }),
      [userMsg, assistantMsg],
      'dev',
    );

    expect(result.operations).toHaveLength(1);
    expect(result.operations[0]!.topicKey).toBe('deploy-script');
    expect(result.episode?.title).toBe('排查 no_converter_match');
  });

  it('retrieves relevant older items into [existing_memories] even when scope exceeds 60 items', async () => {
    const store = new MemoryStore(tmpDir('relevant-existing'));
    stores.push(store);
    const scope = 'workspace:dev-big' as const;

    const target = store.items.upsertItem({
      scope,
      category: 'gotcha',
      topicKey: 'sqlite-wal-lock',
      content: 'SQLite WAL 模式下禁止跨进程共享未设 busy_timeout 的连接',
      keywords: ['SQLite', 'busy_timeout', 'WAL'],
    })!;

    // Push target beyond the 60 most recently updated items.
    for (let i = 0; i < 70; i += 1) {
      store.items.upsertItem({
        scope,
        category: 'convention',
        topicKey: `filler-${i}`,
        content: `常规占位约定编号 ${i}`,
        keywords: [`filler${i}`],
      });
    }
    store.sql
      .prepare(`UPDATE mem_items SET updated_at = 1000 WHERE id = ?`)
      .run(target.id);

    store.sources.insertSource({
      scope,
      workspaceId: 'dev-big',
      kind: 'message',
      sessionId: 's-big',
      runId: 'r-big',
      messageId: 1,
      occurredAt: 1_700_000_000_001,
      content: '以后 SQLite busy_timeout 统一保持 5000ms',
      meta: { role: 'user' },
    });

    let seenPrompt = '';
    const provider = fakeProvider((req) => {
      seenPrompt = String(req.messages[0]?.content ?? '');
      return JSON.stringify({ operations: [], episode: null });
    });

    const worker = new MemoryWorker({
      store,
      resolveModel: async () => model(provider),
      resolveFamily: () => 'dev',
    });
    await worker.runOnce();

    expect(seenPrompt).toContain(target.id);
    expect(seenPrompt).toContain('sqlite-wal-lock');
  });

  it('isolates actively chatting sessions when respectDebounce is enabled', async () => {
    const store = new MemoryStore(tmpDir('debounce-isolation'));
    stores.push(store);
    const scope = 'workspace:dev-iso' as const;
    const now = 2_000_000_000_000;

    const mature = store.sources.insertSource({
      scope,
      workspaceId: 'dev-iso',
      kind: 'message',
      sessionId: 's-mature',
      runId: 'r-1',
      messageId: 1,
      occurredAt: now - 600_000,
      content: '旧会话消息',
      meta: { role: 'user' },
    }).source;
    const active = store.sources.insertSource({
      scope,
      workspaceId: 'dev-iso',
      kind: 'message',
      sessionId: 's-active',
      runId: 'r-2',
      messageId: 2,
      occurredAt: now - 10_000,
      content: '正在聊的活跃会话消息',
      meta: { role: 'user' },
    }).source;

    store.sql.prepare(`UPDATE mem_sources SET created_at = ? WHERE id = ?`).run(now - 600_000, mature.id);
    store.sql.prepare(`UPDATE mem_sources SET created_at = ? WHERE id = ?`).run(now - 10_000, active.id);

    const seenContents: string[] = [];
    const provider = fakeProvider((req) => {
      seenContents.push(String(req.messages[0]?.content ?? ''));
      return JSON.stringify({ operations: [], episode: null });
    });

    const worker = new MemoryWorker({
      store,
      resolveModel: async () => model(provider),
      debounceMs: 300_000,
      minBatchSources: 20,
      now: () => now,
    });
    await worker.runOnce({ respectDebounce: true });

    expect(seenContents).toHaveLength(1);
    expect(seenContents[0]).toContain('旧会话消息');
    expect(seenContents[0]).not.toContain('正在聊的活跃会话消息');
    expect(store.sources.countSources('pending', scope)).toBe(1);
  });

  it('does not starve a ready session behind older unready sessions exceeding batchSize', async () => {
    const store = new MemoryStore(tmpDir('debounce-no-starve'));
    stores.push(store);
    const scope = 'workspace:dev-starve' as const;
    const now = 2_000_000_000_000;

    // Older rowids belong to an actively chatting (unready) session and exceed batchSize=3.
    for (let i = 1; i <= 4; i += 1) {
      const src = store.sources.insertSource({
        scope,
        workspaceId: 'dev-starve',
        kind: 'message',
        sessionId: 's-busy-unready',
        runId: `r-busy-${i}`,
        messageId: i,
        occurredAt: now - 5_000,
        content: `活跃未就绪消息 ${i}`,
        meta: { role: 'user' },
      }).source;
      store.sql.prepare(`UPDATE mem_sources SET created_at = ? WHERE id = ?`).run(now - 5_000, src.id);
    }

    // Newer rowid belongs to a session whose last message already crossed debounceMs.
    const readySrc = store.sources.insertSource({
      scope,
      workspaceId: 'dev-starve',
      kind: 'message',
      sessionId: 's-ready-later',
      runId: 'r-ready-1',
      messageId: 10,
      occurredAt: now - 600_000,
      content: '已就绪会话消息',
      meta: { role: 'user' },
    }).source;
    store.sql.prepare(`UPDATE mem_sources SET created_at = ? WHERE id = ?`).run(now - 600_000, readySrc.id);

    const seenContents: string[] = [];
    const provider = fakeProvider((req) => {
      seenContents.push(String(req.messages[0]?.content ?? ''));
      return JSON.stringify({ operations: [], episode: null });
    });

    const worker = new MemoryWorker({
      store,
      resolveModel: async () => model(provider),
      batchSize: 3,
      debounceMs: 300_000,
      minBatchSources: 20,
      now: () => now,
    });
    await worker.runOnce({ respectDebounce: true });

    expect(seenContents).toHaveLength(1);
    expect(seenContents[0]).toContain('已就绪会话消息');
    expect(store.sources.countSources('pending', scope)).toBe(4);
  });

  it('skips decay/GC in tick() while runOnce() is in flight', async () => {
    const store = new MemoryStore(tmpDir('tick-no-gc-while-running'));
    stores.push(store);
    const scope = 'workspace:dev-race' as const;
    const now = 2_000_000_000_000;

    // Seed a stale derived item that would be pruned if GC ran during tick().
    const stale = store.items.upsertItem({
      scope,
      category: 'gotcha',
      topicKey: 'stale-item',
      content: '旧派生条目',
      keywords: ['旧'],
    })!;
    store.sql
      .prepare(`UPDATE mem_items SET updated_at = ? WHERE id = ?`)
      .run(now - 40 * 86_400_000, stale.id);

    store.sources.insertSource({
      scope,
      workspaceId: 'dev-race',
      kind: 'message',
      sessionId: 's-race',
      runId: 'r-race',
      messageId: 1,
      occurredAt: now,
      content: '测试并发安全',
      meta: { role: 'user' },
    });

    let markLlmStarted!: () => void;
    const llmStarted = new Promise<void>((resolve) => {
      markLlmStarted = resolve;
    });
    let releaseLlm!: () => void;
    const llmRelease = new Promise<void>((resolve) => {
      releaseLlm = resolve;
    });
    const blockingProvider: LlmProvider = {
      id: 'fake',
      kind: 'openai',
      available: true,
      async complete() {
        markLlmStarted();
        await llmRelease;
        return {
          text: JSON.stringify({ operations: [], episode: null }),
          toolCalls: [],
          finishReason: 'stop',
          usage: null,
        };
      },
      async *stream() {},
    };

    const worker = new MemoryWorker({
      store,
      resolveModel: async () => model(blockingProvider),
      pruneIntervalMs: 1_000,
      now: () => now,
    });

    const runPromise = worker.runOnce();
    await llmStarted;

    // Tick while runOnce() is awaiting LLM: must NOT prune stale item yet.
    worker.tick();
    expect(store.items.getItem(stale.id)?.status).toBe('active');

    releaseLlm();
    await runPromise;

    // Once idle, tick() runs decay/GC as expected.
    worker.tick();
    expect(store.items.getItem(stale.id)?.status).toBe('archived');
  });
});
