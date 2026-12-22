import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../src/app/context';
import { Db } from '../src/db/db';
import { buildMemoryBrief, rankItem, resolveSessionMemoryPrompt } from '../src/memory/brief';
import type { MemoryReadPolicy } from '../src/memory/read-policy';
import { MemoryStore } from '../src/memory/store/index';
import { memoryContext } from '../src/runs/memory-context';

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

describe('L1 Core Profile & Session-Frozen Snapshot', () => {
  it('includes both user_confirmed and derived items, grouped cleanly without duplicates', () => {
    const store = new MemoryStore(tmpDir('brief'));
    stores.push(store);

    store.items.upsertItem({
      scope: 'user',
      category: 'preference',
      topicKey: 'reply-style',
      content: '回复简洁直接，不要寒暄',
      authority: 'user_confirmed',
      shareClass: 'portable',
    });
    // Same topicKey in workspace scope should dedupe against the higher-ranked confirmed global item.
    store.items.upsertItem({
      scope: 'workspace:life-1',
      category: 'preference',
      topicKey: 'reply-style',
      content: '喜欢简短回答',
      authority: 'derived',
    });
    store.items.upsertItem({
      scope: 'workspace:life-1',
      category: 'identity',
      topicKey: 'residence',
      content: '现居上海',
      authority: 'derived',
    });

    const policy: MemoryReadPolicy = {
      scopes: [
        { scope: 'user', includePrivate: false },
        { scope: 'workspace:life-1', includePrivate: true },
      ],
      profileMode: 'portable',
      includesUser: true,
    };

    const brief = buildMemoryBrief(store, policy)!;
    expect(brief).not.toBeNull();
    expect(brief.usedItemIds).toHaveLength(2);
    expect(brief.markdown).toContain('### 全局个人画像');
    expect(brief.markdown).toContain('回复简洁直接，不要寒暄');
    expect(brief.markdown).not.toContain('喜欢简短回答');
    expect(brief.markdown).toContain('### 身份与背景');
    expect(brief.markdown).toContain('现居上海');
  });

  it('freezes the L1 prompt byte-for-byte within a session and refreshes on a new session', () => {
    const db = new Db(':memory:');
    dbs.push(db);
    const store = new MemoryStore(tmpDir('frozen'));
    stores.push(store);
    const { workspace } = db.workspaces.ensureLifeWorkspace(tmpDir('life'));
    db.workspaces.putMemorySettings(workspace.id, { enabled: true, injectionEnabled: true, providerOverride: null });
    const ctx = { db, memory: store } as unknown as AppContext;

    store.items.upsertItem({
      scope: `workspace:${workspace.id}`,
      category: 'identity',
      topicKey: 'residence',
      content: '现居上海',
      authority: 'derived',
    });

    const sessionA = db.sessions.createSession({
      id: 's-a',
      runtime: 'claude',
      workspaceId: workspace.id,
      permissionMode: 'ask',
      cwd: workspace.path,
    });

    const turn1 = memoryContext(ctx, sessionA, workspace)!;
    expect(turn1.prefix).toContain('现居上海');
    expect(turn1.claims).toBe(1);

    // Background worker distills a brand-new item while session A is active:
    store.items.upsertItem({
      scope: `workspace:${workspace.id}`,
      category: 'preference',
      topicKey: 'coffee',
      content: '每天喝冰美式',
      authority: 'derived',
    });

    // Turn 2 in session A stays 100% byte-identical (protecting prompt cache)!
    const turn2 = memoryContext(ctx, sessionA, workspace)!;
    expect(turn2.prefix).toBe(turn1.prefix);
    expect(turn2.prefix).not.toContain('每天喝冰美式');

    // Opening a new session B immediately picks up the newly distilled memory!
    const sessionB = db.sessions.createSession({
      id: 's-b',
      runtime: 'claude',
      workspaceId: workspace.id,
      permissionMode: 'ask',
      cwd: workspace.path,
    });
    const sessionBTurn1 = memoryContext(ctx, sessionB, workspace)!;
    expect(sessionBTurn1.prefix).toContain('现居上海');
    expect(sessionBTurn1.prefix).toContain('每天喝冰美式');
    expect(sessionBTurn1.claims).toBe(2);
  });

  it('trims whole items under a tight character budget while protecting recent items', () => {
    const store = new MemoryStore(tmpDir('budget'));
    stores.push(store);
    for (let i = 0; i < 12; i += 1) {
      store.items.upsertItem({
        scope: 'workspace:life-1',
        category: 'preference',
        topicKey: `pref-${i}`,
        content: `偏好条目编号 ${i}：这是一段用于测试预算裁剪的较长描述文本内容`,
        importance: 0.5,
      });
    }
    const policy: MemoryReadPolicy = {
      scopes: [{ scope: 'workspace:life-1', includePrivate: true }],
      profileMode: 'off',
      includesUser: false,
    };
    const brief = buildMemoryBrief(store, policy, { maxChars: 420 })!;
    expect(brief.truncated).toBe(true);
    expect(brief.charCount).toBeLessThanOrEqual(420);
    expect(brief.usedItemIds.length).toBeGreaterThan(0);

    const frozen = resolveSessionMemoryPrompt(store, 's-budget', policy);
    expect(frozen.content).toContain('长期记忆工具');
  });

  it('applies spaced-repetition decay using lastUsedAt, hitCount stability, and faster context decay', () => {
    const day = 86_400_000;
    const now = 1_800_000_000_000;
    const base = {
      id: 'id-1',
      scope: 'workspace:life-1' as const,
      endId: null,
      category: 'preference' as const,
      topicKey: 'topic',
      content: 'test',
      keywords: [],
      authority: 'derived' as const,
      shareClass: null,
      promotedFrom: null,
      confidence: 0.8,
      importance: 0.6,
      sensitivity: 'normal' as const,
      status: 'active' as const,
      hitCount: 0,
      lastUsedAt: null,
      createdAt: now - 30 * day,
      updatedAt: now - 30 * day,
    };

    const staleUnused = rankItem(base, now);
    const recalledRecently = rankItem({ ...base, hitCount: 1, lastUsedAt: now - 1 * day }, now);
    const recalledLongAgoHighHits = rankItem({ ...base, hitCount: 6, lastUsedAt: now - 25 * day }, now);
    const staleContext = rankItem({ ...base, category: 'context' }, now);
    const confirmedOld = rankItem({ ...base, authority: 'user_confirmed', updatedAt: now - 365 * day }, now);

    expect(recalledRecently).toBeGreaterThan(staleUnused);
    expect(recalledLongAgoHighHits).toBeGreaterThan(staleUnused);
    expect(staleUnused).toBeGreaterThan(staleContext);
    expect(confirmedOld).toBeGreaterThan(recalledRecently);
  });
});
