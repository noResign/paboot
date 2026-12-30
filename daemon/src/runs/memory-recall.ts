import type { AppContext } from '../app/context.js';
import type { SessionRow, WorkspaceRow } from '../db/db.js';
import { renderContextPrelude, type ContextPrelude } from '../context/prelude.js';
import type { ContextSection } from '../context/types.js';
import {
  itemAllowed,
  resolveReadPolicy,
  scopeAllowsSensitivity,
} from '../memory/read-policy.js';
import { recallQuery, shouldRecall } from '../memory/recall.js';
import { isMemoryInjectionEnabled } from '../memory/settings.js';
import { log } from '../platform/log.js';

export type RecallDropReason =
  | 'duplicate'
  | 'not_relevant'
  | 'max_items'
  | 'render_rejected'
  | 'in_frozen_profile'
  | 'session_echo';

export interface RecallDrop {
  kind: 'item' | 'episode' | 'document' | 'source';
  refId?: string;
  reason: RecallDropReason;
}

export interface RunMemoryRecall extends ContextPrelude {
  hits: number;
  cue: boolean;
  broadened: boolean;
  query: string;
  terms: string[];
  dropped: RecallDrop[];
  droppedCount: number;
}

const MAX_DROPPED_RECORDS = 100;
const MAX_RECALL_CHARS = 900;
const MAX_RECALL_ITEMS = 5;

/**
 * Per-turn memory recall & cross-session `handoff` continuation (all runtimes).
 *
 * Appended to the current user message so the cacheable system prompt prefix
 * stays untouched. Items already present in the session's frozen L1 profile or
 * distilled solely from the current session are excluded.
 */
export function memoryRecall(
  ctx: AppContext,
  session: SessionRow,
  workspace: WorkspaceRow,
  prompt: string,
  runtime: string = session.runtime,
  agentId: string | null = null,
): RunMemoryRecall | null {
  if (!ctx.memory) return null;
  if (runtime === 'command') return null;
  if (session.purpose === 'task_config') return null;
  if (session.memory_mode !== 'normal') return null;
  const cue = shouldRecall(prompt);

  try {
    const settings = ctx.db.workspaces.getMemorySettings(workspace.id);
    if (!isMemoryInjectionEnabled(workspace, settings)) return null;
    const policy = resolveReadPolicy({
      workspace,
      workspaces: ctx.db.workspaces.listWorkspaces(),
      getSettings: (workspaceId) => ctx.db.workspaces.getMemorySettings(workspaceId),
    });
    if (policy.scopes.length === 0) return null;

    const query = recallQuery(prompt);
    const terms = query.split(' ').filter((term) => Array.from(term).length >= 2);
    if (query === '' && !cue) return null;

    const frozenSnapshot = ctx.memory.items.getSessionSnapshot(session.id, agentId);
    const frozenItemIds = new Set(frozenSnapshot?.itemIds ?? []);

    const rawHits =
      query === ''
        ? []
        : ctx.memory.search.searchMemory({
            scopes: policy.scopes.map((item) => item.scope),
            query,
            limit: 40,
          });
    // For a Bot run, rank by a single monotonic composite score (raw relevance
    // + deterministic ownership boost) so ordering is transitive and stable,
    // while still allowing cross-Bot hits when their relevance clearly wins.
    const hits = agentId ? sortRecallHitsForAgent(ctx, rawHits, agentId) : rawHits;

    const lines: string[] = [];
    const seen = new Set<string>();
    const recalledItemIds: string[] = [];
    const dropped: RecallDrop[] = [];
    let droppedCount = 0;
    const drop = (item: RecallDrop): void => {
      droppedCount += 1;
      if (dropped.length < MAX_DROPPED_RECORDS) dropped.push(item);
    };

    // 1. Continuation handoff: when the user explicitly signals continuation,
    // surface the most recent cross-session episode with a non-empty `handoff`.
    if (cue) {
      const handoffEpisode = newestCrossSessionHandoff(ctx, policy, session.id);
      if (handoffEpisode) {
        seen.add(`episode:${handoffEpisode.id}`);
        lines.push(
          `- [上次衔接] ${compact(handoffEpisode.title, 90)} — ${compact(handoffEpisode.handoff, 180)} #ep_${short(handoffEpisode.id)}`,
        );
      }
    }

    const itemHitIds = hits.filter((hit) => hit.kind === 'item').map((hit) => hit.refId);
    const fromThisSession =
      itemHitIds.length === 0
        ? new Set<string>()
        : ctx.memory.items.itemsOnlyFromSession(itemHitIds, session.id);

    // 2. Ranked search hits (L2 items with keywords, L3 episodes, K2 documents).
    for (const hit of hits) {
      const key = `${hit.kind}:${hit.refId}`;
      if (lines.length >= MAX_RECALL_ITEMS) {
        drop({ kind: hitKind(hit.kind), refId: hit.refId, reason: 'max_items' });
        continue;
      }
      if (seen.has(key)) {
        drop({ kind: hitKind(hit.kind), refId: hit.refId, reason: 'duplicate' });
        continue;
      }
      if (hit.kind === 'item' && frozenItemIds.has(hit.refId)) {
        drop({ kind: 'item', refId: hit.refId, reason: 'in_frozen_profile' });
        continue;
      }
      if (hit.kind === 'item' && fromThisSession.has(hit.refId)) {
        drop({ kind: 'item', refId: hit.refId, reason: 'session_echo' });
        continue;
      }
      if (hit.kind === 'episode') {
        const ep = ctx.memory.episodes.getEpisode(hit.refId);
        if (ep?.sessionId === session.id) {
          drop({ kind: 'episode', refId: hit.refId, reason: 'session_echo' });
          continue;
        }
      }
      if (!cue && !isHitRelevant(ctx, hit, terms)) {
        drop({ kind: hitKind(hit.kind), refId: hit.refId, reason: 'not_relevant' });
        continue;
      }
      const line = renderHit(ctx, hit, policy, agentId);
      if (!line) {
        drop({ kind: hitKind(hit.kind), refId: hit.refId, reason: 'render_rejected' });
        continue;
      }
      seen.add(key);
      lines.push(line);
      if (hit.kind === 'item') recalledItemIds.push(hit.refId);
    }

    // 3. Broadened fallback when an explicit cue ("接着上次弄") had no term hits.
    let broadened = false;
    if (cue && lines.length === 0) {
      lines.push(...recentEpisodeFallback(ctx, policy, session.id, MAX_RECALL_ITEMS));
      broadened = lines.length > 0;
    }

    if (lines.length === 0) return null;
    if (recalledItemIds.length > 0) {
      ctx.memory.items.recordHits(recalledItemIds);
    }

    const content = trimLines(
      '## 本轮相关记忆\n以下按需核对；与当前说法冲突时以当前为准。',
      lines,
      MAX_RECALL_CHARS,
    );
    const section: ContextSection = {
      kind: 'memory',
      scope: 'workspace',
      priority: 0,
      content,
      source: 'memory:recall',
    };
    const prelude = renderContextPrelude([section], session.runtime);
    if (!prelude) return null;
    log.info(
      `memory recall: ${lines.length} hit(s) for ${session.runtime}${broadened ? ' (recent fallback)' : ''}`,
    );
    return {
      ...prelude,
      hits: lines.length,
      cue,
      broadened,
      query,
      terms,
      dropped,
      droppedCount,
    };
  } catch (err) {
    log.warn(`memory recall failed for workspace ${workspace.id}: ${String(err)}`);
    return null;
  }
}

const OWN_BOT_RECALL_BOOST = 0.18;
const WORKSPACE_GENERAL_RECALL_BOOST = 0.08;
const NON_ITEM_RECALL_BOOST = 0.06;
const USER_SCOPE_RECALL_BOOST = 0.04;

export interface RecallSortableHit {
  kind: string;
  refId: string;
  score: number;
}

/**
 * Pure monotonic composite score for Bot-perspective recall ordering.
 * Guarantees strict weak ordering (transitivity & determinism) regardless of
 * input order or JS engine sort implementation.
 */
export function recallAgentBoost(
  kind: string,
  item: { scope: string; agentId: string | null } | undefined,
  agentId: string,
): number {
  if (kind !== 'item') return NON_ITEM_RECALL_BOOST;
  if (!item) return 0;
  if (item.agentId === agentId) return OWN_BOT_RECALL_BOOST;
  if (item.agentId === null && item.scope !== 'user') return WORKSPACE_GENERAL_RECALL_BOOST;
  if (item.scope === 'user') return USER_SCOPE_RECALL_BOOST;
  return 0;
}

export function sortRecallHitsByCompositeScore<T extends RecallSortableHit>(
  hits: readonly T[],
  lookupItem: (refId: string) => { scope: string; agentId: string | null } | undefined,
  agentId: string,
): T[] {
  const scored = hits.map((hit) => {
    const item = hit.kind === 'item' ? lookupItem(hit.refId) : undefined;
    const boost = recallAgentBoost(hit.kind, item, agentId);
    return { hit, composite: hit.score + boost };
  });
  scored.sort(
    (a, b) =>
      b.composite - a.composite ||
      b.hit.score - a.hit.score ||
      a.hit.kind.localeCompare(b.hit.kind) ||
      a.hit.refId.localeCompare(b.hit.refId),
  );
  return scored.map((entry) => entry.hit);
}

function sortRecallHitsForAgent<T extends RecallSortableHit>(
  ctx: AppContext,
  hits: readonly T[],
  agentId: string,
): T[] {
  const cache = new Map<string, { scope: string; agentId: string | null } | undefined>();
  const lookupItem = (refId: string) => {
    if (!cache.has(refId)) {
      const item = ctx.memory!.items.getItem(refId);
      cache.set(refId, item ? { scope: item.scope, agentId: item.agentId } : undefined);
    }
    return cache.get(refId);
  };
  return sortRecallHitsByCompositeScore(hits, lookupItem, agentId);
}

function renderHit(
  ctx: AppContext,
  hit: { kind: string; refId: string },
  policy: ReturnType<typeof resolveReadPolicy>,
  agentId: string | null = null,
): string | null {
  if (hit.kind === 'item') {
    const item = ctx.memory!.items.getItem(hit.refId);
    if (!item || !itemAllowed(item, policy)) return null;
    const ownerTag =
      item.agentId && item.agentId !== agentId
        ? (() => {
            const name = ctx.db.agents.getAgent(item.agentId)?.name;
            return name ? ` · ${name}` : '';
          })()
        : '';
    return `- [记忆${ownerTag}] ${compact(item.content, 200)} #mem_${short(item.id)}`;
  }
  if (hit.kind === 'episode') {
    const episode = ctx.memory!.episodes.getEpisode(hit.refId);
    if (
      !episode ||
      !scopeAllowsSensitivity(policy, episode.scope, episode.sensitivity)
    ) {
      return null;
    }
    const tail =
      episode.handoff.trim() !== ''
        ? `（未完衔接：${compact(episode.handoff, 120)}）`
        : episode.summary.trim() !== ''
          ? ` — ${compact(episode.summary, 140)}`
          : '';
    return `- [足迹] ${compact(episode.title, 100)}${tail} #ep_${short(episode.id)}`;
  }
  if (hit.kind === 'document') {
    const document = ctx.memory!.documents.getDocument(hit.refId);
    if (
      !document ||
      document.reviewStatus === 'missing' ||
      !scopeAllowsSensitivity(policy, document.scope, document.sensitivity)
    ) {
      return null;
    }
    return `- [文档] ${compact(document.title, 120)} — ${document.path}`;
  }
  return null;
}

function newestCrossSessionHandoff(
  ctx: AppContext,
  policy: ReturnType<typeof resolveReadPolicy>,
  currentSessionId: string,
) {
  const candidates = [];
  for (const readScope of policy.scopes) {
    if (!readScope.scope.startsWith('workspace:')) continue;
    for (const episode of ctx.memory!.episodes.listEpisodes(readScope.scope, 6)) {
      if (episode.sessionId === currentSessionId) continue;
      if (episode.handoff.trim() === '') continue;
      if (!scopeAllowsSensitivity(policy, episode.scope, episode.sensitivity)) continue;
      candidates.push(episode);
    }
  }
  candidates.sort((a, b) => b.updatedAt - a.updatedAt);
  return candidates[0] ?? null;
}

function recentEpisodeFallback(
  ctx: AppContext,
  policy: ReturnType<typeof resolveReadPolicy>,
  currentSessionId: string,
  maxItems: number,
): string[] {
  const candidates: Array<{ updatedAt: number; line: string }> = [];
  for (const readScope of policy.scopes) {
    for (const episode of ctx.memory!.episodes.listEpisodes(readScope.scope, 6)) {
      if (episode.sessionId === currentSessionId) continue;
      if (!scopeAllowsSensitivity(policy, episode.scope, episode.sensitivity)) continue;
      const detail =
        episode.handoff.trim() !== ''
          ? `（未完衔接：${compact(episode.handoff, 130)}）`
          : episode.summary.trim() !== ''
            ? ` — ${compact(episode.summary, 140)}`
            : '';
      candidates.push({
        updatedAt: episode.updatedAt,
        line: `- [最近足迹] ${compact(episode.title, 100)}${detail} #ep_${short(episode.id)}`,
      });
    }
  }
  candidates.sort((a, b) => b.updatedAt - a.updatedAt);
  return candidates.slice(0, Math.min(maxItems, 3)).map((candidate) => candidate.line);
}

function trimLines(header: string, lines: readonly string[], maxChars: number): string {
  const kept: string[] = [];
  let length = Array.from(header).length;
  for (const line of lines) {
    const size = Array.from(line).length + 1;
    if (length + size > maxChars && kept.length > 0) break;
    kept.push(line);
    length += size;
  }
  return [header, ...kept].join('\n');
}

function hitKind(kind: string): RecallDrop['kind'] {
  switch (kind) {
    case 'item':
    case 'episode':
    case 'document':
      return kind;
    default:
      return 'source';
  }
}

function isHitRelevant(
  ctx: AppContext,
  hit: { kind: string; refId: string; text: string },
  terms: readonly string[],
): boolean {
  if (isRelevant(hit.text, terms)) return true;
  // An exact match on a curated/extracted item keyword (e.g. "柯基", "旺财") is
  // an explicit semantic alias hit even when the keyword is a 2-char noun.
  if (hit.kind === 'item') {
    const item = ctx.memory!.items.getItem(hit.refId);
    if (item && item.keywords.length > 0) {
      const lowerTerms = new Set(terms.map((t) => t.toLowerCase()));
      for (const kw of item.keywords) {
        const clean = kw.trim().toLowerCase();
        if (Array.from(clean).length >= 2 && lowerTerms.has(clean)) return true;
      }
    }
  }
  return false;
}

function isRelevant(text: string, terms: readonly string[]): boolean {
  const haystack = text.toLowerCase();
  let matched = 0;
  let strong = false;
  for (const term of terms) {
    if (!haystack.includes(term.toLowerCase())) continue;
    matched += 1;
    if (Array.from(term).length >= 3) strong = true;
  }
  return strong || matched >= 2;
}

function compact(text: string, max: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  const chars = Array.from(normalized);
  return chars.length <= max ? normalized : `${chars.slice(0, max - 1).join('')}…`;
}

function short(id: string): string {
  return id.replace(/-/g, '').slice(0, 4);
}
