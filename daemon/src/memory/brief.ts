import { itemAllowed, type MemoryReadPolicy, type ReadScope } from './read-policy.js';
import type { MemoryStore } from './store/index.js';
import type { MemoryCategory, MemoryItem, MemoryScope } from './types.js';

export const DEFAULT_MEMORY_BRIEF_CHARS = 1400;
export const MAX_ITEM_LINE_CHARS = 220;

export const MEMORY_CATEGORY_LABELS: Record<MemoryCategory, string> = {
  identity: '身份与背景',
  preference: '偏好与习惯',
  relationship: '重要关系',
  context: '当前主线与状态',
  convention: '工程约定',
  architecture: '架构决策',
  gotcha: '踩坑备忘',
  workflow: '开发与工作流',
};

const CATEGORY_ORDER: readonly MemoryCategory[] = [
  'identity',
  'preference',
  'context',
  'relationship',
  'convention',
  'architecture',
  'gotcha',
  'workflow',
];

export const MEMORY_TOOL_GUIDANCE = [
  '## 长期记忆工具',
  '需要查询更多过往细节、约定或历史对话时调用 `search_memory(query)`，查看历史会话足迹与未完衔接点用 `memory_timeline()`，查看原话证据用 `memory_source(sourceId)`。',
  '当用户明确要求记住某项事实/偏好/工程约定、或纠正既有信息时，直接调用 `memory_save` 持久化；当用户要求忘记某条错误或过时记忆时，调用 `memory_forget(itemId)`。不要凭空编造未记录的记忆。',
].join('\n');

const BRIEF_DISCLAIMER =
  '以上为本机长期记忆快照；若与用户当前最新表述冲突，以当前表述为准，并可调用 `memory_save` 更新。';

export interface MemoryBrief {
  markdown: string;
  charCount: number;
  usedItemIds: string[];
  truncated: boolean;
  scope: MemoryScope;
}

export interface BuildBriefOptions {
  maxChars?: number;
  now?: number;
  includePrivate?: boolean;
  scope?: MemoryScope;
  excludeSessionId?: string;
}

/**
 * Compile the L1 Core Profile over every readable scope in `policy`.
 *
 * Includes both `user_confirmed` and high-signal `derived` items, deduplicated
 * by `(category, topicKey)` across `user` and `workspace` scopes so a promoted
 * item never prints twice.
 */
export function buildMemoryBrief(
  store: MemoryStore,
  policy: MemoryReadPolicy,
  options: BuildBriefOptions = {},
): MemoryBrief | null {
  const maxChars = options.maxChars ?? DEFAULT_MEMORY_BRIEF_CHARS;
  const now = options.now ?? Date.now();
  const includePrivate = options.includePrivate ?? true;

  const candidates: MemoryItem[] = [];
  for (const readScope of policy.scopes) {
    for (const item of store.items.listItems(readScope.scope, 'active')) {
      if (!itemAllowed(item, policy)) continue;
      if (!includePrivate && item.sensitivity !== 'normal') continue;
      candidates.push(item);
    }
  }
  if (candidates.length === 0) return null;

  const fromThisSession = options.excludeSessionId
    ? store.items.itemsOnlyFromSession(
        candidates.map((item) => item.id),
        options.excludeSessionId,
      )
    : new Set<string>();

  const unique = new Map<string, MemoryItem>();
  for (const item of candidates) {
    if (fromThisSession.has(item.id) && item.authority !== 'user_confirmed') continue;
    const key = `${item.category}|${item.topicKey}`;
    const existing = unique.get(key);
    if (!existing || rankItem(item, now) > rankItem(existing, now)) {
      unique.set(key, item);
    }
  }

  const ordered = [...unique.values()].sort(
    (a, b) => rankItem(b, now) - rankItem(a, now) || a.id.localeCompare(b.id),
  );
  if (ordered.length === 0) return null;

  // Protect the newest 25% so fresh context isn't evicted by old items.
  const protectedIds = new Set(
    [...ordered]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, Math.max(1, Math.ceil(ordered.length * 0.25)))
      .map((item) => item.id),
  );

  let included = ordered;
  let markdown = renderBriefMarkdown(included);
  let truncated = false;
  while (Array.from(markdown).length > maxChars && included.length > 1) {
    let dropAt = -1;
    for (let index = included.length - 1; index >= 0; index -= 1) {
      if (!protectedIds.has(included[index]!.id)) {
        dropAt = index;
        break;
      }
    }
    if (dropAt < 0) dropAt = included.length - 1;
    included = [...included.slice(0, dropAt), ...included.slice(dropAt + 1)];
    markdown = renderBriefMarkdown(included);
    truncated = true;
  }

  return {
    markdown,
    charCount: Array.from(markdown).length,
    usedItemIds: included.map((item) => item.id),
    truncated,
    scope: options.scope ?? defaultScope(policy.scopes),
  };
}

/**
 * Resolve the **Session-Frozen** L1 system prompt block for `sessionId`.
 *
 * On the first run of a session, compiles the current L1 Core Profile + tool
 * guidance and persists it in `mem_session_snapshots`. Subsequent runs in the
 * same session reuse the exact byte-identical string so provider prompt caches
 * never churn when background consolidation writes new items mid-conversation.
 */
export function resolveSessionMemoryPrompt(
  store: MemoryStore,
  sessionId: string,
  policy: MemoryReadPolicy,
  options: { now?: number; includePrivate?: boolean } = {},
): { content: string; itemIds: string[]; truncated: boolean } {
  const existing = store.items.getSessionSnapshot(sessionId);
  if (existing) {
    return {
      content: existing.markdown,
      itemIds: existing.itemIds,
      truncated: existing.truncated,
    };
  }

  const brief = buildMemoryBrief(store, policy, {
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.includePrivate === undefined ? {} : { includePrivate: options.includePrivate }),
    excludeSessionId: sessionId,
  });
  const content = brief
    ? `${brief.markdown}\n\n${MEMORY_TOOL_GUIDANCE}`
    : MEMORY_TOOL_GUIDANCE;
  const itemIds = brief?.usedItemIds ?? [];
  const truncated = brief?.truncated ?? false;
  const scope = defaultScope(policy.scopes);

  store.items.saveSessionSnapshot({
    sessionId,
    scope,
    markdown: content,
    itemIds,
    truncated,
    createdAt: options.now ?? Date.now(),
  });

  return { content, itemIds, truncated };
}

export function renderItemLine(item: MemoryItem): string {
  const text = truncate(item.content.replace(/\s+/g, ' ').trim(), MAX_ITEM_LINE_CHARS);
  return `- ${text} #mem_${shortId(item.id)}`;
}

function renderBriefMarkdown(items: readonly MemoryItem[]): string {
  const globalItems = items.filter((item) => item.scope === 'user');
  const localItems = items.filter((item) => item.scope !== 'user');
  const sections: string[] = ['## 长期记忆画像'];

  if (globalItems.length > 0) {
    sections.push(`### 全局个人画像\n${globalItems.map(renderItemLine).join('\n')}`);
  }

  for (const category of CATEGORY_ORDER) {
    const group = localItems.filter((item) => item.category === category);
    if (group.length === 0) continue;
    sections.push(`### ${MEMORY_CATEGORY_LABELS[category]}\n${group.map(renderItemLine).join('\n')}`);
  }

  sections.push(`> ${BRIEF_DISCLAIMER}`);
  return sections.join('\n\n');
}

/**
 * Spaced-repetition Ebbinghaus decay score for L1 Core Profile ranking.
 *
 * - `user_confirmed` items receive a +1000 authority bonus so explicit user
 *   memories are never evicted by background-derived entries.
 * - The forgetting clock resets on either update or recall hit
 *   (`max(updatedAt, lastUsedAt)`), and repeated recalls extend the half-life.
 * - Ephemeral `context` items decay twice as fast (7d base half-life vs 14d).
 */
export function rankItem(item: MemoryItem, now: number): number {
  const authorityBonus = item.authority === 'user_confirmed' ? 1000 : 0;
  const lastActiveAt = Math.max(item.updatedAt, item.lastUsedAt ?? 0);
  const ageDays = Math.max(0, (now - lastActiveAt) / 86_400_000);
  const baseHalfLifeDays = item.category === 'context' ? 7 : 14;
  const stabilityMultiplier = 1 + Math.min(item.hitCount, 8) * 0.5;
  const halfLifeDays = baseHalfLifeDays * stabilityMultiplier;
  const recency = Math.pow(0.5, ageDays / halfLifeDays);
  const hitBonus = Math.min(item.hitCount * 5, 40);
  return (
    authorityBonus +
    (item.importance * 0.6 + recency * 0.4) * 100 +
    item.confidence * 15 +
    hitBonus
  );
}

function defaultScope(scopes: readonly ReadScope[]): MemoryScope {
  return scopes.find((item) => item.scope.startsWith('workspace:'))?.scope ?? scopes[0]!.scope;
}

function shortId(id: string): string {
  return id.replace(/-/g, '').slice(0, 4);
}

function truncate(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
}
