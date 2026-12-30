import { itemAllowed, type MemoryReadPolicy, type ReadScope } from './read-policy.js';
import type { MemoryStore } from './store/index.js';
import type { MemoryCategory, MemoryItem, MemoryScope } from './types.js';

export const DEFAULT_MEMORY_BRIEF_CHARS = 1400;
export const DEFAULT_BOT_MEMORY_BUDGET_RATIO = 0.6;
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
  /**
   * When set, builds a Bot-perspective L1 brief prioritized as:
   *   own Bot items (up to `botBudgetRatio` soft cap) > workspace general > user.
   * Other Bots' items are omitted from L1 (still searchable via recall / MCP).
   */
  agentId?: string | null;
  /** Soft budget ratio reserved for the Bot's own items (default 0.6). */
  botBudgetRatio?: number;
}

/**
 * Compile the L1 Core Profile over every readable scope in `policy`.
 *
 * - Non-Bot perspective (`agentId` null/omitted): includes all readable items
 *   deduplicated by `(category, topicKey)` with a light preference for
 *   workspace-wide (`agentId === null`) entries over single-Bot entries.
 * - Bot perspective (`agentId` set): prioritizes own Bot items (with a soft
 *   budget cap so workspace conventions are not starved, reclaiming leftover
 *   budget if workspace/user items don't fill it) > workspace general > user,
 *   while keeping other Bots' items out of L1 to prevent cross-talk.
 */
export function buildMemoryBrief(
  store: MemoryStore,
  policy: MemoryReadPolicy,
  options: BuildBriefOptions = {},
): MemoryBrief | null {
  const maxChars = options.maxChars ?? DEFAULT_MEMORY_BRIEF_CHARS;
  const now = options.now ?? Date.now();
  const includePrivate = options.includePrivate ?? true;
  const agentId = options.agentId ?? null;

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

  const eligible = candidates.filter(
    (item) => !(fromThisSession.has(item.id) && item.authority !== 'user_confirmed'),
  );
  if (eligible.length === 0) return null;

  if (agentId) {
    return buildBotMemoryBrief(eligible, policy, {
      maxChars,
      now,
      agentId,
      botBudgetRatio: options.botBudgetRatio ?? DEFAULT_BOT_MEMORY_BUDGET_RATIO,
      ...(options.scope === undefined ? {} : { scope: options.scope }),
    });
  }

  const unique = new Map<string, MemoryItem>();
  for (const item of eligible) {
    const key = `${item.category}|${item.topicKey}`;
    const existing = unique.get(key);
    if (
      !existing ||
      rankNonBotItem(item, now) > rankNonBotItem(existing, now)
    ) {
      unique.set(key, item);
    }
  }

  const ordered = [...unique.values()].sort(
    (a, b) => rankNonBotItem(b, now) - rankNonBotItem(a, now) || a.id.localeCompare(b.id),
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
  while (charLength(markdown) > maxChars && included.length > 1) {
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
    charCount: charLength(markdown),
    usedItemIds: included.map((item) => item.id),
    truncated,
    scope: options.scope ?? defaultScope(policy.scopes),
  };
}

function buildBotMemoryBrief(
  eligible: readonly MemoryItem[],
  policy: MemoryReadPolicy,
  options: {
    maxChars: number;
    now: number;
    agentId: string;
    botBudgetRatio: number;
    scope?: MemoryScope;
  },
): MemoryBrief | null {
  const { maxChars, now, agentId, botBudgetRatio } = options;

  const botItems = eligible
    .filter((item) => item.scope !== 'user' && item.agentId === agentId)
    .sort((a, b) => rankItem(b, now) - rankItem(a, now) || a.id.localeCompare(b.id));

  const botContentSet = new Set(botItems.map((item) => normalizeText(item.content)));

  // General tier: workspace-wide (`agentId === null`) + global `user` scope.
  // Deduplicate promoted duplicates across workspace and user by `(category, topicKey)`.
  const generalUnique = new Map<string, MemoryItem>();
  for (const item of eligible) {
    if (item.scope !== 'user' && item.agentId !== null) continue;
    if (botContentSet.has(normalizeText(item.content))) continue;
    const key = `${item.category}|${item.topicKey}`;
    const existing = generalUnique.get(key);
    if (!existing || rankItem(item, now) > rankItem(existing, now)) {
      generalUnique.set(key, item);
    }
  }

  const workspaceItems = [...generalUnique.values()]
    .filter((item) => item.scope !== 'user')
    .sort((a, b) => rankItem(b, now) - rankItem(a, now) || a.id.localeCompare(b.id));
  const userItems = [...generalUnique.values()]
    .filter((item) => item.scope === 'user')
    .sort((a, b) => rankItem(b, now) - rankItem(a, now) || a.id.localeCompare(b.id));
  const generalOrdered = [...workspaceItems, ...userItems];

  if (botItems.length === 0 && generalOrdered.length === 0) return null;

  const ratio = Math.min(1, Math.max(0.1, botBudgetRatio));
  const botSoftCap = Math.floor(maxChars * ratio);

  const pickedBot: MemoryItem[] = [];
  const botOverflow: MemoryItem[] = [];
  for (const item of botItems) {
    const candidate = [...pickedBot, item];
    const len = charLength(renderBriefMarkdown([], candidate));
    if (pickedBot.length === 0 ? len <= maxChars : len <= botSoftCap) {
      pickedBot.push(item);
    } else if (pickedBot.length === 0 && generalOrdered.length === 0) {
      // Always include at least one item when nothing else exists.
      pickedBot.push(item);
    } else {
      botOverflow.push(item);
    }
  }

  const pickedGeneral: MemoryItem[] = [];
  let truncated = false;
  for (const item of generalOrdered) {
    const candidate = [...pickedGeneral, item];
    const len = charLength(renderBriefMarkdown(candidate, pickedBot));
    if (len <= maxChars || (pickedBot.length === 0 && pickedGeneral.length === 0)) {
      pickedGeneral.push(item);
    } else {
      truncated = true;
    }
  }

  // Soft cap: if workspace + user didn't exhaust the remaining budget, let
  // overflowed Bot items fill the leftover space up to `maxChars`.
  for (const item of botOverflow) {
    const candidate = [...pickedBot, item];
    const len = charLength(renderBriefMarkdown(pickedGeneral, candidate));
    if (len <= maxChars) {
      pickedBot.push(item);
    } else {
      truncated = true;
    }
  }

  const markdown = renderBriefMarkdown(pickedGeneral, pickedBot);
  return {
    markdown,
    charCount: charLength(markdown),
    usedItemIds: [...pickedBot, ...pickedGeneral].map((item) => item.id),
    truncated,
    scope: options.scope ?? defaultScope(policy.scopes),
  };
}

/**
 * Resolve the **Session-Frozen** L1 system prompt block for `(sessionId, agentId)`.
 *
 * On the first run of a session for a given perspective, compiles the current
 * L1 Core Profile + tool guidance and persists it in `mem_session_snapshots`.
 * Subsequent runs in the same session for the same perspective reuse the exact
 * byte-identical string so provider prompt caches never churn.
 */
export function resolveSessionMemoryPrompt(
  store: MemoryStore,
  sessionId: string,
  policy: MemoryReadPolicy,
  options: { now?: number; includePrivate?: boolean; agentId?: string | null } = {},
): { content: string; itemIds: string[]; truncated: boolean } {
  const agentId = options.agentId ?? null;
  const existing = store.items.getSessionSnapshot(sessionId, agentId);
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
    ...(agentId ? { agentId } : {}),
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
    agentId: agentId ?? '',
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

function renderBriefMarkdown(
  items: readonly MemoryItem[],
  botItems: readonly MemoryItem[] = [],
): string {
  const globalItems = items.filter((item) => item.scope === 'user');
  const localItems = items.filter((item) => item.scope !== 'user');
  const sections: string[] = ['## 长期记忆画像'];

  if (botItems.length > 0) {
    sections.push(`### 本 Bot 专属记忆\n${botItems.map(renderItemLine).join('\n')}`);
  }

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

function rankNonBotItem(item: MemoryItem, now: number): number {
  const generalBonus = item.agentId === null ? 30 : 0;
  return rankItem(item, now) + generalBonus;
}

function charLength(text: string): number {
  return Array.from(text).length;
}

function normalizeText(text: string): string {
  return text.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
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
