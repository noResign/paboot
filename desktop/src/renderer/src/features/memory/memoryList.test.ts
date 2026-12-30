import { describe, expect, it } from 'vitest';
import {
  buildCategoryChips,
  buildMemoryBotOptions,
  buildSourceChips,
  compareMemoryItems,
  createLatestRequestGate,
  filterByMemorySource,
  filterMemoryEpisodes,
  filterMemoryItems,
  memoryBotLabel,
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

  it('separates workspace general from user global scope and matches Bot source chips', () => {
    const items = [
      makeItem({ id: 'ws', scope: 'workspace:w1', agentId: null, agentName: null, updatedAt: 1000 }),
      makeItem({ id: 'u1', scope: 'user', scopeLabel: '全局', agentId: null, agentName: null, updatedAt: 1500 }),
      makeItem({ id: 'b1', agentId: 'bot-a', agentName: '英语教练', updatedAt: 3000 }),
      makeItem({ id: 'b2', agentId: 'bot-a', agentName: '英语教练', updatedAt: 2000 }),
      makeItem({ id: 'b3', agentId: 'bot-b', agentName: '健身教练', updatedAt: 4000 }),
    ];
    expect(filterMemoryItems(items, '英语').map((i) => i.id)).toEqual(['b1', 'b2']);
    expect(memoryBotLabel(items[0]!)).toBeNull();
    expect(memoryBotLabel(items[2]!)).toBe('英语教练');

    expect(buildSourceChips([items[0]!], 'all')).toEqual([]);
    expect(buildSourceChips(items, 'all')).toEqual([
      { id: 'all', label: '全部来源', count: 5 },
      { id: 'workspace', label: '工作区通用', count: 1 },
      { id: 'user', label: '全局个人', count: 1 },
      { id: 'agent:bot-a', label: '英语教练', count: 2 },
      { id: 'agent:bot-b', label: '健身教练', count: 1 },
    ]);
    expect(filterByMemorySource(items, 'workspace').map((i) => i.id)).toEqual(['ws']);
    expect(filterByMemorySource(items, 'user').map((i) => i.id)).toEqual(['u1']);
    expect(filterByMemorySource(items, 'agent:bot-a').map((i) => i.id)).toEqual(['b1', 'b2']);
  });

  it('includes local Bots with zero memories in brief/create options while excluding peer Bots', () => {
    const options = buildMemoryBotOptions(
      [
        { id: 'bot-new', name: '新创建的Bot', kind: 'builtin', enabled: true },
        { id: 'bot-off', name: '已停用Bot', kind: 'runtime', enabled: false },
        { id: 'bot-peer', name: '远端Bot', kind: 'peer', enabled: true },
      ],
      [makeItem({ id: 'm1', agentId: 'bot-from-item', agentName: '历史Bot' })],
    );
    expect(options.map((bot) => bot.id)).toEqual(['bot-from-item', 'bot-new', 'bot-off']);
  });

  it('ignores stale responses via monotonic request gate on rapid perspective switches', () => {
    const gate = createLatestRequestGate();
    const first = gate.next();
    const second = gate.next();
    expect(gate.isCurrent(first)).toBe(false);
    expect(gate.isCurrent(second)).toBe(true);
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
