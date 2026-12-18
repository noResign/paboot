import type {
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

export interface CategoryChip {
  id: MemoryCategoryFilter;
  label: string;
  count: number;
}

/** Sort memory items purely by most recently updated first. */
export function compareMemoryItems(a: MemoryItemDto, b: MemoryItemDto): number {
  return b.updatedAt - a.updatedAt || b.importance - a.importance || a.id.localeCompare(b.id);
}

/** Local text filter for memory items (content, topic, keywords, quotes, category label). */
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
