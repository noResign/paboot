import type { AppContext } from '../app/context.js';
import type { SessionRow, WorkspaceRow } from '../db/db.js';
import { renderContextPrelude, type ContextPrelude } from '../context/prelude.js';
import type { ContextSection } from '../context/types.js';
import {
  claimAllowed,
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
  | 'feedback_wrong'
  | 'session_echo';

export interface RecallDrop {
  kind: 'loop' | 'claim' | 'observation' | 'summary' | 'document' | 'source';
  refId?: string;
  reason: RecallDropReason;
}

export interface RunMemoryRecall extends ContextPrelude {
  hits: number;
  /** [debug] Recall diagnostics: cue / query / dropped items. */
  cue: boolean;
  /** True when a cue found no term hits and fell back to recent context. */
  broadened: boolean;
  query: string;
  terms: string[];
  dropped: RecallDrop[];
  droppedCount: number;
}

const MAX_DROPPED_RECORDS = 100;

const MAX_RECALL_CHARS = 800;
const MAX_RECALL_ITEMS = 5;

/** Must stay in sync with `brief.ts`: one feedback window for the whole write. */
const FEEDBACK_WINDOW_MS = 30 * 86_400_000;

/**
 * Search memory when the prompt explicitly refers to the past. Results follow
 * the same read policy as the brief; `source` hits stay out (raw message text
 * is too noisy for an automatic injection).
 */
export function memoryRecall(
  ctx: AppContext,
  session: SessionRow,
  workspace: WorkspaceRow,
  prompt: string,
): RunMemoryRecall | null {
  if (!ctx.memory) return null;
  if (session.runtime === 'command' || session.runtime === 'builtin') return null;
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

    const hits =
      query === ''
        ? []
        : ctx.memory.search.searchMemory({
            scopes: policy.scopes.map((item) => item.scope),
            query,
            limit: 16,
          });

    const lines: string[] = [];
    const seen = new Set<string>();
    const dropped: RecallDrop[] = [];
    let droppedCount = 0;
    const drop = (item: RecallDrop): void => {
      droppedCount += 1;
      if (dropped.length < MAX_DROPPED_RECORDS) dropped.push(item);
    };
    // D38: a claim the operator marked `wrong` must not be recalled either —
    // one grouped query for the whole batch, not one per hit.
    const claimHits = hits.filter((hit) => hit.kind === 'claim').map((hit) => hit.refId);
    const feedback =
      claimHits.length === 0
        ? new Map<string, Record<string, number>>()
        : ctx.memory.claims.listFeedbackCounts(claimHits, Date.now() - FEEDBACK_WINDOW_MS);
    // D39: same echo rule as the brief — a claim distilled out of this session
    // is already in the transcript, so "recalling" it adds nothing.
    const fromThisSession =
      claimHits.length === 0
        ? new Set<string>()
        : ctx.memory.claims.claimsOnlyFromSession(claimHits, session.id);
    // Open loops are the best continuation hint when another session left work
    // unfinished; include up to two before regular hits.
    for (const readScope of policy.scopes) {
      if (lines.length >= 2) break;
      for (const loop of ctx.memory.loops.listOpenLoops(readScope.scope)) {
        if (!cue && !isRelevant(loop.title, terms)) {
          drop({ kind: 'loop', refId: loop.id, reason: 'not_relevant' });
          continue;
        }
        lines.push(`- [未完成] ${compact(loop.title, 120)} #loop_${short(loop.id)}`);
        if (lines.length >= 2) break;
      }
    }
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
      if (hit.kind === 'claim' && (feedback.get(hit.refId)?.['wrong'] ?? 0) > 0) {
        drop({ kind: 'claim', refId: hit.refId, reason: 'feedback_wrong' });
        continue;
      }
      if (hit.kind === 'claim' && fromThisSession.has(hit.refId)) {
        drop({ kind: 'claim', refId: hit.refId, reason: 'session_echo' });
        continue;
      }
      // Explicit cues may recall broadly; without one, require a real term hit
      // so unrelated new sessions do not get another session's timeline.
      if (!cue && !isRelevant(hit.text, terms)) {
        drop({ kind: hitKind(hit.kind), refId: hit.refId, reason: 'not_relevant' });
        continue;
      }
      const line = renderHit(ctx, hit, policy);
      if (!line) {
        drop({ kind: hitKind(hit.kind), refId: hit.refId, reason: 'render_rejected' });
        continue;
      }
      seen.add(key);
      lines.push(line);
    }
    // Broadening: an explicit cue with nothing to search on ("接着上次那个弄")
    // still means "look at the past". Rather than injecting nothing, fall back
    // to the newest cross-session summaries/observations. Raw claims stay out:
    // recency alone is not evidence of relevance, and this path runs often.
    let broadened = false;
    if (cue && lines.length === 0) {
      lines.push(...recentFallback(ctx, policy, session.id, MAX_RECALL_ITEMS));
      broadened = lines.length > 0;
    }
    if (lines.length === 0) return null;
    const content = trimLines('## 相关记忆\n以下按需核对；与当前说法冲突时以当前为准。', lines, MAX_RECALL_CHARS);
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

function renderHit(
  ctx: AppContext,
  hit: { kind: string; refId: string },
  policy: ReturnType<typeof resolveReadPolicy>,
): string | null {
  if (hit.kind === 'claim') {
    const claim = ctx.memory!.claims.getClaim(hit.refId);
    if (!claim || claim.status !== 'active' || !claimAllowed(claim, policy)) return null;
    return `- [记忆] ${compact(claim.summary, 200)} #claim_${short(claim.id)}`;
  }
  if (hit.kind === 'observation') {
    const observation = ctx.memory!.observations.getObservation(hit.refId);
    if (
      !observation ||
      observation.status !== 'active' ||
      !scopeAllowsSensitivity(policy, observation.scope, observation.sensitivity)
    ) {
      return null;
    }
    return `- [最近] ${compact(observation.title, 120)}（${observation.type}）` +
      ` #obs_${short(observation.id)}`;
  }
  if (hit.kind === 'summary') {
    const summary = ctx.memory!.observations.getSessionSummary(hit.refId);
    if (!summary || !scopeAllowsSensitivity(policy, summary.scope, summary.sensitivity)) return null;
    const detail = summary.completed !== '' ? ` — ${compact(summary.completed, 160)}` : '';
    return `- [摘要] ${compact(summary.request, 100)}${detail} #sum_${short(summary.id)}`;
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
    case 'claim':
    case 'observation':
    case 'summary':
    case 'document':
    case 'loop':
      return kind;
    default:
      return 'source';
  }
}

/**
 * Newest cross-session summaries/observations for a cue with no search terms.
 * Deliberately excludes claims: "recent" is not "relevant", and this path can
 * run on every "continue" turn.
 */
function recentFallback(
  ctx: AppContext,
  policy: ReturnType<typeof resolveReadPolicy>,
  currentSessionId: string,
  maxItems: number,
): string[] {
  const candidates: Array<{ createdAt: number; line: string }> = [];
  for (const readScope of policy.scopes) {
    for (const summary of ctx.memory!.observations.listSessionSummaries(readScope.scope, undefined, 4)) {
      if (summary.sessionId === currentSessionId) continue;
      if (!scopeAllowsSensitivity(policy, summary.scope, summary.sensitivity)) continue;
      const detail =
        summary.completed.trim() === '' ? '' : ` — ${compact(summary.completed, 160)}`;
      candidates.push({
        createdAt: summary.createdAt,
        line: `- [最近] ${compact(summary.request, 100)}${detail} #sum_${short(summary.id)}`,
      });
    }
    for (const observation of ctx.memory!.observations.listObservations(readScope.scope, 4)) {
      if (observation.sessionId === currentSessionId) continue;
      if (!scopeAllowsSensitivity(policy, observation.scope, observation.sensitivity)) continue;
      candidates.push({
        createdAt: observation.createdAt,
        line:
          `- [最近] ${compact(observation.title, 120)}（${observation.type}）` +
          ` #obs_${short(observation.id)}`,
      });
    }
  }
  candidates.sort((a, b) => b.createdAt - a.createdAt);
  return candidates.slice(0, Math.min(maxItems, 3)).map((candidate) => candidate.line);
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
