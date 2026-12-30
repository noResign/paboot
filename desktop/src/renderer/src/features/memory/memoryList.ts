import type {
  AgentProfileDto,
  MemoryCategoryDto,
  MemoryEpisodeDto,
  MemoryItemDto,
} from '../../../../shared/contract';

export interface CategorySpec {
  category: MemoryCategoryDto;
  label: string;
  family: 'life' | 'dev';
}

export const MEMORY_CATEGORY_SPECS: readonly CategorySpec[] = [
  { category: 'identity', label: '身份与背景', family: 'life' },
  { category: 'preference', label: '偏好与习惯', family: 'life' },
  { category: 'relationship', label: '重要关系', family: 'life' },
  { category: 'context', label: '近期状态', family: 'life' },
  { category: 'convention', label: '编码约定', family: 'dev' },
  { category: 'architecture', label: '架构决策', family: 'dev' },
  { category: 'gotcha', label: '踩坑备忘', family: 'dev' },
  { category: 'workflow', label: '开发流程', family: 'dev' },
];

export const MEMORY_CATEGORY_LABEL: Record<MemoryCategoryDto, string> = {
  identity: '身份与背景',
  preference: '偏好与习惯',
  relationship: '重要关系',
  context: '近期状态',
  convention: '编码约定',
  architecture: '架构决策',
  gotcha: '踩坑备忘',
  workflow: '开发流程',
};

export type MemoryCategoryFilter = 'all' | MemoryCategoryDto;

export type MemorySourceFilter = 'all' | 'workspace' | 'user' | `agent:${string}`;

export interface CategoryChip {
  id: MemoryCategoryFilter;
  label: string;
  count: number;
}

export interface SourceChip {
  id: MemorySourceFilter;
  label: string;
  count: number;
}

export interface MemoryBotOption {
  id: string;
  name: string;
  enabled: boolean;
}

export function memoryBotLabel(item: Pick<MemoryItemDto, 'agentId' | 'agentName'>): string | null {
  if (!item.agentId) return null;
  const name = item.agentName?.trim();
  return name || 'Bot';
}

/**
 * Merge local workspace Bots (excluding remote `peer` Bots) with any Bot ids
 * already referenced on loaded items, so even a brand-new Bot with zero
 * attributed memories can be previewed or selected as an explicit owner.
 */
export function buildMemoryBotOptions(
  workspaceAgents: readonly Pick<AgentProfileDto, 'id' | 'name' | 'kind' | 'enabled'>[],
  items: readonly Pick<MemoryItemDto, 'agentId' | 'agentName'>[] = [],
): MemoryBotOption[] {
  const byId = new Map<string, MemoryBotOption>();
  for (const agent of workspaceAgents) {
    if (agent.kind === 'peer') continue;
    byId.set(agent.id, { id: agent.id, name: agent.name, enabled: agent.enabled });
  }
  for (const item of items) {
    if (!item.agentId || byId.has(item.agentId)) continue;
    byId.set(item.agentId, {
      id: item.agentId,
      name: memoryBotLabel(item) ?? 'Bot',
      enabled: true,
    });
  }
  return [...byId.values()].sort(
    (a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name),
  );
}

/**
 * Monotonic request gate used by async view-switchers (e.g. L1 brief preview)
 * so slower responses from an older selection can never overwrite a newer one.
 */
export function createLatestRequestGate() {
  let seq = 0;
  return {
    next(): number {
      seq += 1;
      return seq;
    },
    isCurrent(token: number): boolean {
      return token === seq;
    },
  };
}

export function filterByMemorySource(
  items: readonly MemoryItemDto[],
  source: MemorySourceFilter,
): MemoryItemDto[] {
  if (source === 'all') return [...items];
  if (source === 'workspace') return items.filter((item) => item.scope !== 'user' && !item.agentId);
  if (source === 'user') return items.filter((item) => item.scope === 'user');
  const agentId = source.slice('agent:'.length);
  return items.filter((item) => item.agentId === agentId);
}

/**
 * Build source filter chips when items come from multiple origins (Bots and/or
 * global `user` scope). Separates `workspace` general items (`scope !== 'user'
 * && !agentId`) from `user` global profile items so labels match actual scope.
 */
export function buildSourceChips(
  items: readonly MemoryItemDto[],
  selectedSource: MemorySourceFilter,
): SourceChip[] {
  const botCounts = new Map<string, { label: string; count: number }>();
  let workspaceCount = 0;
  let userCount = 0;
  for (const item of items) {
    if (item.scope === 'user') {
      userCount += 1;
      continue;
    }
    if (!item.agentId) {
      workspaceCount += 1;
      continue;
    }
    const existing = botCounts.get(item.agentId);
    const label = memoryBotLabel(item) ?? 'Bot';
    if (existing) {
      existing.count += 1;
    } else {
      botCounts.set(item.agentId, { label, count: 1 });
    }
  }
  if (botCounts.size === 0 && userCount === 0 && selectedSource === 'all') return [];

  const chips: SourceChip[] = [{ id: 'all', label: '全部来源', count: items.length }];
  if (workspaceCount > 0 || selectedSource === 'workspace') {
    chips.push({ id: 'workspace', label: '工作区通用', count: workspaceCount });
  }
  if (userCount > 0 || selectedSource === 'user') {
    chips.push({ id: 'user', label: '全局个人', count: userCount });
  }
  const orderedBots = [...botCounts.entries()].sort(
    (a, b) => b[1].count - a[1].count || a[1].label.localeCompare(b[1].label),
  );
  for (const [agentId, info] of orderedBots) {
    chips.push({ id: `agent:${agentId}`, label: info.label, count: info.count });
  }
  if (
    selectedSource.startsWith('agent:') &&
    !botCounts.has(selectedSource.slice('agent:'.length))
  ) {
    chips.push({ id: selectedSource, label: 'Bot', count: 0 });
  }
  return chips;
}

/** Sort memory items purely by most recently updated first. */
export function compareMemoryItems(a: MemoryItemDto, b: MemoryItemDto): number {
  return b.updatedAt - a.updatedAt || b.importance - a.importance || a.id.localeCompare(b.id);
}

/** Local text filter for memory items (content, topic, keywords, quotes, category, Bot name). */
export function filterMemoryItems(
  items: readonly MemoryItemDto[],
  rawQuery: string,
): MemoryItemDto[] {
  const q = rawQuery.trim().toLowerCase();
  const matched = q
    ? items.filter(
        (item) =>
          item.content.toLowerCase().includes(q) ||
          item.topicKey.toLowerCase().includes(q) ||
          (item.agentName ?? '').toLowerCase().includes(q) ||
          MEMORY_CATEGORY_LABEL[item.category].toLowerCase().includes(q) ||
          item.keywords.some((kw) => kw.toLowerCase().includes(q)) ||
          item.evidence.some((ev) => (ev.quote ?? '').toLowerCase().includes(q)),
      )
    : [...items];
  return matched.sort(compareMemoryItems);
}

/**
 * Build category filter chips for the memory sidebar.
 *
 * Shows `全部` first, then each non-empty category ordered with the current
 * workspace family first. Keeping the currently selected category chip even
 * when its count drops to 0 prevents the active filter from vanishing mid-typing.
 */
export function buildCategoryChips(
  filteredItems: readonly MemoryItemDto[],
  isLife: boolean,
  selectedCategory: MemoryCategoryFilter,
): CategoryChip[] {
  const counts = new Map<MemoryCategoryDto, number>();
  for (const item of filteredItems) {
    counts.set(item.category, (counts.get(item.category) ?? 0) + 1);
  }

  const orderedSpecs = [
    ...MEMORY_CATEGORY_SPECS.filter((spec) => spec.family === (isLife ? 'life' : 'dev')),
    ...MEMORY_CATEGORY_SPECS.filter((spec) => spec.family !== (isLife ? 'life' : 'dev')),
  ];

  const chips: CategoryChip[] = [{ id: 'all', label: '全部', count: filteredItems.length }];
  for (const spec of orderedSpecs) {
    const count = counts.get(spec.category) ?? 0;
    if (count > 0 || selectedCategory === spec.category) {
      chips.push({ id: spec.category, label: spec.label, count });
    }
  }
  return chips;
}

/** Local text filter for session episodes (title, summary, handoff, outcomes, files). */
export function filterMemoryEpisodes(
  episodes: readonly MemoryEpisodeDto[],
  rawQuery: string,
): MemoryEpisodeDto[] {
  const q = rawQuery.trim().toLowerCase();
  const matched = q
    ? episodes.filter(
        (ep) =>
          ep.title.toLowerCase().includes(q) ||
          ep.summary.toLowerCase().includes(q) ||
          ep.handoff.toLowerCase().includes(q) ||
          ep.outcomes.some((outcome) => outcome.toLowerCase().includes(q)) ||
          ep.filesModified.some((file) => file.toLowerCase().includes(q)) ||
          ep.filesRead.some((file) => file.toLowerCase().includes(q)),
      )
    : [...episodes];
  return matched.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
}
