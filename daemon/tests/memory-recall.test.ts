import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../src/app/context';
import { Db } from '../src/db/db';
import { recallQuery, shouldRecall } from '../src/memory/recall';
import { MemoryStore } from '../src/memory/store/index';
import { memoryContext } from '../src/runs/memory-context';
import { memoryRecall } from '../src/runs/memory-recall';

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

function setup() {
  const db = new Db(':memory:');
  dbs.push(db);
  const store = new MemoryStore(tmpDir('recall'));
  stores.push(store);
  const { workspace } = db.workspaces.ensureLifeWorkspace(tmpDir('life'));
  db.workspaces.putMemorySettings(workspace.id, { enabled: true, injectionEnabled: true, providerOverride: null });
  const ctx = { db, memory: store } as unknown as AppContext;
  return { db, store, workspace, ctx };
}

describe('Memory v2 per-turn recall & handoff continuation', () => {
  it('retains tail keywords in long Chinese sentences without early 16-term truncation', () => {
    expect(shouldRecall('接着上次那个弄')).toBe(true);
    const query = recallQuery('今天天气真不错我们周末打算出去散步顺便看看哪家宠物医院可以给柯基打疫苗');
    expect(query).toContain('柯基');
    expect(query).toContain('疫苗');
  });

  it('recalls items via keyword aliases for both builtin and external runtimes, excluding frozen L1 items', () => {
    const { db, store, workspace, ctx } = setup();
    const frozenItem = store.items.upsertItem({
      scope: `workspace:${workspace.id}`,
      category: 'identity',
      topicKey: 'residence',
      content: '现居上海',
      keywords: ['上海'],
    })!;

    const session = db.sessions.createSession({
      id: 's-recall',
      runtime: 'claude',
      workspaceId: workspace.id,
      permissionMode: 'ask',
      cwd: workspace.path,
    });
    // Freeze session L1 snapshot containing `frozenItem`.
    memoryContext(ctx, session, workspace);

    // Later another session adds a pet memory with keyword aliases:
    store.items.upsertItem({
      scope: `workspace:${workspace.id}`,
      category: 'relationship',
      topicKey: 'pet-dog',
      content: '养了一只叫旺财的威尔士短腿犬',
      keywords: ['柯基', '宠物狗'],
    });

    // `frozenItem` is dropped (`in_frozen_profile`), while the new `柯基` item is recalled!
    const recalled = memoryRecall(ctx, session, workspace, '上海哪里适合带柯基去草坪玩？')!;
    expect(recalled).not.toBeNull();
    expect(recalled.prefix).toContain('旺财');
    expect(recalled.prefix).not.toContain('现居上海');
    expect(recalled.dropped.some((d) => d.refId === frozenItem.id && d.reason === 'in_frozen_profile')).toBe(true);

    // Builtin sessions also receive per-turn recall:
    const builtinSession = db.sessions.createSession({
      id: 's-builtin',
      runtime: 'builtin',
      workspaceId: workspace.id,
      permissionMode: 'ask',
      cwd: workspace.path,
    });
    const builtinRecall = memoryRecall(ctx, builtinSession, workspace, '带柯基出门要注意什么？');
    expect(builtinRecall).not.toBeNull();
    expect(builtinRecall!.prefix).toContain('旺财');
  });

  it('injects cross-session episode handoff when the user asks to continue previous work', () => {
    const { db, store, workspace, ctx } = setup();
    store.episodes.upsertEpisode({
      scope: `workspace:${workspace.id}`,
      sessionId: 's-prev',
      title: '准备东京旅行攻略',
      summary: '确定了机票和浅草酒店',
      handoff: '还剩箱根温泉旅馆没有预订',
    });

    const nextSession = db.sessions.createSession({
      id: 's-next',
      runtime: 'builtin',
      workspaceId: workspace.id,
      permissionMode: 'ask',
      cwd: workspace.path,
    });
    const recalled = memoryRecall(ctx, nextSession, workspace, '接着上次那个继续弄')!;
    expect(recalled).not.toBeNull();
    expect(recalled.prefix).toContain('[上次衔接]');
    expect(recalled.prefix).toContain('还剩箱根温泉旅馆没有预订');
  });
});
