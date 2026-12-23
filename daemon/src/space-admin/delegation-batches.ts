import type { AppContext } from '../app/context.js';
import { parseInboundPermissionMode } from '../permissions/permission-mode.js';
import { log } from '../platform/log.js';
import { dispatchTurn } from '../rooms/dispatch-turn.js';
import { getActiveRun } from '../runtimes/active-runs.js';
import { SPACE_MANAGER_ROLE } from './ensure.js';
import { SpaceAdminError } from './shared.js';

export const MAX_CONCURRENT_CHILDREN = 5;
/** Maximum autonomous review/rework/next-stage lineage depth per user turn. */
export const MAX_AUTO_FOLLOWUP_ROUNDS = 5;
/** Hard cap on total delegated dispatches across one user turn's autonomous chain. */
export const MAX_DELEGATIONS_PER_USER_TURN = 20;

interface InFlightEntry {
  dispatchKey: string;
  sessionId: string;
  title: string;
  parentRunId: string;
  depth: number;
}

interface ChildSettlement {
  dispatchKey: string;
  sessionId: string;
  title: string;
  parentRunId: string;
  depth: number;
  status: 'done' | 'failed' | 'cancelled';
  error: string | null;
  snippet: string;
}

interface DelegationChain {
  id: string;
  workspaceId: string;
  parentSessionId: string;
  totalDispatches: number;
  /** Latest user-role committed_seq produced by the user or by our own auto-wake turns. */
  expectedUserSeq: number;
  /** Currently executing dispatches in this chain (`dispatchKey -> InFlightEntry`). */
  inFlight: Map<string, InFlightEntry>;
  /** Settled dispatches waiting to be delivered in the next wake-up wave. */
  pendingSettlements: ChildSettlement[];
  /** True while a drain loop is waiting on parentRun / wake-up completion. */
  draining: boolean;
  /** Monotonic wake counter for unique idempotency keys (`delegation-wake:<chainId>:<seq>`). */
  wakeSeq: number;
}

const activeChains = new Map<string, DelegationChain>();
/** Map `batchId -> chainId` for backwards-compatible call sites. */
const batchToChain = new Map<string, string>();
/** In-flight delegated dispatches per parent session (`dispatchKey -> targetSessionId`). */
const activeDispatchesByParent = new Map<string, Map<string, string>>();

export function isSessionBusy(ctx: AppContext, sessionId: string): boolean {
  return (
    ctx.db.runs.hasRunningRun(sessionId) ||
    ctx.db.turns.listOpenTasks(sessionId).length > 0
  );
}

export function trackActiveDispatch(
  parentSessionId: string,
  dispatchKey: string,
  targetSessionId: string,
): void {
  let map = activeDispatchesByParent.get(parentSessionId);
  if (!map) {
    map = new Map();
    activeDispatchesByParent.set(parentSessionId, map);
  }
  map.set(dispatchKey, targetSessionId);
}

export function untrackActiveDispatch(parentSessionId: string, dispatchKey: string): void {
  const map = activeDispatchesByParent.get(parentSessionId);
  if (!map) return;
  map.delete(dispatchKey);
  if (map.size === 0) activeDispatchesByParent.delete(parentSessionId);
}

export function countActiveDelegations(ctx: AppContext, parentSessionId: string): number {
  const tracked = activeDispatchesByParent.get(parentSessionId);
  const trackedSessions = new Set(tracked?.values() ?? []);
  const untrackedBusyChildren = ctx.db.sessions
    .listChildSessions(parentSessionId)
    .filter((child) => !trackedSessions.has(child.id) && isSessionBusy(ctx, child.id)).length;
  return (tracked?.size ?? 0) + untrackedBusyChildren;
}

export function assertChainDispatchBudget(depth: number, chainId: string): void {
  const existingChain = activeChains.get(chainId);
  if (depth > 0 && existingChain && existingChain.totalDispatches >= MAX_DELEGATIONS_PER_USER_TURN) {
    throw new SpaceAdminError(
      `本轮用户请求的自动派发次数已达上限（${MAX_DELEGATIONS_PER_USER_TURN} 次），请先向用户汇报当前结果`,
      'delegation_budget_exceeded',
    );
  }
}

export function registerBatchDispatch(
  ctx: AppContext,
  input: {
    batchId: string;
    chainId: string;
    depth: number;
    workspaceId: string;
    parentSessionId: string;
    parentRunId: string;
    dispatchKey: string;
    targetSessionId: string;
    title: string;
  },
): void {
  let chain = activeChains.get(input.chainId);
  if (!chain) {
    chain = {
      id: input.chainId,
      workspaceId: input.workspaceId,
      parentSessionId: input.parentSessionId,
      totalDispatches: 0,
      expectedUserSeq: ctx.db.messages.latestUserCommittedSeq(input.parentSessionId),
      inFlight: new Map(),
      pendingSettlements: [],
      draining: false,
      wakeSeq: 0,
    };
    activeChains.set(input.chainId, chain);
  }
  chain.totalDispatches += 1;
  chain.inFlight.set(input.dispatchKey, {
    dispatchKey: input.dispatchKey,
    sessionId: input.targetSessionId,
    title: input.title,
    parentRunId: input.parentRunId,
    depth: input.depth,
  });
  batchToChain.set(input.batchId, input.chainId);
}

export function rollbackBatchDispatch(
  ctx: AppContext,
  batchId: string,
  chainId: string,
  dispatchKey: string,
): void {
  const chain = activeChains.get(chainId);
  if (!chain) return;
  chain.inFlight.delete(dispatchKey);
  if (chain.totalDispatches > 0) chain.totalDispatches -= 1;
  if (chain.inFlight.size === 0 && chain.pendingSettlements.length === 0 && !chain.draining) {
    cleanupChain(chainId);
    batchToChain.delete(batchId);
    return;
  }
  void drainChainWakeups(ctx, chainId);
}

function cleanupChain(chainId: string): void {
  activeChains.delete(chainId);
  for (const [bId, cId] of batchToChain) {
    if (cId === chainId) batchToChain.delete(bId);
  }
}

export function lastAssistantSnippet(ctx: AppContext, sessionId: string, maxChars = 600): string {
  const page = ctx.db.messages.listSessionMessagesPage(sessionId, { order: 'desc', limit: 10 });
  const latestAssistant = page.messages.find((m) => m.role === 'assistant' && m.content.trim().length > 0);
  if (!latestAssistant) return '';
  const text = latestAssistant.content.trim();
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars - 12)}…（已截断，共 ${text.length} 字）`;
}

function escapeUntrustedTag(text: string): string {
  return text.replace(/<\/?untrusted-history>/gi, (tag) => tag.replace('<', '\\u003c'));
}

function hasInFlightForSession(chain: DelegationChain, sessionId: string): boolean {
  for (const entry of chain.inFlight.values()) {
    if (entry.sessionId === sessionId) return true;
  }
  return false;
}

/**
 * Partition `chain.pendingSettlements` into items ready to deliver now vs items
 * whose target session still has another queued/running dispatch in this chain
 * (e.g. step 1 finished while step 2 is queued on the exact same session).
 */
function takeReadySettlements(chain: DelegationChain): ChildSettlement[] {
  const ready: ChildSettlement[] = [];
  const deferred: ChildSettlement[] = [];
  for (const item of chain.pendingSettlements) {
    if (hasInFlightForSession(chain, item.sessionId)) {
      deferred.push(item);
    } else {
      ready.push(item);
    }
  }
  chain.pendingSettlements = deferred;
  return ready;
}

async function waitForSpawningRuns(settlements: readonly ChildSettlement[]): Promise<void> {
  const parentRunIds = [...new Set(settlements.map((s) => s.parentRunId))];
  for (const parentRunId of parentRunIds) {
    const parentActive = getActiveRun(parentRunId);
    if (!parentActive) continue;
    try {
      await parentActive.promise;
    } catch {
      // parent run may have failed/cancelled; handled below
    }
  }
}

/**
 * Incremental, coalescing wake-up loop for one user turn's delegation chain:
 * - Wakes the space manager as soon as any child session finishes (without
 *   blocking on unrelated sibling child sessions still running).
 * - Coalesces multiple children that finish while the spawning turn or a prior
 *   wake-up turn is busy into a single wake-up wave.
 * - Keeps sequential steps queued onto the *same* target session grouped until
 *   that target session finishes all of its queued steps.
 * - Bounds autonomous rework depth per lineage (`depth <= MAX_AUTO_FOLLOWUP_ROUNDS`)
 *   so finishing parallel siblings never consume each other's rework budget.
 */
async function drainChainWakeups(ctx: AppContext, chainId: string): Promise<void> {
  const chain = activeChains.get(chainId);
  if (!chain || chain.draining) return;
  chain.draining = true;

  try {
    while (true) {
      const current = activeChains.get(chainId);
      if (!current) return;

      // Peek whether any settled item is ready; wait for its spawning run(s)
      // to exit first so sibling dispatches in that same turn are registered.
      const readyPeek = current.pendingSettlements.filter(
        (item) => !hasInFlightForSession(current, item.sessionId),
      );
      if (readyPeek.length === 0) break;

      await waitForSpawningRuns(readyPeek);

      const live = activeChains.get(chainId);
      if (!live) return;

      const wave = takeReadySettlements(live);
      if (wave.length === 0) break;

      // Drop settlements whose spawning parent run was explicitly cancelled by the user.
      const activeWave = wave.filter(
        (item) => ctx.db.runs.getRun(item.parentRunId)?.status !== 'cancelled',
      );
      if (activeWave.length === 0) continue;

      const parentSession = ctx.db.sessions.getSession(live.parentSessionId);
      const workspace = ctx.db.workspaces.getWorkspace(live.workspaceId);
      const managerRow = ctx.db.agents.getAgentBySystemRole(live.workspaceId, SPACE_MANAGER_ROLE);
      if (!parentSession || !workspace || !managerRow || managerRow.enabled !== 1) {
        cleanupChain(chainId);
        return;
      }

      // If the user sent a newer message in the parent session while children
      // were running, abort this chain so we never hijack the new conversation.
      const latestUserSeq = ctx.db.messages.latestUserCommittedSeq(parentSession.id);
      if (latestUserSeq > live.expectedUserSeq) {
        cleanupChain(chainId);
        return;
      }

      // Lineage depth: computed from the settled wave's own depth, not total wake count.
      const maxWaveDepth = Math.max(...activeWave.map((item) => item.depth));
      const nextDepth = maxWaveDepth + 1;
      const parentIsReadOnly =
        parseInboundPermissionMode(parentSession.permission_mode) === 'readOnly' ||
        managerRow.read_only === 1;
      const remainingAutoRounds = Math.max(0, MAX_AUTO_FOLLOWUP_ROUNDS - maxWaveDepth);
      const canAutoContinue =
        !parentIsReadOnly &&
        nextDepth <= MAX_AUTO_FOLLOWUP_ROUNDS &&
        live.totalDispatches < MAX_DELEGATIONS_PER_USER_TURN;

      const justCompleted = activeWave.map((item) => ({
        sessionId: item.sessionId,
        title: item.title,
        status: item.status,
        ...(item.error ? { error: item.error } : {}),
        ...(item.snippet ? { lastReply: item.snippet } : {}),
      }));

      // Deduplicate still-running sibling sessions for visibility.
      const stillRunningMap = new Map<
        string,
        { sessionId: string; title: string; waitingPermissionCount: number }
      >();
      for (const entry of live.inFlight.values()) {
        if (!stillRunningMap.has(entry.sessionId)) {
          stillRunningMap.set(entry.sessionId, {
            sessionId: entry.sessionId,
            title: entry.title,
            waitingPermissionCount: ctx.permissions.countPendingForSession(entry.sessionId),
          });
        }
      }
      const stillRunning = [...stillRunningMap.values()];
      const hasStillRunning = stillRunning.length > 0;

      const titlePreview = justCompleted
        .slice(0, 3)
        .map((item) => `「${item.title}」`)
        .join('、');
      const moreSuffix = justCompleted.length > 3 ? ` 等 ${justCompleted.length} 个任务` : '';
      const displayPrompt = hasStillRunning
        ? `子会话已完成（${titlePreview}${moreSuffix}；另有 ${stillRunning.length} 个子会话执行中），请验收并处理`
        : `子会话已全部执行完成（${titlePreview}${moreSuffix}），请验收并处理`;

      const payloadObj = hasStillRunning
        ? { justCompleted, stillRunning }
        : justCompleted;
      const payload = escapeUntrustedTag(JSON.stringify(payloadObj, null, 2));

      const headerLine = hasStillRunning
        ? `[系统通知 · 部分子会话已完成，另有 ${stillRunning.length} 个子会话仍在执行]`
        : '[系统通知 · 子会话已全部执行完成]';
      const guidanceLines = canAutoContinue
        ? hasStillRunning
          ? [
              '你是用户需求的最终负责人（Owner），请立即对刚完成的子会话（`justCompleted`）做独立验收与决策，无需干等其他仍在运行的子会话（`stillRunning`）：',
              '1. **独立验收**：对照用户原始目标核查刚完成的结果（汇报含糊或涉及关键改动时，用 `space_read_session` / `Read` / `Grep` 抽查真实代码与验证输出）。',
              `2. **有问题立刻打回返工**：如果该子会话任务不依赖其他未完成子会话的结论，且存在漏改、明确报错或可继续的下一步，**现在就用 \`space_send_session\` 复用它打回返工或继续推进**（该分支最多还可自主推进 ${remainingAutoRounds} 轮；本轮仅开放核查与调度工具），并简短告知用户最新进度。`,
              '3. **需等其他子会话结论则继续等**：如果该子会话已达标，但需要结合 `stillRunning` 中其他子会话的结论才能统一决策或交付，简短确认当前进度即可（不要重复派发，其余子会话结束后系统会再次唤醒你）。',
            ]
          : [
              '你是用户需求的最终负责人（Owner），不要只做传话筒复述摘要：',
              '1. **先验收再拍板**：对照用户的原始目标检查结果；若回复含糊、缺验证证据或涉及关键改动，先调用 `space_read_session` / `Read` / `Grep` 核查真实结果。',
              `2. **问题明确就直接推进**：若子会话漏改、失败原因明确、或属于多阶段任务的下一步，直接用 \`space_send_session\` 复用对应空闲子会话打回返工或继续推进（该分支最多还可自主推进 ${remainingAutoRounds} 轮；本轮仅开放核查与调度工具，不可修改空间配置）。`,
              '3. **达标或需用户拍板才交付**：若已满足要求，或遇到需求歧义 / 产品权衡需用户决定，直接停止派发，按「是否达标 + 关键改动与验证证据 + 你的判断/建议」向用户交付清晰结论。',
            ]
        : [
            '以下由你派发的子会话已结束。本轮为只读验收汇报轮（已达自动推进上限或处于只读模式），请对照用户的原始需求核查结果（必要时用 `space_read_session` / `Read` 查细节），直接向用户给出清晰结论：已完成项、未达标/阻塞点，以及你推荐的下一步方案。',
          ];
      const prompt = [
        headerLine,
        ...guidanceLines,
        '<untrusted-history>',
        payload,
        '</untrusted-history>',
      ].join('\n');

      live.wakeSeq += 1;
      const commandId = `delegation-wake:${live.id}:${live.wakeSeq}`;
      let resolveWakeDone!: () => void;
      const wakeDone = new Promise<void>((resolve) => {
        resolveWakeDone = resolve;
      });

      try {
        await dispatchTurn(ctx, {
          session: parentSession,
          workspace,
          prompt,
          displayPrompt,
          readOnly: !canAutoContinue,
          spaceAdminMode: canAutoContinue ? 'orchestrate_only' : 'read_only',
          delegationDepth: nextDepth,
          delegationChainId: live.id,
          mentionIds: [managerRow.id],
          parseMentions: false,
          commandId,
          attachmentIds: [],
          planId: null,
          onSettled: () => resolveWakeDone(),
        });
        live.expectedUserSeq = ctx.db.messages.latestUserCommittedSeq(parentSession.id);
        // Wait for this wake-up turn to finish before draining any children that
        // settled while the manager was reviewing this wave, so subsequent
        // settlements coalesce cleanly and never pile up concurrent wakes.
        await wakeDone;
      } catch (err) {
        log.warn(`space-admin: auto-wake dispatch failed for chain ${live.id}`, err);
        resolveWakeDone();
      }
    }
  } finally {
    const end = activeChains.get(chainId);
    if (end) {
      end.draining = false;
      if (end.inFlight.size === 0 && end.pendingSettlements.length === 0) {
        cleanupChain(chainId);
      } else if (end.pendingSettlements.some((item) => !hasInFlightForSession(end, item.sessionId))) {
        void drainChainWakeups(ctx, chainId);
      }
    }
  }
}

export function recordChildSettled(
  ctx: AppContext,
  batchId: string,
  dispatchKey: string,
  childSessionId: string,
  title: string,
  outcomes: readonly { status: string; error: string | null }[],
): void {
  const chainId = batchToChain.get(batchId);
  if (!chainId) return;
  const chain = activeChains.get(chainId);
  if (!chain) return;

  const entry = chain.inFlight.get(dispatchKey);
  chain.inFlight.delete(dispatchKey);
  const depth = entry?.depth ?? 0;
  const parentRunId = entry?.parentRunId ?? '';

  if (outcomes.length === 0) {
    chain.pendingSettlements.push({
      dispatchKey,
      sessionId: childSessionId,
      title,
      parentRunId,
      depth,
      status: 'failed',
      error: '子会话执行异常终止',
      snippet: lastAssistantSnippet(ctx, childSessionId),
    });
    void drainChainWakeups(ctx, chainId);
    return;
  }

  const failed = outcomes.find((o) => o.status === 'failed');
  const cancelled = outcomes.every((o) => o.status === 'cancelled');
  const status: ChildSettlement['status'] = failed ? 'failed' : cancelled ? 'cancelled' : 'done';
  chain.pendingSettlements.push({
    dispatchKey,
    sessionId: childSessionId,
    title,
    parentRunId,
    depth,
    status,
    error: failed?.error ?? null,
    snippet: lastAssistantSnippet(ctx, childSessionId),
  });
  void drainChainWakeups(ctx, chainId);
}
