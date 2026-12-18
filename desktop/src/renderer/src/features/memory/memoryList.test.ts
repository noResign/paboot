import { describe, expect, it } from 'vitest';
import {
  buildCategoryChips,
  compareMemoryItems,
  filterMemoryEpisodes,
  filterMemoryItems,
} from './memoryList';
import type { MemoryEpisodeDto, MemoryItemDto } from '../../../../shared/contract';

function makeItem(overrides: Partial<MemoryItemDto> & { id: string }): MemoryItemDto {
  return {
    scope: 'workspace:w1',
    scopeLabel: '当前项目',
    endId: null,
    category: 'convention',
    topicKey: overrides.id,
    content: `content-${overrides.id}`,
    keywords: [],
    authority: 'derived',
    status: 'active',
    sensitivity: 'normal',
    shareClass: null,
    confidence: 0.8,
    importance: 0.5,
    hitCount: 0,
    lastUsedAt: null,
    createdAt: 1000,
    updatedAt: 1000,
    evidence: [],
    ...overrides,
  };
}

function makeEpisode(overrides: Partial<MemoryEpisodeDto> & { id: string }): MemoryEpisodeDto {
  return {
    scope: 'workspace:w1',
    scopeLabel: '当前项目',
    endId: null,
    sessionId: 's1',
    lastRunId: null,
    title: `title-${overrides.id}`,
    summary: '',
    handoff: '',
    outcomes: [],
    filesRead: [],
    filesModified: [],
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

describe('compareMemoryItems and filterMemoryItems', () => {
  it('sorts purely by updatedAt descending regardless of user_confirmed authority', () => {
    const confirmedOld = makeItem({
      id: 'old-confirmed',
      authority: 'user_confirmed',
      updatedAt: 1000,
      importance: 1,
    });
    const derivedNew = makeItem({
      id: 'new-derived',
      authority: 'derived',
      updatedAt: 5000,
      importance: 0.2,
    });
    const sorted = [confirmedOld, derivedNew].sort(compareMemoryItems);
    expect(sorted.map((item) => item.id)).toEqual(['new-derived', 'old-confirmed']);
  });

  it('filters by content, topicKey, keywords, quotes, and category label', () => {
    const items = [
      makeItem({ id: 'a', category: 'gotcha', content: 'avoid deadlock', updatedAt: 2000 }),
      makeItem({ id: 'b', category: 'convention', keywords: ['sqlite'], updatedAt: 3000 }),
      makeItem({
        id: 'c',
        category: 'workflow',
        evidence: [{ sourceId: 's1', quote: 'run pnpm test first' }],
        updatedAt: 1000,
      }),
    ];
    expect(filterMemoryItems(items, '踩坑').map((i) => i.id)).toEqual(['a']);
    expect(filterMemoryItems(items, 'SQLITE').map((i) => i.id)).toEqual(['b']);
    expect(filterMemoryItems(items, 'pnpm test').map((i) => i.id)).toEqual(['c']);
    expect(filterMemoryItems(items, '').map((i) => i.id)).toEqual(['b', 'a', 'c']);
  });
});

describe('buildCategoryChips', () => {
  it('orders family categories first, includes counts, and keeps active empty chip visible', () => {
    const items = [
      makeItem({ id: '1', category: 'architecture' }),
      makeItem({ id: '2', category: 'architecture' }),
      makeItem({ id: '3', category: 'preference' }),
    ];

    const chips = buildCategoryChips(items, false, 'gotcha');
    expect(chips).toEqual([
      { id: 'all', label: '全部', count: 3 },
      { id: 'architecture', label: '架构决策', count: 2 },
      { id: 'gotcha', label: '踩坑备忘', count: 0 },
      { id: 'preference', label: '偏好与习惯', count: 1 },
    ]);
  });
});

describe('filterMemoryEpisodes', () => {
  it('filters episodes by title, handoff, outcomes, and files, sorted by updatedAt desc', () => {
    const episodes = [
      makeEpisode({ id: 'e1', title: '修复鉴权', updatedAt: 1000, filesModified: ['src/auth.ts'] }),
      makeEpisode({ id: 'e2', title: '重构记忆', handoff: '待补测试', updatedAt: 3000 }),
    ];

    expect(filterMemoryEpisodes(episodes, '').map((ep) => ep.id)).toEqual(['e2', 'e1']);
    expect(filterMemoryEpisodes(episodes, 'auth.ts').map((ep) => ep.id)).toEqual(['e1']);
    expect(filterMemoryEpisodes(episodes, '待补测试').map((ep) => ep.id)).toEqual(['e2']);
  });
});
