import fs from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../src/app/context';
import { createAgent } from '../src/agents/index';
import { Db } from '../src/db/db';
import { requireAuth, requireRolePolicy } from '../src/http/auth';
import type { LlmProvider, LlmRequest } from '../src/llm/types';
import { buildMemoryBrief, resolveSessionMemoryPrompt } from '../src/memory/brief';
import { captureRunMessages } from '../src/memory/ingest';
import { resolveReadPolicy } from '../src/memory/read-policy';
import { MEMORY_SCHEMA_VERSION } from '../src/memory/schema';
import { MemoryStore } from '../src/memory/store/index';
import { MemoryWorker } from '../src/memory/worker';
import { registerMemoryRoutes } from '../src/routes/memory';
import { deleteAgentProfile } from '../src/runs/agent-delete';
import { memoryRecall, sortRecallHitsByCompositeScore } from '../src/runs/memory-recall';

const dbs: Db[] = [];
const stores: MemoryStore[] = [];
const servers: Server[] = [];
const dirs: string[] = [];

const OP_TOKEN = 'op-token-bot';
const SERVER_TOKEN = 'server-token-bot';

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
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

describe('Bot-attributed memory', () => {
  it('migrates an existing v2 memory.db losslessly to v3 and allows per-Bot topic keys', () => {
    const dir = tmpDir('v2-migrate');
    const memDir = path.join(dir, 'memory');
    fs.mkdirSync(memDir, { recursive: true });
    const dbFile = path.join(memDir, 'memory.db');

    // Seed a genuine v2 database before opening with MemoryStore.
    const raw = new DatabaseSync(dbFile);
    raw.exec(`
      CREATE TABLE mem_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO mem_state (key, value) VALUES ('schema_version', '2');
      CREATE TABLE mem_items (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        end_id TEXT,
        category TEXT NOT NULL,
        topic_key TEXT NOT NULL,
        content TEXT NOT NULL,
        keywords_json TEXT NOT NULL DEFAULT '[]',
        authority TEXT NOT NULL DEFAULT 'derived',
        share_class TEXT,
        promoted_from TEXT,
        confidence REAL NOT NULL DEFAULT 0.8,
        importance REAL NOT NULL DEFAULT 0.6,
        sensitivity TEXT NOT NULL DEFAULT 'normal',
        status TEXT NOT NULL DEFAULT 'active',
        hit_count INTEGER NOT NULL DEFAULT 0,
        last_used_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX ux_mem_items_active_topic
        ON mem_items(scope, category, topic_key) WHERE status = 'active';
      CREATE TABLE mem_session_snapshots (
        session_id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        markdown TEXT NOT NULL,
        item_ids_json TEXT NOT NULL DEFAULT '[]',
        truncated INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      INSERT INTO mem_items
        (id, scope, end_id, category, topic_key, content, keywords_json, authority,
         share_class, promoted_from, confidence, importance, sensitivity, status,
         hit_count, last_used_at, created_at, updated_at)
      VALUES
        ('legacy-item-1', 'workspace:w1', NULL, 'preference', 'reply-style',
         '工作区通用：回答保持简洁', '[]', 'user_confirmed', NULL, NULL,
         1.0, 0.9, 'normal', 'active', 2, 1000, 1000, 1000);
      INSERT INTO mem_session_snapshots
        (session_id, scope, markdown, item_ids_json, truncated, created_at)
      VALUES ('s-old', 'workspace:w1', 'old', '[]', 0, 1000);
    `);
    raw.close();

    const store = new MemoryStore(dir);
    stores.push(store);

    expect(store.schemaVersion()).toBe(MEMORY_SCHEMA_VERSION);
    const legacy = store.items.getItem('legacy-item-1');
    expect(legacy?.content).toBe('工作区通用：回答保持简洁');
    expect(legacy?.agentId).toBeNull();

    // Two different Bots can coexist on the exact same (scope, category, topic_key).
    const botA = store.items.upsertItem({
      scope: 'workspace:w1',
      agentId: 'bot-a',
      category: 'preference',
      topicKey: 'reply-style',
      content: '英语 Bot：回复附带美式发音示例',
      authority: 'user_confirmed',
    });
    const botB = store.items.upsertItem({
      scope: 'workspace:w1',
      agentId: 'bot-b',
      category: 'preference',
      topicKey: 'reply-style',
      content: '健身 Bot：训练计划用表格给出组数和重量',
      authority: 'user_confirmed',
    });

    expect(botA?.agentId).toBe('bot-a');
    expect(botB?.agentId).toBe('bot-b');
    expect(store.items.listItems('workspace:w1', 'active')).toHaveLength(3);
  });

  it('prioritizes own Bot (with soft cap) > workspace general > user, and omits other Bots from L1', () => {
    const db = new Db(':memory:');
    dbs.push(db);
    const store = new MemoryStore(tmpDir('bot-brief'));
    stores.push(store);

    const { workspace: life } = db.workspaces.ensureLifeWorkspace(tmpDir('life-brief'));
    db.workspaces.putMemorySettings(life.id, {
      enabled: true,
      injectionEnabled: true,
      profileMode: 'portable',
      providerOverride: null,
    });
    const scope = `workspace:${life.id}` as const;

    const botA1 = store.items.upsertItem({
      scope,
      agentId: 'bot-a',
      category: 'preference',
      topicKey: 'a-1',
      content: 'Bot A 专属规则一：每次代码审查都先看并发安全与空指针风险，忽略命名风格细节。',
      importance: 0.9,
    })!;
    const botA2 = store.items.upsertItem({
      scope,
      agentId: 'bot-a',
      category: 'gotcha',
      topicKey: 'a-2',
      content: 'Bot A 专属规则二：检查事务边界时必须确认失败回滚路径与索引唯一性约束不会漏处理。',
      importance: 0.85,
    })!;
    const botA3 = store.items.upsertItem({
      scope,
      agentId: 'bot-a',
      category: 'workflow',
      topicKey: 'a-3',
      content: 'Bot A 专属规则三：输出审查意见时按阻断级、建议级分组，每条附精确文件和行号。',
      importance: 0.8,
    })!;
    const botB = store.items.upsertItem({
      scope,
      agentId: 'bot-b',
      category: 'preference',
      topicKey: 'b-only',
      content: 'Bot B 专属：每周二和周四练背与深蹲，记录最大重量。',
      authority: 'user_confirmed',
    })!;
    const wsGeneral = store.items.upsertItem({
      scope,
      agentId: null,
      category: 'convention',
      topicKey: 'ws-rule',
      content: '工作区通用约定：提交前必须通过类型检查与全量单测。',
      authority: 'user_confirmed',
    })!;
    const userItem = store.items.upsertItem({
      scope: 'user',
      category: 'identity',
      topicKey: 'user-role',
      content: '用户常驻上海，偏好直接给结论。',
      authority: 'user_confirmed',
      shareClass: 'portable',
    })!;

    const policy = resolveReadPolicy({
      workspace: life,
      workspaces: db.workspaces.listWorkspaces(),
      getSettings: (id) => db.workspaces.getMemorySettings(id),
    });

    // Tight budget where soft cap (60%) forces Bot A to share space with workspace general + user.
    const capped = buildMemoryBrief(store, policy, {
      agentId: 'bot-a',
      maxChars: 280,
      botBudgetRatio: 0.6,
    })!;
    expect(capped.markdown).toContain('### 本 Bot 专属记忆');
    expect(capped.usedItemIds).toContain(botA1.id);
    expect(capped.usedItemIds).toContain(wsGeneral.id);
    expect(capped.usedItemIds).not.toContain(botB.id);
    expect(
      capped.usedItemIds.filter((id) => [botA1.id, botA2.id, botA3.id].includes(id)).length,
    ).toBeLessThan(3);
    expect(capped.charCount).toBeLessThanOrEqual(280);
    expect(capped.truncated).toBe(true);
    expect(capped.usedItemIds.indexOf(botA1.id)).toBeLessThan(
      capped.usedItemIds.indexOf(wsGeneral.id),
    );

    // Ample budget lets Bot A overflow reclaim unused space while keeping Bot B excluded.
    const full = buildMemoryBrief(store, policy, {
      agentId: 'bot-a',
      maxChars: 1400,
    })!;
    expect(full.usedItemIds).toEqual(
      expect.arrayContaining([botA1.id, botA2.id, botA3.id, wsGeneral.id, userItem.id]),
    );
    expect(full.usedItemIds).not.toContain(botB.id);

    // Non-Bot perspective keeps reading workspace + user items (including Bot items),
    // ranking workspace-general ahead of equal-score Bot items.
    const nonBot = buildMemoryBrief(store, policy, { maxChars: 1400 })!;
    expect(nonBot.usedItemIds).toEqual(
      expect.arrayContaining([wsGeneral.id, botA1.id, botB.id, userItem.id]),
    );
    expect(nonBot.markdown).not.toContain('### 本 Bot 专属记忆');
  });

  it('freezes separate L1 snapshots per (session, agent) and allows cross-Bot recall with attribution', () => {
    const db = new Db(':memory:');
    dbs.push(db);
    const store = new MemoryStore(tmpDir('room-snap'));
    stores.push(store);
    const { workspace: life } = db.workspaces.ensureLifeWorkspace(tmpDir('life-room'));
    db.workspaces.putMemorySettings(life.id, {
      enabled: true,
      injectionEnabled: true,
      profileMode: 'off',
      providerOverride: null,
    });
    const botA = createAgent(db, life, {
      name: '英语教练',
      kind: 'runtime',
      runtime: 'builtin',
    });
    const botB = createAgent(db, life, {
      name: '健身教练',
      kind: 'runtime',
      runtime: 'builtin',
    });
    const scope = `workspace:${life.id}` as const;

    const itemA = store.items.upsertItem({
      scope,
      agentId: botA.id,
      category: 'preference',
      topicKey: 'english-accent',
      content: '英语口语练习优先用美式日常表达',
      keywords: ['美式', '口语'],
      authority: 'user_confirmed',
    })!;
    const itemB = store.items.upsertItem({
      scope,
      agentId: botB.id,
      category: 'context',
      topicKey: 'squat-plan',
      content: '当前深蹲训练计划为每周二 80kg 五组',
      keywords: ['深蹲', '训练计划', '健身'],
      authority: 'user_confirmed',
    })!;

    const session = db.sessions.createSession({
      id: 'sess-room-1',
      runtime: 'builtin',
      cwd: life.path,
      workspaceId: life.id,
      permissionMode: 'auto',
      title: '群聊',
    });
    const policy = resolveReadPolicy({
      workspace: life,
      workspaces: db.workspaces.listWorkspaces(),
      getSettings: (id) => db.workspaces.getMemorySettings(id),
    });

    const snapA = resolveSessionMemoryPrompt(store, session.id, policy, { agentId: botA.id });
    const snapB = resolveSessionMemoryPrompt(store, session.id, policy, { agentId: botB.id });

    expect(snapA.itemIds).toEqual([itemA.id]);
    expect(snapB.itemIds).toEqual([itemB.id]);
    expect(snapA.content).not.toBe(snapB.content);

    // Cross-Bot on-demand recall still finds Bot B's item when Bot A's turn asks about it,
    // tagging the owning Bot's name so Bot A knows where it came from.
    const ctx = { db, memory: store } as unknown as AppContext;
    const recalled = memoryRecall(
      ctx,
      session,
      life,
      '帮我把之前的深蹲训练计划翻译成英文',
      'builtin',
      botA.id,
    );
    expect(recalled).not.toBeNull();
    expect(recalled!.prefix).toContain('[记忆 · 健身教练]');
    expect(recalled!.prefix).toContain('深蹲训练计划');
  });

  it('attributes 1:1 Bot extraction batches to the Bot and isolates existing_memories by owner', async () => {
    const db = new Db(':memory:');
    dbs.push(db);
    const store = new MemoryStore(tmpDir('worker-bot'));
    stores.push(store);
    const { workspace: life } = db.workspaces.ensureLifeWorkspace(tmpDir('life-worker'));
    db.workspaces.putMemorySettings(life.id, { enabled: true, injectionEnabled: true, providerOverride: null });
    const botA = createAgent(db, life, {
      name: '复盘Bot',
      kind: 'runtime',
      runtime: 'builtin',
    });
    const scope = `workspace:${life.id}` as const;

    // Seed an existing item from another Bot and one workspace-wide item.
    store.items.upsertItem({
      scope,
      agentId: 'other-bot',
      category: 'preference',
      topicKey: 'other-pref',
      content: '其他 Bot 记忆不应进入复盘Bot的 existing_memories',
      authority: 'user_confirmed',
    });
    store.items.upsertItem({
      scope,
      agentId: botA.id,
      category: 'preference',
      topicKey: 'own-pref',
      content: '复盘Bot 已有记忆',
      authority: 'user_confirmed',
    });

    const session = db.sessions.createSession({
      id: 'sess-worker-1',
      runtime: 'builtin',
      cwd: life.path,
      workspaceId: life.id,
      permissionMode: 'auto',
      directAgentId: botA.id,
      title: '1:1',
    });
    db.messages.addMessage(session.id, 'user', '以后每周五复盘都按三段式模板输出');
    const captured = captureRunMessages({
      store,
      session,
      workspace: life,
      messages: db.messages.listMessages(session.id),
      runId: 'run-1',
      agentId: botA.id,
      settings: db.workspaces.getMemorySettings(life.id),
    });
    expect(captured).toBe(1);

    let seenPrompt = '';
    const provider: LlmProvider = {
      id: 'fake',
      name: 'Fake',
      available: true,
      async complete(req: LlmRequest) {
        seenPrompt = req.messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
        const sourceId = store.sources.listPendingSources(10, scope)[0]!.id;
        return {
          text: JSON.stringify({
            operations: [
              {
                op: 'add',
                targetId: null,
                category: 'preference',
                topicKey: 'friday-review',
                content: '每周五复盘采用三段式模板输出',
                keywords: ['复盘', '周五', '三段式'],
                confidence: 0.95,
                importance: 0.85,
                sensitivity: 'normal',
                evidence: [{ sourceId, quote: '每周五复盘都按三段式模板输出' }],
              },
            ],
            episode: null,
          }),
          toolCalls: [],
          finishReason: 'stop',
        };
      },
    };

    const worker = new MemoryWorker({
      store,
      resolveModel: async () => ({
        providerId: 'fake',
        model: 'fake-model',
        provider,
        modelConfig: { id: 'fake-model', name: 'Fake', contextWindow: 32_000, maxOutputTokens: 2000 },
      }),
    });
    await worker.runOnce();

    expect(seenPrompt).toContain('复盘Bot 已有记忆');
    expect(seenPrompt).not.toContain('其他 Bot 记忆不应进入复盘Bot');
    const created = store.items.findActiveByTopic(scope, 'preference', 'friday-review', botA.id);
    expect(created).toBeDefined();
    expect(created!.agentId).toBe(botA.id);
  });

  it('exposes agentId/agentName over HTTP & MCP save, and releases items to workspace on Bot deletion', async () => {
    const db = new Db(':memory:');
    dbs.push(db);
    const store = new MemoryStore(tmpDir('bot-http'));
    stores.push(store);
    const { workspace: life } = db.workspaces.ensureLifeWorkspace(tmpDir('life-http'));
    db.workspaces.putMemorySettings(life.id, { enabled: true, injectionEnabled: true, providerOverride: null });

    const bot = createAgent(db, life, {
      name: '架构顾问',
      kind: 'runtime',
      runtime: 'builtin',
    });

    const ctx = {
      db,
      memory: store,
      config: {
        token: OP_TOKEN,
        agentToken: 'agent-token',
        serverToken: SERVER_TOKEN,
        memoryModel: null,
      },
      sessionNotifier: { publish() {} },
      activeRuns: new Map(),
      drivers: { get() { return undefined; } },
      permissions: { cancelBySession() {} },
    } as unknown as AppContext;

    const app = express();
    app.use(express.json());
    app.use(
      '/api',
      requireAuth(OP_TOKEN, { agentToken: 'agent-token', serverToken: SERVER_TOKEN }),
      requireRolePolicy(),
    );
    registerMemoryRoutes(app, ctx);
    const server = app.listen(0);
    servers.push(server);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const session = db.sessions.createSession({
      id: 'sess-http-1',
      runtime: 'builtin',
      cwd: life.path,
      workspaceId: life.id,
      permissionMode: 'auto',
      title: 'room',
    });
    db.runs.createRun({
      id: 'run-http-1',
      sessionId: session.id,
      runtime: 'builtin',
      model: null,
      prompt: '记住这个规则',
      status: 'running',
      agentId: bot.id,
    });

    // 1. MCP memory_save tags the executing Bot as agentId.
    const saveRes = await fetch(`${url}/api/internal/memory/save`, {
      method: 'POST',
      headers: { authorization: `Bearer ${SERVER_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        runId: 'run-http-1',
        category: 'preference',
        topicKey: 'shared-topic',
        content: '架构顾问建议优先保证可维护性',
      }),
    });
    expect(saveRes.status).toBe(200);
    const savedBody = (await saveRes.json()) as { item: { id: string; agentId: string | null; agentName: string | null } };
    expect(savedBody.item.agentId).toBe(bot.id);
    expect(savedBody.item.agentName).toBe('架构顾问');

    // Also create a workspace-wide item on the SAME topicKey to test collision-safe release.
    const wsRes = await fetch(`${url}/api/memory/items?scope=${encodeURIComponent(`workspace:${life.id}`)}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${OP_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        category: 'preference',
        topicKey: 'shared-topic',
        content: '工作区通用主题条目',
      }),
    });
    expect(wsRes.status).toBe(201);

    // 2. GET /api/memory/items exposes agentId/agentName and supports ?agentId filter.
    const listBotRes = await fetch(
      `${url}/api/memory/items?scope=${encodeURIComponent(`workspace:${life.id}`)}&agentId=${encodeURIComponent(bot.id)}`,
      { headers: { authorization: `Bearer ${OP_TOKEN}` } },
    );
    const listBotBody = (await listBotRes.json()) as { items: Array<{ id: string; agentId: string | null; agentName: string | null }> };
    expect(listBotBody.items).toHaveLength(1);
    expect(listBotBody.items[0]!.agentName).toBe('架构顾问');

    // 3. GET /api/memory/brief?agentId=... renders Bot perspective with own section.
    const briefRes = await fetch(
      `${url}/api/memory/brief?scope=${encodeURIComponent(`workspace:${life.id}`)}&agentId=${encodeURIComponent(bot.id)}`,
      { headers: { authorization: `Bearer ${OP_TOKEN}` } },
    );
    const briefBody = (await briefRes.json()) as { markdown: string };
    expect(briefBody.markdown).toContain('### 本 Bot 专属记忆');
    expect(briefBody.markdown).toContain('架构顾问建议优先保证可维护性');

    // Save a derived Bot item backdated 40 days and a snapshot for this Bot.
    const now = Date.now();
    const derivedOld = store.items.upsertItem({
      scope: `workspace:${life.id}`,
      agentId: bot.id,
      category: 'context',
      topicKey: 'old-note',
      content: '40 天前的旧 Bot 推导记忆',
      authority: 'derived',
    })!;
    const oldTimestamp = now - 40 * 86_400_000;
    store.sql.prepare(`UPDATE mem_items SET updated_at = ? WHERE id = ?`).run(oldTimestamp, derivedOld.id);
    store.items.saveSessionSnapshot({
      sessionId: session.id,
      agentId: bot.id,
      scope: `workspace:${life.id}`,
      markdown: 'snap',
      itemIds: [savedBody.item.id],
      truncated: false,
      createdAt: now,
    });

    // 4. Deleting the Bot clears agent_id cleanly (resolving topic_key collision)
    //    and preserves updated_at so stale derived items still decay naturally.
    await deleteAgentProfile(ctx, bot.id);

    const releasedConfirmed = store.items.getItem(savedBody.item.id)!;
    expect(releasedConfirmed.agentId).toBeNull();
    expect(releasedConfirmed.status).toBe('active');
    expect(releasedConfirmed.topicKey).not.toBe('shared-topic');

    const releasedDerived = store.items.getItem(derivedOld.id)!;
    expect(releasedDerived.agentId).toBeNull();
    expect(releasedDerived.updatedAt).toBe(oldTimestamp);
    expect(store.items.getSessionSnapshot(session.id, bot.id)).toBeUndefined();

    // Natural decay archives the released old derived item, leaving user_confirmed intact.
    const archivedCount = store.items.pruneStaleDerivedItems({ now });
    expect(archivedCount).toBe(1);
    expect(store.items.getItem(derivedOld.id)?.status).toBe('archived');
    expect(store.items.getItem(savedBody.item.id)?.status).toBe('active');
  });

  it('orders Bot recall hits with a transitive composite score across all input permutations', () => {
    const items = new Map<string, { scope: string; agentId: string | null }>([
      ['own', { scope: 'workspace:w1', agentId: 'bot-a' }],
      ['ws', { scope: 'workspace:w1', agentId: null }],
      ['user', { scope: 'user', agentId: null }],
      ['other', { scope: 'workspace:w1', agentId: 'bot-b' }],
    ]);
    // Classic non-transitive trap for threshold comparators: own(0.1), ws(0.3), other(0.5).
    const baseHits = [
      { kind: 'item', refId: 'own', score: 0.1 },
      { kind: 'item', refId: 'ws', score: 0.3 },
      { kind: 'item', refId: 'other', score: 0.5 },
    ];
    const permutations = [
      [baseHits[0]!, baseHits[1]!, baseHits[2]!],
      [baseHits[0]!, baseHits[2]!, baseHits[1]!],
      [baseHits[1]!, baseHits[0]!, baseHits[2]!],
      [baseHits[1]!, baseHits[2]!, baseHits[0]!],
      [baseHits[2]!, baseHits[0]!, baseHits[1]!],
      [baseHits[2]!, baseHits[1]!, baseHits[0]!],
    ];
    const expected = ['other', 'ws', 'own'];
    for (const perm of permutations) {
      const sorted = sortRecallHitsByCompositeScore(perm, (id) => items.get(id), 'bot-a');
      expect(sorted.map((h) => h.refId)).toEqual(expected);
    }

    // Equal raw relevance strictly respects own Bot > workspace general > user > other Bot.
    const tied = [
      { kind: 'item', refId: 'other', score: 0.5 },
      { kind: 'item', refId: 'user', score: 0.5 },
      { kind: 'item', refId: 'ws', score: 0.5 },
      { kind: 'item', refId: 'own', score: 0.5 },
    ];
    const sortedTied = sortRecallHitsByCompositeScore(tied, (id) => items.get(id), 'bot-a');
    expect(sortedTied.map((h) => h.refId)).toEqual(['own', 'ws', 'user', 'other']);
  });

  it('previews L1 for Bots with zero memories, supports explicit POST agentId, and separates workspace vs user filters', async () => {
    const db = new Db(':memory:');
    dbs.push(db);
    const store = new MemoryStore(tmpDir('bot-filter'));
    stores.push(store);
    const { workspace: life } = db.workspaces.ensureLifeWorkspace(tmpDir('life-filter'));
    db.workspaces.putMemorySettings(life.id, {
      enabled: true,
      injectionEnabled: true,
      profileMode: 'portable',
      providerOverride: null,
    });

    const botWithMem = createAgent(db, life, {
      name: '英语Bot',
      kind: 'runtime',
      runtime: 'builtin',
    });
    const botFresh = createAgent(db, life, {
      name: '新Bot',
      kind: 'runtime',
      runtime: 'builtin',
    });

    const ctx = {
      db,
      memory: store,
      config: {
        token: OP_TOKEN,
        agentToken: 'agent-token',
        serverToken: SERVER_TOKEN,
        memoryModel: null,
      },
    } as unknown as AppContext;

    const app = express();
    app.use(express.json());
    app.use(
      '/api',
      requireAuth(OP_TOKEN, { agentToken: 'agent-token', serverToken: SERVER_TOKEN }),
      requireRolePolicy(),
    );
    registerMemoryRoutes(app, ctx);
    const server = app.listen(0);
    servers.push(server);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const scope = encodeURIComponent(`workspace:${life.id}`);

    // Explicit POST with agentId assigns the chosen Bot.
    const createBotRes = await fetch(`${url}/api/memory/items?scope=${scope}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${OP_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        category: 'preference',
        content: '英语Bot专属：每次纠错附带音标',
        agentId: botWithMem.id,
      }),
    });
    expect(createBotRes.status).toBe(201);
    const createdBot = (await createBotRes.json()) as { item: { id: string; agentId: string; agentName: string } };
    expect(createdBot.item.agentId).toBe(botWithMem.id);
    expect(createdBot.item.agentName).toBe('英语Bot');

    // Workspace-general item + user-global item.
    const wsItem = store.items.upsertItem({
      scope: `workspace:${life.id}`,
      agentId: null,
      category: 'preference',
      topicKey: 'ws-only',
      content: '工作区通用偏好：回复用中文',
      authority: 'user_confirmed',
    })!;
    const userItem = store.items.upsertItem({
      scope: 'user',
      category: 'identity',
      topicKey: 'user-only',
      content: '全局画像：现居上海',
      authority: 'user_confirmed',
      shareClass: 'portable',
    })!;

    // `?agentId=workspace` excludes `user` global scope items; `?agentId=user` returns only `user`.
    const wsOnlyRes = await fetch(`${url}/api/memory/items?scope=${scope}&agentId=workspace`, {
      headers: { authorization: `Bearer ${OP_TOKEN}` },
    });
    const wsOnlyBody = (await wsOnlyRes.json()) as { items: Array<{ id: string }> };
    expect(wsOnlyBody.items.map((i) => i.id)).toEqual([wsItem.id]);

    const userOnlyRes = await fetch(`${url}/api/memory/items?scope=${scope}&agentId=user`, {
      headers: { authorization: `Bearer ${OP_TOKEN}` },
    });
    const userOnlyBody = (await userOnlyRes.json()) as { items: Array<{ id: string }> };
    expect(userOnlyBody.items.map((i) => i.id)).toEqual([userItem.id]);

    // A fresh Bot with zero memories still previews its real L1 (includes workspace + user, excludes other Bots).
    const freshBriefRes = await fetch(
      `${url}/api/memory/brief?scope=${scope}&agentId=${encodeURIComponent(botFresh.id)}`,
      { headers: { authorization: `Bearer ${OP_TOKEN}` } },
    );
    const freshBrief = (await freshBriefRes.json()) as { markdown: string; usedItemIds: string[] };
    expect(freshBrief.usedItemIds).toEqual(expect.arrayContaining([wsItem.id, userItem.id]));
    expect(freshBrief.usedItemIds).not.toContain(createdBot.item.id);
    expect(freshBrief.markdown).not.toContain('英语Bot专属');
  });
});
