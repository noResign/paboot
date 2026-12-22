import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { Db } from '../src/db/db';
import { captureRunMessages } from '../src/memory/ingest';
import { MEMORY_SCHEMA_VERSION } from '../src/memory/schema';
import { MemoryStore } from '../src/memory/store/index';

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

describe('MemoryStore v2', () => {
  it('initializes schema v2 and drops legacy v1 tables cleanly on upgrade', () => {
    const dir = tmpDir('mem-upgrade');
    const memDir = path.join(dir, 'memory');
    fs.mkdirSync(memDir, { recursive: true });
    const legacy = new DatabaseSync(path.join(memDir, 'memory.db'));
    legacy.exec(`
      CREATE TABLE mem_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO mem_state (key, value) VALUES ('schema_version', '1');
      CREATE TABLE mem_claims (id TEXT PRIMARY KEY, summary TEXT);
      INSERT INTO mem_claims (id, summary) VALUES ('c1', 'legacy claim');
    `);
    legacy.close();

    const store = new MemoryStore(dir);
    stores.push(store);
    expect(store.schemaVersion()).toBe(MEMORY_SCHEMA_VERSION);

    const hasLegacyClaims = store.sql
      .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'mem_claims'`)
      .get();
    expect(hasLegacyClaims).toBeUndefined();
    expect(store.items.listItems('workspace:life-1')).toEqual([]);
  });

  it('upserts items by (scope, category, topicKey) and protects user_confirmed items', () => {
    const store = new MemoryStore(tmpDir('mem-items'));
    stores.push(store);
    const s1 = store.sources.insertSource({
      scope: 'workspace:life-1',
      kind: 'message',
      occurredAt: 1000,
      content: '我住在上海',
    }).source;
    const s2 = store.sources.insertSource({
      scope: 'workspace:life-1',
      kind: 'message',
      occurredAt: 2000,
      content: '我现在搬到杭州了',
    }).source;

    const first = store.items.upsertItem(
      {
        scope: 'workspace:life-1',
        category: 'identity',
        topicKey: 'residence',
        content: '现居上海',
        keywords: ['上海'],
      },
      [{ sourceId: s1.id, quote: '我住在上海' }],
    )!;
    expect(first.authority).toBe('derived');

    const updated = store.items.upsertItem(
      {
        scope: 'workspace:life-1',
        category: 'identity',
        topicKey: 'residence',
        content: '现居杭州',
        keywords: ['杭州'],
      },
      [{ sourceId: s2.id, quote: '我现在搬到杭州了' }],
    )!;
    expect(updated.id).toBe(first.id);
    expect(updated.content).toBe('现居杭州');
    expect(updated.keywords).toEqual(['上海', '杭州']);
    expect(store.items.listItems('workspace:life-1')).toHaveLength(1);
    expect(store.items.itemEvidence(updated.id)).toHaveLength(2);

    // Operator confirmation locks the wording against later derived extraction.
    store.items.updateItem(updated.id, { content: '常住杭州滨江' }, { confirm: true });
    const afterDerived = store.items.upsertItem({
      scope: 'workspace:life-1',
      category: 'identity',
      topicKey: 'residence',
      content: '现居北京',
      keywords: ['北京'],
      authority: 'derived',
    })!;
    expect(afterDerived.content).toBe('常住杭州滨江');
    expect(afterDerived.authority).toBe('user_confirmed');
    expect(afterDerived.keywords).toContain('北京');
  });

  it('archives forgotten items and tombstones both topicKey and message evidence', () => {
    const store = new MemoryStore(tmpDir('mem-forget'));
    stores.push(store);
    const source = store.sources.insertSource({
      scope: 'workspace:life-1',
      kind: 'message',
      occurredAt: 1000,
      content: '我不吃香菜',
    }).source;
    const item = store.items.upsertItem(
      {
        scope: 'workspace:life-1',
        category: 'preference',
        topicKey: 'diet-coriander',
        content: '不吃香菜',
      },
      [{ sourceId: source.id, quote: '我不吃香菜' }],
    )!;

    expect(store.items.forgetItem(item.id)).toBe(true);
    expect(store.items.listItems('workspace:life-1')).toEqual([]);
    expect(store.sources.hasTombstone('workspace:life-1', null, source.contentHash)).toBe(true);
    expect(store.sources.hasTopicTombstone('workspace:life-1', 'diet-coriander')).toBe(true);

    // Background derived extraction cannot resurrect a tombstoned topic.
    const resurrected = store.items.upsertItem({
      scope: 'workspace:life-1',
      category: 'preference',
      topicKey: 'diet-coriander',
      content: '不吃香菜',
      authority: 'derived',
    });
    expect(resurrected).toBeNull();

    // Explicit user_confirmed creation clears the topic tombstone.
    const confirmed = store.items.upsertItem({
      scope: 'workspace:life-1',
      category: 'preference',
      topicKey: 'diet-coriander',
      content: '少放香菜即可',
      authority: 'user_confirmed',
    });
    expect(confirmed?.content).toBe('少放香菜即可');
  });

  it('aggregates one episode per session and unions touched files across turns', () => {
    const store = new MemoryStore(tmpDir('mem-episodes'));
    stores.push(store);
    const ep1 = store.episodes.upsertEpisode({
      scope: 'workspace:dev-1',
      sessionId: 's-1',
      lastRunId: 'r-1',
      title: '重构记忆模块',
      summary: '完成 schema v2',
      filesRead: ['src/a.ts'],
      filesModified: ['src/b.ts'],
    });
    const ep2 = store.episodes.upsertEpisode({
      scope: 'workspace:dev-1',
      sessionId: 's-1',
      lastRunId: 'r-2',
      title: '重构记忆模块',
      summary: '完成路由适配',
      handoff: '待补桌面端测试',
      filesRead: ['src/c.ts'],
      filesModified: ['src/b.ts', 'src/d.ts'],
    });

    expect(ep2.id).toBe(ep1.id);
    expect(store.episodes.listEpisodes('workspace:dev-1')).toHaveLength(1);
    expect(ep2.filesRead).toEqual(['src/a.ts', 'src/c.ts']);
    expect(ep2.filesModified).toEqual(['src/b.ts', 'src/d.ts']);
    expect(ep2.handoff).toBe('待补桌面端测试');
  });

  it('prunes stale derived workspace items without tombstones while protecting confirmed and user-scope items', () => {
    const store = new MemoryStore(tmpDir('mem-decay'));
    stores.push(store);
    const day = 86_400_000;
    const now = 1_800_000_000_000;

    const staleUnused = store.items.upsertItem({
      scope: 'workspace:dev-1',
      category: 'gotcha',
      topicKey: 'old-unused',
      content: '过时的自动提炼踩坑',
    })!;
    const staleContext = store.items.upsertItem({
      scope: 'workspace:life-1',
      category: 'context',
      topicKey: 'old-context',
      content: '两周前的临时计划',
    })!;
    const freshUnused = store.items.upsertItem({
      scope: 'workspace:dev-1',
      category: 'gotcha',
      topicKey: 'fresh-unused',
      content: '刚提炼的踩坑',
    })!;
    const activeRecalled = store.items.upsertItem({
      scope: 'workspace:dev-1',
      category: 'convention',
      topicKey: 'used-recently',
      content: '经常命中的约定',
    })!;
    const dormantRecalled = store.items.upsertItem({
      scope: 'workspace:dev-1',
      category: 'convention',
      topicKey: 'used-long-ago',
      content: '百天未用的旧约定',
    })!;
    const confirmedOld = store.items.upsertItem({
      scope: 'workspace:dev-1',
      category: 'convention',
      topicKey: 'confirmed-rule',
      content: '用户确认的红线',
      authority: 'user_confirmed',
    })!;
    const globalUser = store.items.upsertItem({
      scope: 'user',
      category: 'preference',
      topicKey: 'global-style',
      content: '全局偏好',
      authority: 'derived',
      shareClass: 'portable',
    })!;

    store.sql.prepare(`UPDATE mem_items SET updated_at = ? WHERE id = ?`).run(now - 35 * day, staleUnused.id);
    store.sql.prepare(`UPDATE mem_items SET updated_at = ? WHERE id = ?`).run(now - 16 * day, staleContext.id);
    store.sql.prepare(`UPDATE mem_items SET updated_at = ? WHERE id = ?`).run(now - 10 * day, freshUnused.id);
    store.sql
      .prepare(`UPDATE mem_items SET updated_at = ?, hit_count = 3, last_used_at = ? WHERE id = ?`)
      .run(now - 100 * day, now - 5 * day, activeRecalled.id);
    store.sql
      .prepare(`UPDATE mem_items SET updated_at = ?, hit_count = 2, last_used_at = ? WHERE id = ?`)
      .run(now - 120 * day, now - 95 * day, dormantRecalled.id);
    store.sql.prepare(`UPDATE mem_items SET updated_at = ? WHERE id = ?`).run(now - 200 * day, confirmedOld.id);
    store.sql.prepare(`UPDATE mem_items SET updated_at = ? WHERE id = ?`).run(now - 200 * day, globalUser.id);

    const archived = store.items.pruneStaleDerivedItems({ now });
    expect(archived).toBe(3);

    expect(store.items.getItem(staleUnused.id)?.status).toBe('archived');
    expect(store.items.getItem(staleContext.id)?.status).toBe('archived');
    expect(store.items.getItem(dormantRecalled.id)?.status).toBe('archived');

    expect(store.items.getItem(freshUnused.id)?.status).toBe('active');
    expect(store.items.getItem(activeRecalled.id)?.status).toBe('active');
    expect(store.items.getItem(confirmedOld.id)?.status).toBe('active');
    expect(store.items.getItem(globalUser.id)?.status).toBe('active');

    // Decay archival does not create topic tombstones, so re-learning later is allowed.
    expect(store.sources.hasTopicTombstone('workspace:dev-1', 'old-unused')).toBe(false);
    const relearned = store.items.upsertItem({
      scope: 'workspace:dev-1',
      category: 'gotcha',
      topicKey: 'old-unused',
      content: '重新提炼的踩坑',
      authority: 'derived',
    });
    expect(relearned?.status).toBe('active');
  });

  it('physically purges expired archived items, unreferenced sources, ops, and snapshots without re-capture', () => {
    const db = new Db(':memory:');
    dbs.push(db);
    const store = new MemoryStore(tmpDir('mem-gc'));
    stores.push(store);
    const { workspace } = db.workspaces.ensureLifeWorkspace(tmpDir('life-gc'));
    db.workspaces.putMemorySettings(workspace.id, { enabled: true, injectionEnabled: true, providerOverride: null });
    const scope = `workspace:${workspace.id}` as const;
    const session = db.sessions.createSession({
      id: 's-gc',
      runtime: 'claude',
      workspaceId: workspace.id,
      permissionMode: 'ask',
      cwd: workspace.path,
    });
    const day = 86_400_000;
    const now = 1_900_000_000_000;

    const m1 = db.messages.addMessage(session.id, 'user', '这是一条早期的可清理消息内容alpha')!;
    const m2 = db.messages.addMessage(session.id, 'user', '这是一条被活跃记忆引用的消息内容beta')!;
    const m3 = db.messages.addMessage(session.id, 'user', '这是一条最近的消息内容gamma')!;
    captureRunMessages({
      store,
      session,
      workspace,
      messages: db.messages.listMessages(session.id),
      runId: 'r-gc-1',
      settings: db.workspaces.getMemorySettings(workspace.id),
    });

    const allSources = store.sources.listSources(scope);
    expect(allSources).toHaveLength(3);
    const src1 = allSources.find((s) => s.messageId === m1)!;
    const src2 = allSources.find((s) => s.messageId === m2)!;
    const src3 = allSources.find((s) => s.messageId === m3)!;
    store.sources.setSourceStatus(src1.id, 'extracted');
    store.sources.setSourceStatus(src2.id, 'extracted');
    store.sources.setSourceStatus(src3.id, 'extracted');

    // Old forgotten item (>30d) referencing src1, plus recent forgotten item (<30d), plus active item referencing src2.
    const oldArchived = store.items.upsertItem(
      { scope, category: 'preference', topicKey: 'old-forgotten', content: '旧遗忘记忆' },
      [{ sourceId: src1.id, quote: '可清理消息内容alpha' }],
    )!;
    store.items.forgetItem(oldArchived.id, 'operator_forget');
    store.sql.prepare(`UPDATE mem_items SET updated_at = ? WHERE id = ?`).run(now - 45 * day, oldArchived.id);

    const recentArchived = store.items.upsertItem({
      scope,
      category: 'preference',
      topicKey: 'recent-forgotten',
      content: '刚遗忘记忆',
    })!;
    store.items.forgetItem(recentArchived.id, 'operator_forget');
    store.sql.prepare(`UPDATE mem_items SET updated_at = ? WHERE id = ?`).run(now - 5 * day, recentArchived.id);

    const activeItem = store.items.upsertItem(
      { scope, category: 'identity', topicKey: 'active-keep', content: '需要保留的活跃记忆' },
      [{ sourceId: src2.id, quote: '被活跃记忆引用的消息内容beta' }],
    )!;

    // Age src1 and src2 past 90d, keep src3 fresh.
    store.sql.prepare(`UPDATE mem_sources SET created_at = ? WHERE id IN (?, ?)`).run(now - 100 * day, src1.id, src2.id);
    store.sql.prepare(`UPDATE mem_sources SET created_at = ? WHERE id = ?`).run(now - 10 * day, src3.id);

    // Seed old & recent ops and snapshots.
    store.sql.prepare(`UPDATE mem_ops SET created_at = ?`).run(now - 120 * day);
    store.items.saveSessionSnapshot({
      sessionId: 's-old-snap',
      scope,
      markdown: 'old',
      itemIds: [],
      truncated: false,
      createdAt: now - 100 * day,
    });
    store.items.saveSessionSnapshot({
      sessionId: 's-fresh-snap',
      scope,
      markdown: 'fresh',
      itemIds: [],
      truncated: false,
      createdAt: now - 5 * day,
    });

    const result = store.purgeExpiredStorage({ now, vacuum: true });
    expect(result.archivedItems).toBe(1);
    expect(result.sources).toBe(1);
    expect(result.ops).toBeGreaterThan(0);
    expect(result.snapshots).toBe(1);
    expect(result.vacuumed).toBe(true);

    // Old archived item and its unreferenced source (and FTS row) are physically gone; tombstones stay.
    expect(store.items.getItem(oldArchived.id)).toBeUndefined();
    expect(store.sources.getSource(src1.id)).toBeUndefined();
    expect(store.search.searchMemory({ scopes: [scope], query: '可清理消息内容alpha' })).toEqual([]);
    expect(store.sources.hasTopicTombstone(scope, 'old-forgotten')).toBe(true);

    // Recent archived item, active item, active-referenced old source, and fresh source are preserved.
    expect(store.items.getItem(recentArchived.id)?.status).toBe('archived');
    expect(store.items.getItem(activeItem.id)?.status).toBe('active');
    expect(store.sources.getSource(src2.id)).toBeDefined();
    expect(store.sources.getSource(src3.id)).toBeDefined();
    expect(store.items.getSessionSnapshot('s-old-snap')).toBeUndefined();
    expect(store.items.getSessionSnapshot('s-fresh-snap')).toBeDefined();

    // Watermark prevents re-capturing purged m1 while allowing new m4 to be captured.
    expect(store.sources.purgedMessageWatermark(scope, session.id)).toBe(m1);
    db.messages.addMessage(session.id, 'user', '这是一条全新的消息delta');
    const recaptured = captureRunMessages({
      store,
      session,
      workspace,
      messages: db.messages.listMessages(session.id),
      runId: 'r-gc-2',
      settings: db.workspaces.getMemorySettings(workspace.id),
    });
    expect(recaptured).toBe(1);
    expect(store.sources.listSources(scope).some((s) => s.messageId === m1)).toBe(false);
  });
});
