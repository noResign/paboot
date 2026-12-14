import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../src/app/context';
import { Db } from '../src/db/db';
import { recallQuery, shouldRecall } from '../src/memory/recall';
import { MemoryStore } from '../src/memory/store/index';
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `paboot-${name}-`));
  dirs.push(dir);
  return dir;
}

function setup() {
  const db = new Db(':memory:');
  dbs.push(db);
  const store = new MemoryStore(tmpDir('memory'));
  stores.push(store);
  const { workspace } = db.ends.ensureLifeWorkspace(tmpDir('life'));
  const session = db.sessions.createSession({
    id: 's-recall',
    runtime: 'claude',
    workspaceId: workspace.id,
    permissionMode: 'ask',
    cwd: workspace.path,
  });
  const ctx = { db, memory: store } as unknown as AppContext;
  return { db, store, workspace, session, ctx };
}

describe('recall triggers', () => {
  it('fires only on explicit memory cues', () => {
    expect(shouldRecall('上次我说过什么？')).toBe(true);
    expect(shouldRecall('你还记得上海那件事吗')).toBe(true);
    expect(shouldRecall('last time we discussed this')).toBe(true);
    expect(shouldRecall('帮我写个函数')).toBe(false);
  });

  it('builds CJK n-gram terms after stripping the cue', () => {
    const query = recallQuery('上次我说过上海那件事');
    expect(query.split(' ')).toContain('上海');
    expect(query).not.toContain('上次');
  });
});

describe('memory recall', () => {
  it('injects matching claims when the prompt refers to the past', () => {
    const { store, workspace, session, ctx } = setup();
    store.claims.insertClaim({
      scope: `workspace:${workspace.id}`,
      endId: null,
      predicate: 'lives_in',
      objectText: '上海',
      kind: 'fact',
      summary: '住在上海',
      confidence: 0.8,
      importance: 0.8,
    });

    const result = memoryRecall(
      ctx,
      session,
      workspace,
      '上次我说过上海那件事，后来怎么样了？',
    );
    expect(result).not.toBeNull();
    expect(result!.prefix).toContain('住在上海');
    expect(result!.hits).toBe(1);
  });

  it('recalls relevant history without an explicit cue', () => {
    const { store, workspace, session, ctx } = setup();
    store.claims.insertClaim({
      scope: `workspace:${workspace.id}`,
      endId: null,
      predicate: 'auth',
      objectText: 'JWT',
      kind: 'fact',
      summary: '登录页使用 JWT 鉴权',
      confidence: 0.8,
      importance: 0.8,
    });
    const result = memoryRecall(ctx, session, workspace, '登录页是怎么鉴权的？');
    expect(result?.prefix).toContain('登录页使用 JWT 鉴权');

    expect(memoryRecall(ctx, session, workspace, '帮我写个排序函数')).toBeNull();
  });

  it('recalls open loops on continue cues', () => {
    const { store, workspace, session, ctx } = setup();
    store.loops.upsertLoopCandidate({
      scope: `workspace:${workspace.id}`,
      endId: null,
      title: '补登录重构集成测试',
    });
    const result = memoryRecall(ctx, session, workspace, '继续');
    expect(result?.prefix).toContain('未完成');
    expect(result?.prefix).toContain('补登录重构集成测试');
  });

  it('falls back to recent cross-session context when a cue has nothing to search on', () => {
    const { store, workspace, session, ctx } = setup();
    store.observations.upsertSessionSummary({
      scope: `workspace:${workspace.id}`,
      endId: null,
      sessionId: 's-earlier',
      runId: null,
      request: '修复登录页报错',
      completed: '已修复并补了测试',
    });

    const result = memoryRecall(ctx, session, workspace, '接着上次那个弄吧');
    expect(result?.broadened).toBe(true);
    expect(result?.prefix).toContain('[最近]');
    expect(result?.prefix).toContain('修复登录页报错');
  });

  it('does not fall back to the current session own summary', () => {
    const { store, workspace, session, ctx } = setup();
    store.observations.upsertSessionSummary({
      scope: `workspace:${workspace.id}`,
      endId: null,
      sessionId: session.id,
      runId: null,
      request: '当前会话的旧事',
    });

    expect(memoryRecall(ctx, session, workspace, '接着上次那个弄吧')).toBeNull();
  });

  it('does not recall a claim the operator marked wrong', () => {
    const { store, workspace, session, ctx } = setup();
    const claim = store.claims.insertClaim({
      scope: `workspace:${workspace.id}`,
      endId: null,
      predicate: 'auth',
      objectText: 'JWT',
      kind: 'fact',
      summary: '登录页使用 JWT 鉴权',
      confidence: 0.8,
      importance: 0.8,
    });
    expect(memoryRecall(ctx, session, workspace, '登录页是怎么鉴权的？')).not.toBeNull();

    store.claims.addFeedback({ targetType: 'claim', targetId: claim.id, action: 'wrong' });
    expect(memoryRecall(ctx, session, workspace, '登录页是怎么鉴权的？')).toBeNull();
  });

  it('still recalls a claim marked stale (down-weighted, not dropped)', () => {
    const { store, workspace, session, ctx } = setup();
    const claim = store.claims.insertClaim({
      scope: `workspace:${workspace.id}`,
      endId: null,
      predicate: 'auth',
      objectText: 'JWT',
      kind: 'fact',
      summary: '登录页使用 JWT 鉴权',
      confidence: 0.8,
      importance: 0.8,
    });
    store.claims.addFeedback({ targetType: 'claim', targetId: claim.id, action: 'stale' });
    expect(memoryRecall(ctx, session, workspace, '登录页是怎么鉴权的？')).not.toBeNull();
  });

  it('does not recall a claim distilled out of the current session', () => {
    const { store, workspace, session, ctx } = setup();
    // Evidence comes from the same session that is asking.
    const src = store.sources.insertSource({
      scope: `workspace:${workspace.id}`,
      workspaceId: workspace.id,
      endId: null,
      kind: 'message',
      sourceTable: 'messages',
      sessionId: session.id,
      runId: 'r-now',
      messageId: 1,
      occurredAt: Date.now(),
      content: '登录页使用 JWT 鉴权',
    });
    store.claims.insertClaim(
      {
        scope: `workspace:${workspace.id}`,
        endId: null,
        predicate: 'auth',
        objectText: 'JWT',
        kind: 'fact',
        summary: '登录页使用 JWT 鉴权',
        confidence: 0.8,
        importance: 0.8,
      },
      [{ sourceId: src.source.id, quote: '登录页使用 JWT 鉴权' }],
    );
    expect(memoryRecall(ctx, session, workspace, '登录页是怎么鉴权的？')).toBeNull();
  });

  it('does not recall without a cue or when injection is disabled', () => {
    const { db, store, workspace, session, ctx } = setup();
    store.claims.insertClaim({
      scope: `workspace:${workspace.id}`,
      endId: null,
      predicate: 'lives_in',
      objectText: '上海',
      kind: 'fact',
      summary: '住在上海',
      confidence: 0.8,
      importance: 0.8,
    });
    expect(memoryRecall(ctx, session, workspace, '今天晚饭吃什么')).toBeNull();

    db.workspaces.putMemorySettings(workspace.id, {
      enabled: true,
      injectionEnabled: false,
      providerOverride: null,
    });
    expect(
      memoryRecall(ctx, session, workspace, '上次我说过上海那件事'),
    ).toBeNull();
  });

  it('respects scope isolation and never recalls secret claims', () => {
    const { db, store, workspace, session, ctx } = setup();
    const dev = db.workspaces.seedDefaultWorkspace(tmpDir('repo'), 'ask', 'flag')!;
    db.workspaces.putMemorySettings(dev.id, { enabled: true, injectionEnabled: true, providerOverride: null });
    store.claims.insertClaim({
      scope: `workspace:${dev.id}`,
      endId: null,
      predicate: 'uses_framework',
      objectText: '上海',
      kind: 'fact',
      summary: '项目在上海',
      confidence: 0.8,
      importance: 0.8,
    });
    store.claims.insertClaim({
      scope: `workspace:${workspace.id}`,
      endId: null,
      predicate: 'secret_note',
      objectText: '上海',
      kind: 'fact',
      summary: '上海暗号',
      sensitivity: 'secret',
      confidence: 1,
      importance: 1,
    });

    const result = memoryRecall(ctx, session, workspace, '上次说过上海的事');
    expect(result).toBeNull();
  });

  it('recalls for builtin sessions but never for command sessions', () => {
    const { store, workspace, ctx, db } = setup();
    store.claims.insertClaim({
      scope: `workspace:${workspace.id}`,
      endId: null,
      predicate: 'lives_in',
      objectText: '上海',
      kind: 'fact',
      summary: '住在上海',
      confidence: 0.8,
      importance: 0.8,
    });
    const builtinSession = db.sessions.createSession({
      id: 's-builtin-recall',
      runtime: 'builtin',
      workspaceId: workspace.id,
      permissionMode: 'ask',
      cwd: workspace.path,
    });
    const recalled = memoryRecall(ctx, builtinSession, workspace, '上次我说过上海那件事');
    expect(recalled?.prefix).toContain('住在上海');

    const commandSession = {
      runtime: 'command',
      memory_mode: 'normal',
      purpose: null,
    } as never;
    expect(memoryRecall(ctx as AppContext, commandSession, workspace, '上次')).toBeNull();
  });
});
