import type { AppContext } from '../app/context.js';
import { backendFor, type Agent } from '../agents/index.js';
import type { RuntimeQuotaDto } from '../types/api.js';
import { SpaceAdminError } from './shared.js';

/** Number of recent user-initiated sessions sampled when ranking preferred runtimes. */
export const RECENT_USER_SESSION_WINDOW = 10;

/**
 * Subscription runtimes whose tightest quota window has consumed at least this
 * percentage (remaining <= 15%) are skipped in favor of the next preferred runtime.
 */
export const LOW_QUOTA_UTILIZATION_PERCENT = 85;

/** Upper bound for one live quota probe during delegation so slow CLIs never stall dispatch. */
export const QUOTA_PROBE_BUDGET_MS = 3_000;

export interface SkippedLowQuotaRuntime {
  runtime: string;
  maxUtilization: number;
  remainingPercent: number;
}

export interface RuntimeSelectionResult {
  runtime: string;
  source: 'explicit' | 'workspace_default' | 'recent_usage' | 'fallback' | 'lowest_quota_fallback';
  reason: string;
  skippedLowQuota: SkippedLowQuotaRuntime[];
}

export function availableRuntimeIds(ctx: AppContext): string[] {
  return ctx.registry
    .list()
    .filter((item) => ctx.registry.detection(item.id)?.available === true)
    .map((item) => item.id);
}

export function assertBotRuntimeAvailable(ctx: AppContext, bot: Agent): string {
  const rt = backendFor(bot);
  if (bot.kind === 'peer') {
    const peer = bot.peerId ? ctx.db.peers.getPeer(bot.peerId) : undefined;
    if (!peer || peer.direction !== 'out' || !peer.token_cipher) {
      throw new SpaceAdminError(`远端 Bot「${bot.name}」所属节点当前未连接`, 'peer_unavailable');
    }
    return rt;
  }
  const available = availableRuntimeIds(ctx);
  if (available.length > 0 && !available.includes(rt)) {
    throw new SpaceAdminError(
      `目标 Bot「${bot.name}」绑定的引擎 "${rt}" 当前不可用（可用引擎：${available.join(', ')}）`,
      'runtime_unavailable',
    );
  }
  return rt;
}

export interface RankedRuntimeCandidate {
  runtime: string;
  recentCount: number;
  lastActiveAt: number;
  source: 'workspace_default' | 'recent_usage' | 'fallback';
}

/**
 * Build the ordered preference list of available runtimes for auto-selection:
 * 1. Explicit `workspace.default_runtime` (if configured and available)
 * 2. Runtimes ranked by frequency in the user's recent 10 sessions
 *    (workspace-first, padded globally; tie-break by newest `last_active_at`)
 * 3. Remaining available runtimes in registry order
 */
export function rankPreferredRuntimes(
  ctx: AppContext,
  workspaceId: string,
  workspaceDefault?: string | null,
): RankedRuntimeCandidate[] {
  const known = new Set(ctx.registry.list().map((item) => item.id));
  const available = availableRuntimeIds(ctx);
  const candidatePool = available.length > 0 ? available : [...known];
  const candidateSet = new Set(candidatePool);

  const recentRows = ctx.db.sessions.listRecentUserSessionsForRuntimeRanking(
    workspaceId,
    RECENT_USER_SESSION_WINDOW,
  );
  const stats = new Map<string, { count: number; lastActiveAt: number }>();
  for (const row of recentRows) {
    if (!candidateSet.has(row.runtime)) continue;
    const prev = stats.get(row.runtime);
    if (prev) {
      prev.count += 1;
      if (row.last_active_at > prev.lastActiveAt) prev.lastActiveAt = row.last_active_at;
    } else {
      stats.set(row.runtime, { count: 1, lastActiveAt: row.last_active_at });
    }
  }

  const ordered: RankedRuntimeCandidate[] = [];
  const seen = new Set<string>();

  if (workspaceDefault && candidateSet.has(workspaceDefault)) {
    const stat = stats.get(workspaceDefault);
    ordered.push({
      runtime: workspaceDefault,
      recentCount: stat?.count ?? 0,
      lastActiveAt: stat?.lastActiveAt ?? 0,
      source: 'workspace_default',
    });
    seen.add(workspaceDefault);
  }

  const rankedByUsage = [...stats.entries()]
    .filter(([rt]) => !seen.has(rt))
    .sort((a, b) => {
      if (b[1].count !== a[1].count) return b[1].count - a[1].count;
      return b[1].lastActiveAt - a[1].lastActiveAt;
    });
  for (const [rt, stat] of rankedByUsage) {
    ordered.push({
      runtime: rt,
      recentCount: stat.count,
      lastActiveAt: stat.lastActiveAt,
      source: 'recent_usage',
    });
    seen.add(rt);
  }

  for (const rt of candidatePool) {
    if (seen.has(rt)) continue;
    ordered.push({ runtime: rt, recentCount: 0, lastActiveAt: 0, source: 'fallback' });
    seen.add(rt);
  }

  return ordered;
}

function maxSubscriptionUtilization(quota: RuntimeQuotaDto | undefined): number | null {
  if (!quota || quota.billing !== 'subscription' || !quota.supported || quota.windows.length === 0) {
    return null;
  }
  let max = 0;
  for (const w of quota.windows) {
    if (Number.isFinite(w.utilization) && w.utilization > max) max = w.utilization;
  }
  return max;
}

async function probeQuotaBounded(
  ctx: AppContext,
  runtimeId: string,
  budgetMs = QUOTA_PROBE_BUDGET_MS,
): Promise<RuntimeQuotaDto | undefined> {
  const cached = ctx.registry.cachedQuota?.(runtimeId);
  if (cached) return cached;
  if (typeof ctx.registry.quota !== 'function') return undefined;

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), budgetMs);
      timer.unref?.();
    });
    return await Promise.race([
      ctx.registry.quota(runtimeId, process.env).catch(() => undefined),
      timeout,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Select the runtime for a delegated child session.
 *
 * - Explicit `requested` runtime is always honored (validated against known & available).
 * - Otherwise walks `rankPreferredRuntimes` in order, skipping any subscription
 *   runtime whose quota utilization is >= 85% (remaining <= 15%).
 * - Fails open when a quota probe is unsupported / unavailable / timed out.
 * - If every candidate is a low-quota subscription runtime, picks the one with
 *   the highest remaining quota instead of failing.
 */
export async function selectRuntimeForDelegation(
  ctx: AppContext,
  workspaceId: string,
  options: { requested?: string; workspaceDefault?: string | null; quotaBudgetMs?: number } = {},
): Promise<RuntimeSelectionResult> {
  const known = new Set(ctx.registry.list().map((item) => item.id));
  const available = availableRuntimeIds(ctx);
  const availableSet = new Set(available);

  if (options.requested?.trim()) {
    const rt = options.requested.trim();
    if (!known.has(rt)) {
      throw new SpaceAdminError(`unknown runtime: ${rt}`, 'bad_request');
    }
    if (available.length > 0 && !availableSet.has(rt)) {
      throw new SpaceAdminError(
        `runtime "${rt}" is not available on this machine (available: ${available.join(', ')})`,
        'runtime_unavailable',
      );
    }
    return {
      runtime: rt,
      source: 'explicit',
      reason: `按显式指定选择引擎 ${rt}`,
      skippedLowQuota: [],
    };
  }

  const candidates = rankPreferredRuntimes(ctx, workspaceId, options.workspaceDefault);
  if (candidates.length === 0) {
    const fallback = options.workspaceDefault ?? 'builtin';
    return {
      runtime: fallback,
      source: 'fallback',
      reason: `默认回退引擎 ${fallback}`,
      skippedLowQuota: [],
    };
  }

  const skippedLowQuota: SkippedLowQuotaRuntime[] = [];
  for (const candidate of candidates) {
    const quota = await probeQuotaBounded(ctx, candidate.runtime, options.quotaBudgetMs);
    const maxUtil = maxSubscriptionUtilization(quota);
    if (maxUtil !== null && maxUtil >= LOW_QUOTA_UTILIZATION_PERCENT) {
      skippedLowQuota.push({
        runtime: candidate.runtime,
        maxUtilization: maxUtil,
        remainingPercent: Math.max(0, Math.round(100 - maxUtil)),
      });
      continue;
    }
    const skipNote =
      skippedLowQuota.length > 0
        ? `（已跳过低额度订阅：${skippedLowQuota.map((s) => `${s.runtime} 剩 ${s.remainingPercent}%`).join('、')}）`
        : '';
    const baseReason =
      candidate.source === 'workspace_default'
        ? `按空间默认引擎选择 ${candidate.runtime}`
        : candidate.source === 'recent_usage'
          ? `按最近 ${RECENT_USER_SESSION_WINDOW} 个会话习惯选择 ${candidate.runtime}（${candidate.recentCount} 次）`
          : `按可用顺位选择 ${candidate.runtime}`;
    return {
      runtime: candidate.runtime,
      source: candidate.source,
      reason: `${baseReason}${skipNote}`,
      skippedLowQuota,
    };
  }

  // Every candidate was a low-quota subscription runtime: choose the one with
  // the most remaining quota (lowest maxUtilization) so dispatch still succeeds.
  const best = [...skippedLowQuota].sort((a, b) => a.maxUtilization - b.maxUtilization)[0]!;
  return {
    runtime: best.runtime,
    source: 'lowest_quota_fallback',
    reason: `所有订阅引擎额度均低于 ${100 - LOW_QUOTA_UTILIZATION_PERCENT}%，已选择剩余相对最高的 ${best.runtime}（剩 ${best.remainingPercent}%）`,
    skippedLowQuota,
  };
}

/**
 * Synchronous preference + cached-quota summary for `buildSpaceAdminSnapshot`
 * (never triggers network/CLI I/O).
 */
export function summarizeRuntimePreferencesForSnapshot(
  ctx: AppContext,
  workspaceId: string,
  workspaceDefault?: string | null,
): string {
  const candidates = rankPreferredRuntimes(ctx, workspaceId, workspaceDefault);
  if (candidates.length === 0) return 'builtin';
  return candidates
    .map((c) => {
      const tags: string[] = [];
      if (c.source === 'workspace_default') tags.push('空间默认');
      if (c.recentCount > 0) tags.push(`近10会话${c.recentCount}次`);
      const maxUtil = maxSubscriptionUtilization(ctx.registry.cachedQuota?.(c.runtime));
      if (maxUtil !== null) {
        const rem = Math.max(0, Math.round(100 - maxUtil));
        tags.push(maxUtil >= LOW_QUOTA_UTILIZATION_PERCENT ? `剩${rem}%·低额度` : `剩${rem}%`);
      }
      return tags.length > 0 ? `${c.runtime}(${tags.join(',')})` : c.runtime;
    })
    .join(' → ');
}
