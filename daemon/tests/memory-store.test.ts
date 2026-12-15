import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { MEMORY_SCHEMA_VERSION } from '../src/memory/schema';
import { MemoryStore } from '../src/memory/store/index';

const stores: MemoryStore[] = [];
const dirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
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
});
