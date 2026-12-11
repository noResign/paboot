import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryStore } from '../src/memory/store/index';
import type { CreateClaimInput } from '../src/memory/types';

const stores: MemoryStore[] = [];
const dirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function openStore(): MemoryStore {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paboot-memory-consistency-'));
  dirs.push(dir);
  const store = new MemoryStore(dir);
  stores.push(store);
  return store;
}

const SCOPE = 'workspace:life-1' as const;

function claim(overrides: Partial<CreateClaimInput>): CreateClaimInput {
  return {
    scope: SCOPE,
    endId: null,
    predicate: 'lives_in',
    objectText: '上海',
    kind: 'fact',
    summary: '住在上海',
    confidence: 0.8,
    importance: 0.8,
    ...overrides,
  };
}

describe('claim consistency (M2.1)', () => {
  it('merges an exact object even without a dedup key and reinforces once per day', () => {
    const store = openStore();
    const first = store.claims.insertClaim(claim({}), [{ sourceId: 's1', quote: '我住在上海' }]);
    const second = store.claims.insertClaim(claim({}), [{ sourceId: 's2', quote: '我在上海' }]);
    expect(second.id).toBe(first.id);
    expect(store.claims.listClaims(SCOPE)).toHaveLength(1);
    expect(store.claims.claimEvidence(first.id)).toHaveLength(2);

    const reinforced = store.claims.reinforceClaim(first.id)!;
    expect(reinforced.reinforcementDates).toHaveLength(1);
    expect(store.claims.reinforceClaim(first.id)!.reinforcementDates).toHaveLength(1);
    expect(reinforced.confidence).toBe(first.confidence);
  });

  it('supersedes an older functional value with a newer validFrom', () => {
    const store = openStore();
    const old = store.claims.insertClaim(
      claim({ objectText: '上海', summary: '住在上海', validFrom: Date.UTC(2026, 8, 1) }),
    );
    const next = store.claims.insertClaim(
      claim({ objectText: '杭州', summary: '住在杭州', validFrom: Date.UTC(2026, 9, 1) }),
    );

    const reloaded = store.claims.getClaim(old.id)!;
    expect(reloaded.status).toBe('superseded');
    expect(reloaded.supersededBy).toBe(next.id);
    expect(reloaded.validTo).toBe(Date.UTC(2026, 9, 1));
    expect(store.claims.getClaim(next.id)?.status).toBe('active');
  });

  it('never supersedes a user-confirmed claim automatically', () => {
    const store = openStore();
    const confirmed = store.claims.insertClaim(claim({ objectText: '上海', summary: '住在上海' }));
    store.claims.correctClaim(confirmed.id, { objectText: '上海', summary: '我确认住在上海' });
    const incoming = store.claims.insertClaim(claim({ objectText: '杭州', summary: '住在杭州' }));

    expect(store.claims.getClaim(confirmed.id)?.status).toBe('active');
    expect(store.claims.getClaim(incoming.id)?.status).toBe('disputed');
  });

  it('leaves multi-valued preferences active', () => {
    const store = openStore();
    const first = store.claims.insertClaim(
      claim({ predicate: 'likes', objectText: '香菜', summary: '喜欢香菜' }),
    );
    const second = store.claims.insertClaim(
      claim({ predicate: 'likes', objectText: '火锅', summary: '喜欢火锅' }),
    );
    expect(store.claims.getClaim(first.id)?.status).toBe('active');
    expect(store.claims.getClaim(second.id)?.status).toBe('active');
  });

  it('records Tier-1 approximate duplicates as pending candidates only', () => {
    const store = openStore();
    for (let index = 0; index < 20; index += 1) {
      store.claims.insertClaim(
        claim({
          predicate: `filler_${index}`,
          objectText: `填充分子 ${index}`,
          summary: `无关记录 ${index}`,
        }),
      );
    }
    const first = store.claims.insertClaim(
      claim({
        predicate: 'likes',
        objectText: '手冲咖啡',
        summary: '喜欢手冲咖啡',
      }),
    );
    // A different object (so Tier-0 does not merge) but very similar wording.
    store.claims.insertClaim(
      claim({
        predicate: 'likes',
        objectText: '手冲黑咖啡',
        summary: '喜欢手冲咖啡',
      }),
    );

    const candidates = store.claims.listClaimDuplicates(SCOPE);
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates[0]?.duplicateOf).toBe(first.id);
    expect(store.claims.listClaims(SCOPE).filter((row) => row.status === 'active').length)
      .toBeGreaterThan(1);
  });

  it('merges an accepted Tier-1 candidate and archives the duplicate', () => {
    const store = openStore();
    for (let index = 0; index < 20; index += 1) {
      store.claims.insertClaim(
        claim({
          predicate: `filler_${index}`,
          objectText: `填充 ${index}`,
          summary: `无关记录 ${index}`,
        }),
      );
    }
    const target = store.claims.insertClaim(
      claim({
        predicate: 'likes',
        objectText: '手冲咖啡',
        summary: '喜欢手冲咖啡',
      }),
    );
    const source = store.claims.insertClaim(
      claim({
        predicate: 'likes',
        objectText: '手冲黑咖啡',
        summary: '喜欢手冲咖啡',
      }),
    );
    const candidate = store.claims.listClaimDuplicates(SCOPE)[0]!;
    expect(candidate).toBeTruthy();
    const merged = store.claims.mergeClaimDuplicate(candidate.id, 'test')!;
    expect(merged.id).toBe(target.id);
    expect(store.claims.getClaim(source.id)).toMatchObject({
      status: 'archived',
      supersededBy: target.id,
    });
    expect(store.claims.getClaimDuplicate(candidate.id)?.status).toBe('merged');
  });

  it('vetoes a Tier-1 candidate over a rare identifier token', () => {
    const store = openStore();
    for (let index = 0; index < 20; index += 1) {
      store.claims.insertClaim(
        claim({
          predicate: `filler_${index}`,
          objectText: `填充分子 ${index}`,
          summary: `无关记录 ${index}`,
        }),
      );
    }
    store.claims.insertClaim(
      claim({ predicate: 'project_note', objectText: 'ffmpeg-7.1', summary: '使用 ffmpeg-7.1 构建' }),
    );
    store.claims.insertClaim(
      claim({ predicate: 'project_note', objectText: 'ffmpeg-6.1', summary: '使用 ffmpeg-7.1 构建' }),
    );
    expect(store.claims.listClaimDuplicates(SCOPE)).toHaveLength(0);
  });

  it('marks equal-time, similar-confidence contradictions disputed', () => {
    const store = openStore();
    const when = Date.UTC(2026, 9, 1);
    const a = store.claims.insertClaim(claim({ objectText: '上海', summary: '住在上海', validFrom: when }));
    const b = store.claims.insertClaim(claim({ objectText: '杭州', summary: '住在杭州', validFrom: when }));
    expect(store.claims.getClaim(a.id)?.status).toBe('disputed');
    expect(store.claims.getClaim(b.id)?.status).toBe('disputed');
  });
});
