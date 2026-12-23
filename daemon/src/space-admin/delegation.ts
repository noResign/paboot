import { randomUUID } from 'node:crypto';
import type { AppContext } from '../app/context.js';
import {
  addToSession,
  adoptLeader,
  backendFor,
  ensureThread,
  getLeader,
  ROOM_MAX_MEMBERS,
  type Agent,
} from '../agents/index.js';
import {
  parseInboundPermissionMode,
  stricterPermissionMode,
  type ProductPermissionMode,
} from '../permissions/permission-mode.js';
import { resolveEffectivePermissionMode } from '../permissions/security-profile.js';
import { log } from '../platform/log.js';
import { dispatchTurn } from '../rooms/dispatch-turn.js';
import { getActiveRun } from '../runtimes/active-runs.js';
import {
  canonicalizeExistingDirectory,
  workspaceContainsAny,
  workspaceRoots,
} from '../workspaces/workspace-service.js';
import { SPACE_MANAGER_ROLE } from './ensure.js';
import { SpaceAdminError, requireWorkspace, resolveWorkspaceBot } from './shared.js';

export const MAX_CONCURRENT_CHILDREN = 5;

interface ChildSettlement {
  sessionId: string;
  title: string;
  status: 'done' | 'failed' | 'cancelled';
  error: string | null;
  snippet: string;
}

interface DelegationBatch {
  id: string;
  workspaceId: string;
  parentSessionId: string;
  parentRunId: string;
  /** Unique per-dispatch keys so multiple sends to the same session never collapse. */
  entryKeys: Set<string>;
  settled: Map<string, ChildSettlement>;
  summaryTriggered: boolean;
}

const activeBatches = new Map<string, DelegationBatch>();
/** In-flight delegated dispatches per parent session (`dispatchKey -> targetSessionId`). */
const activeDispatchesByParent = new Map<string, Map<string, string>>();

function trackActiveDispatch(parentSessionId: string, dispatchKey: string, targetSessionId: string): void {
  let map = activeDispatchesByParent.get(parentSessionId);
  if (!map) {
    map = new Map();
    activeDispatchesByParent.set(parentSessionId, map);
  }
  map.set(dispatchKey, targetSessionId);
}

function untrackActiveDispatch(parentSessionId: string, dispatchKey: string): void {
  const map = activeDispatchesByParent.get(parentSessionId);
  if (!map) return;
  map.delete(dispatchKey);
  if (map.size === 0) activeDispatchesByParent.delete(parentSessionId);
}

function countActiveDelegations(ctx: AppContext, parentSessionId: string): number {
  const tracked = activeDispatchesByParent.get(parentSessionId);
  const trackedSessions = new Set(tracked?.values() ?? []);
  const untrackedBusyChildren = ctx.db.sessions
    .listChildSessions(parentSessionId)
    .filter((child) => !trackedSessions.has(child.id) && isSessionBusy(ctx, child.id)).length;
  return (tracked?.size ?? 0) + untrackedBusyChildren;
}

function getOrCreateBatch(
  batchId: string,
  workspaceId: string,
  parentSessionId: string,
  parentRunId: string,
): DelegationBatch {
  const existing = activeBatches.get(batchId);
  if (existing) return existing;
  const created: DelegationBatch = {
    id: batchId,
    workspaceId,
    parentSessionId,
    parentRunId,
    entryKeys: new Set(),
    settled: new Map(),
    summaryTriggered: false,
  };
  activeBatches.set(batchId, created);
  return created;
}

function lastAssistantSnippet(ctx: AppContext, sessionId: string, maxChars = 600): string {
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

async function maybeTriggerBatchSummary(ctx: AppContext, batchId: string): Promise<void> {
  const batch = activeBatches.get(batchId);
  if (!batch || batch.summaryTriggered) return;
  if (batch.settled.size < batch.entryKeys.size) return;

  // Wait for the parent space-manager run that spawned this batch to exit so
  // every sibling child created in that same run is registered and we never
  // race against the parent's own turn.
  const parentActive = getActiveRun(batch.parentRunId);
  if (parentActive) {
    try {
      await parentActive.promise;
    } catch {
      // parent run may have failed/cancelled; still re-check batch below
    }
  }

  const latest = activeBatches.get(batchId);
  if (!latest || latest.summaryTriggered) return;
  if (latest.settled.size < latest.entryKeys.size) return;

  // If the user explicitly cancelled the parent run that spawned this batch,
  // respect the cancellation and do not wake up the space manager again.
  const parentRunRow = ctx.db.runs.getRun(latest.parentRunId);
  if (parentRunRow?.status === 'cancelled') {
    activeBatches.delete(batchId);
    return;
  }

  const parentSession = ctx.db.sessions.getSession(latest.parentSessionId);
  const workspace = ctx.db.workspaces.getWorkspace(latest.workspaceId);
  const managerRow = ctx.db.agents.getAgentBySystemRole(latest.workspaceId, SPACE_MANAGER_ROLE);
  if (!parentSession || !workspace || !managerRow || managerRow.enabled !== 1) {
    activeBatches.delete(batchId);
    return;
  }

  latest.summaryTriggered = true;
  activeBatches.delete(batchId);

  const summaryItems = [...latest.settled.values()].map((item) => ({
    sessionId: item.sessionId,
    title: item.title,
    status: item.status,
    ...(item.error ? { error: item.error } : {}),
    ...(item.snippet ? { lastReply: item.snippet } : {}),
  }));

  const titlePreview = summaryItems
    .slice(0, 3)
    .map((item) => `「${item.title}」`)
    .join('、');
  const moreSuffix = summaryItems.length > 3 ? ` 等 ${summaryItems.length} 个任务` : '';
  const displayPrompt = `子会话已全部执行完成（${titlePreview}${moreSuffix}），请汇总结果`;

  const payload = escapeUntrustedTag(JSON.stringify(summaryItems, null, 2));
  const prompt = [
    '[系统通知 · 子会话已全部执行完成]',
    '以下由你派发的子会话已全部结束，请向用户简洁汇总每个子会话的完成情况、关键改动/结论，以及如有失败或待处理事项的下一步建议（需要看完整细节可调用 `space_read_session`）。',
    '注意：本轮为只读汇总轮，仅向用户汇报总结与建议。',
    '<untrusted-history>',
    payload,
    '</untrusted-history>',
  ].join('\n');

  try {
    await dispatchTurn(ctx, {
      session: parentSession,
      workspace,
      prompt,
      displayPrompt,
      // Hard read-only guard: auto-summary turns can read details via
      // `space_read_session` / `Read`, but can NEVER mutate config or trigger
      // further delegation loops even under prompt injection.
      readOnly: true,
      mentionIds: [managerRow.id],
      parseMentions: false,
      commandId: `delegation-summary:${batchId}`,
      attachmentIds: [],
      planId: null,
    });
  } catch (err) {
    log.warn(`space-admin: auto-summary dispatch failed for batch ${batchId}`, err);
  }
}

function recordChildSettled(
  ctx: AppContext,
  batchId: string,
  dispatchKey: string,
  childSessionId: string,
  title: string,
  outcomes: readonly { status: string; error: string | null }[],
): void {
  const batch = activeBatches.get(batchId);
  if (!batch) return;
  if (outcomes.length === 0) {
    batch.settled.set(dispatchKey, {
      sessionId: childSessionId,
      title,
      status: 'failed',
      error: '子会话执行异常终止',
      snippet: lastAssistantSnippet(ctx, childSessionId),
    });
    void maybeTriggerBatchSummary(ctx, batchId);
    return;
  }
  const failed = outcomes.find((o) => o.status === 'failed');
  const cancelled = outcomes.every((o) => o.status === 'cancelled');
  const status: ChildSettlement['status'] = failed ? 'failed' : cancelled ? 'cancelled' : 'done';
  batch.settled.set(dispatchKey, {
    sessionId: childSessionId,
    title,
    status,
    error: failed?.error ?? null,
    snippet: lastAssistantSnippet(ctx, childSessionId),
  });
  void maybeTriggerBatchSummary(ctx, batchId);
}

function isSessionBusy(ctx: AppContext, sessionId: string): boolean {
  return (
    ctx.db.runs.hasRunningRun(sessionId) ||
    ctx.db.turns.listOpenTasks(sessionId).length > 0
  );
}

function availableRuntimeIds(ctx: AppContext): string[] {
  return ctx.registry
    .list()
    .filter((item) => ctx.registry.detection(item.id)?.available === true)
    .map((item) => item.id);
}

function resolveAvailableRuntime(ctx: AppContext, requested?: string, workspaceDefault?: string | null): string {
  const known = new Set(ctx.registry.list().map((item) => item.id));
  const available = availableRuntimeIds(ctx);
  const availableSet = new Set(available);

  if (requested?.trim()) {
    const rt = requested.trim();
    if (!known.has(rt)) {
      throw new SpaceAdminError(`unknown runtime: ${rt}`, 'bad_request');
    }
    if (available.length > 0 && !availableSet.has(rt)) {
      throw new SpaceAdminError(
        `runtime "${rt}" is not available on this machine (available: ${available.join(', ')})`,
        'runtime_unavailable',
      );
    }
    return rt;
  }

  if (workspaceDefault && known.has(workspaceDefault) && (available.length === 0 || availableSet.has(workspaceDefault))) {
    return workspaceDefault;
  }
  if (available.length > 0) return available[0]!;
  return workspaceDefault ?? 'builtin';
}

function assertBotRuntimeAvailable(ctx: AppContext, bot: Agent): string {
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

export interface CreateDelegatedSessionInput {
  workspaceId: string;
  parentSessionId: string;
  parentRunId: string;
  /** Effective permission mode of the parent run (already clamped by parent Bot ceiling/readOnly). */
  parentPermissionMode?: ProductPermissionMode;
  title: string;
  prompt: string;
  bot?: string;
  members?: string[];
  runtime?: string;
  cwd?: string;
  permissionMode?: string;
  autoSummarize?: boolean;
}

export async function createDelegatedSession(
  ctx: AppContext,
  input: CreateDelegatedSessionInput,
) {
  const workspace = requireWorkspace(ctx, input.workspaceId);
  const parentSession = ctx.db.sessions.getSession(input.parentSessionId);
  if (!parentSession || parentSession.workspace_id !== workspace.id) {
    throw new SpaceAdminError('parent session not found in this workspace', 'session_not_found');
  }
  if (parentSession.parent_session_id) {
    throw new SpaceAdminError('子会话不能继续派生新的子会话', 'recursion_blocked');
  }

  const title = input.title.trim().slice(0, 80);
  if (!title) throw new SpaceAdminError('title is required', 'bad_request');
  const prompt = input.prompt.trim();
  if (!prompt) throw new SpaceAdminError('prompt is required', 'bad_request');

  const activeCount = countActiveDelegations(ctx, parentSession.id);
  if (activeCount >= MAX_CONCURRENT_CHILDREN) {
    throw new SpaceAdminError(
      `当前已有 ${activeCount} 个正在运行的子会话/派发任务（上限 ${MAX_CONCURRENT_CHILDREN}），请等待部分完成后再派发`,
      'too_many_active_children',
    );
  }

  let selectedBot: Agent | null = null;
  let runtime: string;
  if (input.bot?.trim()) {
    selectedBot = resolveWorkspaceBot(ctx, workspace.id, input.bot);
    if (selectedBot.systemRole === SPACE_MANAGER_ROLE) {
      throw new SpaceAdminError('不能把任务派发给空间管家自身', 'recursion_blocked');
    }
    if (selectedBot.kind === 'peer') {
      throw new SpaceAdminError(
        `远端 Bot「${selectedBot.name}」不能作为新子会话的主答，请用 space_send_session(bot: "${selectedBot.name}") 走其 1:1 会话，或将其放入 members 与本地主答协作`,
        'peer_cannot_be_leader',
      );
    }
    if (!selectedBot.enabled) {
      throw new SpaceAdminError(`目标 Bot「${selectedBot.name}」已停用`, 'bot_disabled');
    }
    runtime = assertBotRuntimeAvailable(ctx, selectedBot);
    if (input.runtime?.trim() && input.runtime.trim() !== runtime) {
      throw new SpaceAdminError(
        `Bot「${selectedBot.name}」固定使用引擎 "${runtime}"，不能同时指定不同的 runtime "${input.runtime.trim()}"；如需按引擎新建子会话请省略 bot`,
        'bad_request',
      );
    }
  } else {
    runtime = resolveAvailableRuntime(ctx, input.runtime, workspace.default_runtime);
  }

  const extraMembers: Agent[] = [];
  const seenMemberIds = new Set<string>(selectedBot ? [selectedBot.id] : []);
  for (const rawMember of input.members ?? []) {
    const member = resolveWorkspaceBot(ctx, workspace.id, rawMember);
    if (member.systemRole === SPACE_MANAGER_ROLE) {
      throw new SpaceAdminError('不能把空间管家自身加入子会话成员', 'recursion_blocked');
    }
    if (!member.enabled) {
      throw new SpaceAdminError(`目标 Bot「${member.name}」已停用`, 'bot_disabled');
    }
    assertBotRuntimeAvailable(ctx, member);
    if (!seenMemberIds.has(member.id)) {
      seenMemberIds.add(member.id);
      extraMembers.push(member);
    }
  }
  // Room holds 1 leader (selectedBot or implicit runtime leader) + extraMembers.
  if (1 + extraMembers.length > ROOM_MAX_MEMBERS) {
    throw new SpaceAdminError(
      `子会话成员总数不能超过房间上限 ${ROOM_MAX_MEMBERS} 人`,
      'room_full',
    );
  }

  // Resolve cwd strictly inside workspace roots.
  const roots = workspaceRoots(ctx.db, workspace);
  let cwd = selectedBot?.cwd ?? workspace.path;
  if (input.cwd?.trim()) {
    const candidate = canonicalizeExistingDirectory(input.cwd.trim());
    if (!workspaceContainsAny(roots, candidate)) {
      throw new SpaceAdminError(`cwd must stay inside workspace roots: ${input.cwd}`, 'path_outside_workspace');
    }
    cwd = candidate;
  }

  // Child permissionMode can NEVER exceed the parent run's effective permissionMode
  // (which already reflects parent session mode, parent Bot ceiling/readOnly, and
  // daemon security profile) nor the selected local target Bot's own ceiling.
  const sessionStoredMode: ProductPermissionMode =
    parseInboundPermissionMode(parentSession.permission_mode) ?? 'auto';
  const parentEffectiveMode: ProductPermissionMode = input.parentPermissionMode
    ? stricterPermissionMode(sessionStoredMode, input.parentPermissionMode)
    : sessionStoredMode;
  let childMode: ProductPermissionMode = parentEffectiveMode;
  if (input.permissionMode !== undefined) {
    const requested = parseInboundPermissionMode(input.permissionMode);
    if (!requested) {
      throw new SpaceAdminError(`invalid permissionMode: ${input.permissionMode}`, 'bad_request');
    }
    childMode = stricterPermissionMode(parentEffectiveMode, requested);
  }
  if (selectedBot && !selectedBot.isImplicit && selectedBot.kind !== 'peer') {
    const targetCeiling: ProductPermissionMode = selectedBot.readOnly
      ? 'readOnly'
      : selectedBot.permissionCeiling;
    childMode = stricterPermissionMode(childMode, targetCeiling);
  }
  childMode = resolveEffectivePermissionMode(childMode, ctx.builtinConfig);

  const autoSummarize = input.autoSummarize !== false;
  const batchId = autoSummarize ? `batch_${input.parentRunId}` : null;

  const sessionId = randomUUID();
  const createdSession = ctx.db.sessions.createSession({
    id: sessionId,
    runtime,
    workspaceId: workspace.id,
    permissionMode: childMode,
    cwd,
    title,
    kind: 'chat',
    directAgentId: null,
    parentSessionId: parentSession.id,
    delegationBatchId: batchId,
  });

  const explicitCwd = Boolean(input.cwd?.trim());
  const dispatchKey = randomUUID();
  let dispatched: Awaited<ReturnType<typeof dispatchTurn>>;
  try {
    if (selectedBot) {
      adoptLeader(ctx.db, { id: createdSession.id, workspaceId: workspace.id }, selectedBot);
      if (explicitCwd) {
        const leaderThread = ensureThread(ctx.db, createdSession, selectedBot, workspace);
        if (leaderThread.cwd !== cwd) {
          ctx.db.agents.updateAgentThread(leaderThread.id, { cwd });
        }
      }
    }
    for (const member of extraMembers) {
      addToSession(ctx.db, { id: createdSession.id, workspaceId: workspace.id }, member.id);
      if (explicitCwd && !member.cwd && member.kind !== 'peer') {
        const memberThread = ensureThread(ctx.db, createdSession, member, workspace);
        if (memberThread.cwd !== cwd) {
          ctx.db.agents.updateAgentThread(memberThread.id, { cwd });
        }
      }
    }

    trackActiveDispatch(parentSession.id, dispatchKey, createdSession.id);
    if (batchId) {
      const batch = getOrCreateBatch(batchId, workspace.id, parentSession.id, input.parentRunId);
      batch.entryKeys.add(dispatchKey);
    }

    const sessionLeader = selectedBot ?? getLeader(ctx.db, createdSession.id);
    const targetMentionIds =
      extraMembers.length > 0
        ? [...(sessionLeader ? [sessionLeader.id] : []), ...extraMembers.map((m) => m.id)]
        : selectedBot
          ? [selectedBot.id]
          : [];

    dispatched = await dispatchTurn(ctx, {
      session: createdSession,
      workspace,
      prompt,
      mentionIds: targetMentionIds,
      // Disable free-text `@` parsing so prompt text like `@空间管家` can never
      // self-summon the space manager; explicit `bot`/`members` are already resolved above.
      parseMentions: false,
      commandId: null,
      attachmentIds: [],
      planId: null,
      onSettled: (outcomes) => {
        untrackActiveDispatch(parentSession.id, dispatchKey);
        if (batchId) {
          recordChildSettled(ctx, batchId, dispatchKey, createdSession.id, title, outcomes);
        }
      },
    });
  } catch (err) {
    untrackActiveDispatch(parentSession.id, dispatchKey);
    if (batchId) {
      const batch = activeBatches.get(batchId);
      if (batch) {
        batch.entryKeys.delete(dispatchKey);
        if (batch.entryKeys.size === 0) activeBatches.delete(batchId);
        else void maybeTriggerBatchSummary(ctx, batchId);
      }
    }
    ctx.db.sessions.deleteSession(createdSession.id);
    throw err;
  }

  ctx.db.misc.audit(
    'space_admin_create_session',
    JSON.stringify({
      parentSessionId: parentSession.id,
      childSessionId: createdSession.id,
      title,
      runtime,
      botId: selectedBot?.id ?? null,
      cwd,
      permissionMode: childMode,
      batchId,
    }),
  );

  return {
    sessionId: createdSession.id,
    parentSessionId: parentSession.id,
    title,
    bot: selectedBot ? { id: selectedBot.id, name: selectedBot.name } : null,
    runtime,
    cwd,
    permissionMode: childMode,
    turnId: dispatched.turnId,
    status: 'running' as const,
    autoSummarize,
    delegationBatchId: batchId,
  };
}

export async function sendToWorkspaceSession(
  ctx: AppContext,
  input: {
    workspaceId: string;
    currentSessionId: string;
    currentRunId: string;
    parentPermissionMode?: ProductPermissionMode;
    targetSessionId?: string;
    bot?: string;
    prompt: string;
    mentions?: string[];
    autoSummarize?: boolean;
  },
) {
  const workspace = requireWorkspace(ctx, input.workspaceId);
  const parentSession = ctx.db.sessions.getSession(input.currentSessionId);
  if (parentSession?.parent_session_id) {
    throw new SpaceAdminError('子会话不能继续向其他会话派发任务', 'recursion_blocked');
  }
  const prompt = input.prompt.trim();
  if (!prompt) throw new SpaceAdminError('prompt is required', 'bad_request');

  const activeCount = countActiveDelegations(ctx, input.currentSessionId);
  if (activeCount >= MAX_CONCURRENT_CHILDREN) {
    throw new SpaceAdminError(
      `当前已有 ${activeCount} 个正在运行的子会话/派发任务（上限 ${MAX_CONCURRENT_CHILDREN}），请等待部分完成后再派发`,
      'too_many_active_children',
    );
  }

  const managerRow = ctx.db.agents.getAgentBySystemRole(workspace.id, SPACE_MANAGER_ROLE);
  const parentStoredMode: ProductPermissionMode =
    parseInboundPermissionMode(parentSession?.permission_mode ?? 'auto') ?? 'auto';
  const parentEffectiveMode: ProductPermissionMode = input.parentPermissionMode
    ? stricterPermissionMode(parentStoredMode, input.parentPermissionMode)
    : parentStoredMode;

  // Validate mentions before creating any new 1:1 direct session so a bad
  // mention list can never leave an empty orphan session behind.
  const mentionIds: string[] = [];
  for (const m of input.mentions ?? []) {
    const resolved = resolveWorkspaceBot(ctx, workspace.id, m);
    if (resolved.systemRole === SPACE_MANAGER_ROLE) {
      throw new SpaceAdminError('不能通过调度召唤空间管家自身', 'recursion_blocked');
    }
    if (!resolved.enabled) {
      throw new SpaceAdminError(`目标 Bot「${resolved.name}」已停用`, 'bot_disabled');
    }
    assertBotRuntimeAvailable(ctx, resolved);
    if (!mentionIds.includes(resolved.id)) mentionIds.push(resolved.id);
  }

  let target = input.targetSessionId?.trim()
    ? ctx.db.sessions.getSession(input.targetSessionId.trim())
    : undefined;
  let directBot: Agent | null = null;
  let createdDirectSessionId: string | null = null;

  if (input.targetSessionId?.trim()) {
    if (input.targetSessionId.trim() === input.currentSessionId) {
      throw new SpaceAdminError('不能向当前会话自身派发消息', 'recursion_blocked');
    }
    if (
      !target ||
      target.workspace_id !== workspace.id ||
      target.kind !== 'chat' ||
      target.purpose === 'peer'
    ) {
      throw new SpaceAdminError(`session not found in this workspace: ${input.targetSessionId}`, 'session_not_found');
    }
    if (managerRow && target.direct_agent_id === managerRow.id) {
      throw new SpaceAdminError('不能向空间管家自身会话派发消息', 'recursion_blocked');
    }
    if (target.direct_agent_id && mentionIds.some((id) => id !== target!.direct_agent_id)) {
      throw new SpaceAdminError(
        '1:1 Bot 会话不支持额外点名其他 Bot，请使用 space_create_session 创建多 Bot 协作子会话',
        'direct_session',
      );
    }
  } else if (input.bot?.trim()) {
    directBot = resolveWorkspaceBot(ctx, workspace.id, input.bot);
    if (directBot.systemRole === SPACE_MANAGER_ROLE) {
      throw new SpaceAdminError('不能向空间管家自身派发消息', 'recursion_blocked');
    }
    if (!directBot.enabled) {
      throw new SpaceAdminError(`目标 Bot「${directBot.name}」已停用`, 'bot_disabled');
    }
    if (mentionIds.some((id) => id !== directBot!.id)) {
      throw new SpaceAdminError(
        '1:1 Bot 会话不支持额外点名其他 Bot，请使用 space_create_session 创建多 Bot 协作子会话',
        'direct_session',
      );
    }
    const botRuntime = assertBotRuntimeAvailable(ctx, directBot);
    target = ctx.db.sessions.findDirectBotSession(workspace.id, directBot.id);
    if (!target) {
      let initialMode = parentEffectiveMode;
      if (!directBot.isImplicit && directBot.kind !== 'peer') {
        initialMode = stricterPermissionMode(
          initialMode,
          directBot.readOnly ? 'readOnly' : directBot.permissionCeiling,
        );
      }
      initialMode = resolveEffectivePermissionMode(initialMode, ctx.builtinConfig);
      target = ctx.db.sessions.createSession({
        id: randomUUID(),
        runtime: botRuntime,
        workspaceId: workspace.id,
        permissionMode: initialMode,
        cwd: directBot.cwd ?? workspace.path,
        title: directBot.name,
        kind: 'chat',
        directAgentId: directBot.id,
      });
      createdDirectSessionId = target.id;
      adoptLeader(ctx.db, { id: target.id, workspaceId: workspace.id }, directBot);
    }
  } else {
    throw new SpaceAdminError('sessionId or bot is required', 'bad_request');
  }

  // Block commanding a room whose default speaker (leader) is the space manager itself.
  if (managerRow && mentionIds.length === 0) {
    const isManagerLeader = ctx.db.agents
      .listSessionAgents(target.id)
      .some((member) => member.role === 'leader' && member.agent_id === managerRow.id);
    if (isManagerLeader) {
      throw new SpaceAdminError('目标会话的主答 Bot 为空间管家自身，请通过 mentions 指定其他 Bot', 'recursion_blocked');
    }
  }

  // Clamp this dispatched turn's effective permission mode to <= parentEffectiveMode
  // without mutating the target session's stored mode.
  const targetStoredMode: ProductPermissionMode =
    parseInboundPermissionMode(target.permission_mode) ?? 'auto';
  const effectiveTurnMode = resolveEffectivePermissionMode(
    stricterPermissionMode(targetStoredMode, parentEffectiveMode),
    ctx.builtinConfig,
  );
  const clampedTargetSession =
    effectiveTurnMode === target.permission_mode
      ? target
      : { ...target, permission_mode: effectiveTurnMode };

  const autoSummarize = input.autoSummarize !== false;
  const batchId = autoSummarize ? `batch_${input.currentRunId}` : null;
  const dispatchKey = randomUUID();
  trackActiveDispatch(input.currentSessionId, dispatchKey, target.id);
  if (batchId) {
    if (target.parent_session_id === input.currentSessionId) {
      ctx.db.sessions.setSessionDelegationBatch(target.id, batchId);
    }
    const batch = getOrCreateBatch(batchId, workspace.id, input.currentSessionId, input.currentRunId);
    batch.entryKeys.add(dispatchKey);
  }

  let dispatched: Awaited<ReturnType<typeof dispatchTurn>>;
  try {
    dispatched = await dispatchTurn(ctx, {
      session: clampedTargetSession,
      workspace,
      prompt,
      mentionIds,
      parseMentions: false,
      commandId: null,
      attachmentIds: [],
      planId: null,
      onSettled: (outcomes) => {
        untrackActiveDispatch(input.currentSessionId, dispatchKey);
        if (batchId) {
          recordChildSettled(
            ctx,
            batchId,
            dispatchKey,
            target.id,
            target.title || '(未命名会话)',
            outcomes,
          );
        }
      },
    });
  } catch (err) {
    untrackActiveDispatch(input.currentSessionId, dispatchKey);
    if (batchId) {
      const batch = activeBatches.get(batchId);
      if (batch) {
        batch.entryKeys.delete(dispatchKey);
        if (batch.entryKeys.size === 0) activeBatches.delete(batchId);
        else void maybeTriggerBatchSummary(ctx, batchId);
      }
    }
    if (createdDirectSessionId) {
      ctx.db.sessions.deleteSession(createdDirectSessionId);
    }
    throw err;
  }

  return {
    sessionId: target.id,
    title: target.title || '(未命名会话)',
    bot: directBot ? { id: directBot.id, name: directBot.name } : null,
    runtime: target.runtime,
    permissionMode: effectiveTurnMode,
    turnId: dispatched.turnId,
    status: 'running' as const,
    autoSummarize,
    delegationBatchId: batchId,
  };
}

export function getWorkspaceSessionStatus(
  ctx: AppContext,
  workspaceId: string,
  currentSessionId: string,
  options: { sessionId?: string; limit?: number; offset?: number } = {},
) {
  requireWorkspace(ctx, workspaceId);
  let targets;
  let total: number;
  let hasMore: boolean;
  let offset = 0;
  let limit = 1;
  if (options.sessionId) {
    const s = ctx.db.sessions.getSession(options.sessionId);
    if (!s || s.workspace_id !== workspaceId || s.kind !== 'chat' || s.purpose === 'peer') {
      throw new SpaceAdminError(`session not found in this workspace: ${options.sessionId}`, 'session_not_found');
    }
    targets = [s];
    total = 1;
    hasMore = false;
  } else {
    limit = Math.max(1, Math.min(50, Math.floor(options.limit ?? 20)));
    offset = Math.max(0, Math.floor(options.offset ?? 0));
    const page = ctx.db.sessions.listChildSessionsPage(currentSessionId, limit, offset);
    targets = page.sessions;
    total = page.total;
    hasMore = page.hasMore;
  }

  const targetIds = targets.map((s) => s.id);
  const msgCounts = ctx.db.messages.countMessagesBySessionIds(targetIds);
  const runningRunSessions = ctx.db.runs.listRunningSessionIds(targetIds);
  const openTaskSessions = ctx.db.turns.listOpenTaskSessionIds(targetIds);
  const latestRuns = ctx.db.runs.getLatestRunsBySessionIds(targetIds);

  const statuses = targets.map((s) => {
    const running = runningRunSessions.has(s.id) || openTaskSessions.has(s.id);
    const waitingPermissionCount = ctx.permissions.countPendingForSession(s.id);
    const latestRun = latestRuns.get(s.id) ?? null;
    const state =
      waitingPermissionCount > 0
        ? 'waiting_permission'
        : running
          ? 'running'
          : latestRun?.status === 'failed'
            ? 'failed'
            : 'idle';
    return {
      sessionId: s.id,
      parentSessionId: s.parent_session_id ?? null,
      title: s.title || '(未命名会话)',
      runtime: s.runtime,
      cwd: s.cwd,
      permissionMode: s.permission_mode,
      state,
      running,
      waitingPermissionCount,
      latestRunStatus: latestRun?.status ?? null,
      latestError: latestRun?.error ?? null,
      messageCount: msgCounts.get(s.id) ?? 0,
      lastAssistantSnippet: lastAssistantSnippet(ctx, s.id, 300),
      lastActiveAt: s.last_active_at,
    };
  });

  return {
    count: statuses.length,
    total,
    offset,
    limit,
    hasMore,
    sessions: statuses,
  };
}
