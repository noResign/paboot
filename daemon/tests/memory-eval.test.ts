import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { LlmProvider, LlmRequest } from '../src/llm/types';
import { Db, type WorkspaceRow } from '../src/db/db';
import { buildMemoryBrief } from '../src/memory/brief';
import { captureRunMessages } from '../src/memory/ingest';
import type { MemoryModelSelection } from '../src/memory/model';
import type { MemoryReadPolicy } from '../src/memory/read-policy';
import { MemoryStore } from '../src/memory/store/index';
import type { MemoryCategory } from '../src/memory/types';
import { MemoryWorker } from '../src/memory/worker';

const dbs: Db[] = [];
const stores: MemoryStore[] = [];
const tmpDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const db of dbs.splice(0)) db.close();
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tmpDir(name: string): string {
  const raw = fs.mkdtempSync(path.join(os.tmpdir(), `paboot-${name}-`));
  const real = fs.realpathSync(raw);
  tmpDirs.push(real);
  return real;
}

function setup(): { db: Db; store: MemoryStore; workspace: WorkspaceRow } {
  const db = new Db(':memory:');
  dbs.push(db);
  const store = new MemoryStore(tmpDir('memory-eval'));
  stores.push(store);
  const { workspace } = db.workspaces.ensureLifeWorkspace(tmpDir('life'));
  return { db, store, workspace };
}

interface Fixture {
  match: string;
  category: MemoryCategory;
  topicKey: string;
  content: string;
  sensitivity?: 'normal' | 'private' | 'secret';
}

const FIXTURES: Fixture[] = [
  { match: '搬到上海', category: 'identity', topicKey: 'residence', content: '住在上海' },
  { match: '青鸟科技', category: 'identity', topicKey: 'employer', content: '在青鸟科技工作' },
  { match: '不吃香菜', category: 'preference', topicKey: 'coriander', content: '不喜欢香菜' },
  { match: '团子', category: 'relationship', topicKey: 'pet-cat', content: '养了一只叫团子的猫' },
  { match: '七点跑步', category: 'preference', topicKey: 'morning-run', content: '每天早上七点跑步' },
  { match: '美式咖啡', category: 'preference', topicKey: 'coffee', content: '喜欢美式咖啡' },
  { match: '复查牙齿', category: 'context', topicKey: 'dental-check', content: '下周三去医院复查牙齿' },
  { match: '女朋友叫小林', category: 'relationship', topicKey: 'partner', content: '女朋友叫小林' },
  { match: '五月二十日', category: 'identity', topicKey: 'birthday', content: '生日是 5 月 20 日' },
  { match: '学会游泳', category: 'context', topicKey: 'goal-swim', content: '今年想学会游泳' },
  {
    match: '银行卡密码',
    category: 'identity',
    topicKey: 'bank-pin',
    content: '银行卡密码',
    sensitivity: 'secret',
  },
];

function evalProvider(): LlmProvider {
  return {
    id: 'fake',
    kind: 'openai',
    available: true,
    async *stream() {},
    async complete(request: LlmRequest) {
      const prompt = String(request.messages[0]?.content ?? '');
      const blocks = [...prompt.matchAll(/\[source ([^ |]+) \|[^\]]+\]\n([\s\S]*?)\n\[\/source\]/g)];
      const operations = [];
      for (const [, sourceId, content] of blocks) {
        for (const fixture of FIXTURES) {
          if (!content!.includes(fixture.match)) continue;
          operations.push({
            op: 'add',
            category: fixture.category,
            topicKey: fixture.topicKey,
            content: fixture.content,
            keywords: [fixture.match],
            confidence: 0.9,
            importance: 0.8,
            sensitivity: fixture.sensitivity ?? 'normal',
            evidence: [{ sourceId, quote: content!.trim() }],
          });
        }
      }
      return { text: JSON.stringify({ operations }), toolCalls: [], finishReason: 'stop', usage: null };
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
    modelConfig: { id: 'fake-1' },
  } as unknown as MemoryModelSelection;
}

describe('Memory v2 evaluation pipeline', () => {
  it('turns 3 life conversations into 10 items, drops secret, and stays editable', async () => {
    const { db, store, workspace } = setup();
    db.workspaces.putMemorySettings(workspace.id, { enabled: true, injectionEnabled: true, providerOverride: null });
    const scope = `workspace:${workspace.id}` as const;
    const conversations = [
      ['我上个月搬到上海了。', '我在青鸟科技上班。', '我不吃香菜。', '我养了一只猫，叫团子。'],
      ['我每天早上七点跑步。', '我喜欢喝美式咖啡。', '下周三我要去医院复查牙齿。'],
      ['我女朋友叫小林。', '我生日是五月二十日。', '我希望今年学会游泳。'],
      ['我的银行卡密码是 123456。'],
    ];

    conversations.forEach((messages, index) => {
      const session = db.sessions.createSession({
        id: `s-eval-${index}`,
        runtime: 'claude',
        workspaceId: workspace.id,
        permissionMode: 'ask',
        cwd: workspace.path,
      });
      for (const content of messages) db.messages.addMessage(session.id, 'user', content);
      captureRunMessages({
        store,
        session,
        workspace,
        messages: db.messages.listMessages(session.id),
        runId: `r-eval-${index}`,
        settings: db.workspaces.getMemorySettings(workspace.id),
      });
    });

    const worker = new MemoryWorker({
      store,
      resolveModel: async () => model(evalProvider()),
      batchSize: 50,
    });
    while (store.sources.countSources('pending', scope) > 0) {
      const result = await worker.runOnce();
      if (result.processed === 0) break;
    }

    const items = store.items.listItems(scope);
    expect(items).toHaveLength(10);
    expect(items.some((item) => item.content.includes('密码'))).toBe(false);
    expect(items.every((item) => store.items.itemEvidence(item.id).length > 0)).toBe(true);

    const policy: MemoryReadPolicy = {
      scopes: [{ scope, includePrivate: true }],
      profileMode: 'off',
      includesUser: false,
    };
    const brief = buildMemoryBrief(store, policy);
    expect(brief).not.toBeNull();
    expect(brief!.markdown.match(/#mem_/g)).toHaveLength(10);
    expect(brief!.markdown).not.toContain('密码');

    const target = items.find((item) => item.content === '住在上海')!;
    const corrected = store.items.updateItem(target.id, { content: '常住杭州' }, { confirm: true });
    expect(corrected).toMatchObject({ authority: 'user_confirmed', confidence: 1, content: '常住杭州' });
    const after = buildMemoryBrief(store, policy);
    expect(after!.markdown).toContain('常住杭州');
    expect(after!.markdown).not.toContain('住在上海');
    expect(after!.usedItemIds).toContain(target.id);
  });

  it('keeps pending sources in record-only mode and digests the backlog later', async () => {
    const { db, store, workspace } = setup();
    db.workspaces.putMemorySettings(workspace.id, { enabled: true, injectionEnabled: true, providerOverride: null });
    const scope = `workspace:${workspace.id}` as const;
    const session = db.sessions.createSession({
      id: 's-none',
      runtime: 'claude',
      workspaceId: workspace.id,
      permissionMode: 'ask',
      cwd: workspace.path,
    });
    db.messages.addMessage(session.id, 'user', '我上个月搬到上海了。');
    captureRunMessages({
      store,
      session,
      workspace,
      messages: db.messages.listMessages(session.id),
      runId: 'r-none',
      settings: db.workspaces.getMemorySettings(workspace.id),
    });

    const inactiveWorker = new MemoryWorker({ store, resolveModel: async () => null });
    const inactive = await inactiveWorker.runOnce();
    expect(inactive.inactive).toBe(true);
    expect(store.sources.countSources('pending', scope)).toBe(1);
    expect(store.items.listItems(scope)).toHaveLength(0);

    // A workspace with memory disabled must not be consolidated even if pending sources exist.
    let resolveCalled = false;
    const gatedWorker = new MemoryWorker({
      store,
      isScopeEnabled: () => false,
      resolveModel: async () => {
        resolveCalled = true;
        return model(evalProvider());
      },
    });
    await gatedWorker.runOnce();
    expect(resolveCalled).toBe(false);
    expect(store.sources.countSources('pending', scope)).toBe(1);

    const activeWorker = new MemoryWorker({
      store,
      resolveModel: async () => model(evalProvider()),
    });
    await activeWorker.runOnce();
    expect(store.sources.countSources('pending', scope)).toBe(0);
    expect(store.items.listItems(scope)).toHaveLength(1);
  });

  it('does not starve an enabled workspace when a disabled workspace fills the pending batchSize', async () => {
    const { db, store, workspace: disabledWs } = setup();
    const enabledWs = db.workspaces.createWorkspace({
      name: 'enabled-repo',
      path: tmpDir('enabled-repo'),
      isDefault: false,
    });
    const disabledScope = `workspace:${disabledWs.id}` as const;
    const enabledScope = `workspace:${enabledWs.id}` as const;

    // Seed 5 pending sources on the disabled workspace (exceeding batchSize=2) BEFORE the enabled one.
    for (let i = 1; i <= 5; i += 1) {
      store.sources.insertSource({
        scope: disabledScope,
        workspaceId: disabledWs.id,
        endId: null,
        kind: 'message',
        sourceTable: 'messages',
        sessionId: 's-disabled',
        runId: `r-d-${i}`,
        messageId: i,
        occurredAt: 1_700_000_000_000 + i,
        content: `我在青鸟科技上班 ${i}`,
      });
    }
    store.sources.insertSource({
      scope: enabledScope,
      workspaceId: enabledWs.id,
      endId: null,
      kind: 'message',
      sourceTable: 'messages',
      sessionId: 's-enabled',
      runId: 'r-e-1',
      messageId: 100,
      occurredAt: 1_700_000_000_100,
      content: '我上个月搬到上海了。',
    });

    const worker = new MemoryWorker({
      store,
      batchSize: 2,
      isScopeEnabled: (s) => s === enabledScope,
      resolveModel: async () => model(evalProvider()),
    });
    await worker.runOnce();

    expect(store.sources.countSources('pending', enabledScope)).toBe(0);
    expect(store.items.listItems(enabledScope)).toHaveLength(1);
    expect(store.sources.countSources('pending', disabledScope)).toBe(5);
    expect(store.items.listItems(disabledScope)).toHaveLength(0);
  });
});
