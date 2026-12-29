import { randomUUID } from 'node:crypto';
import type { AppContext } from '../app/context.js';
import {
  addToSession,
  adoptLeader,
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
import { dispatchTurn } from '../rooms/dispatch-turn.js';
import {
  cleanupNativeSessions,
  collectAgentNativeSessions,
  type OwnedNativeSession,
} from '../runs/native-session-cleanup.js';
import {
  canonicalizeExistingDirectory,
  workspaceContainsAny,
  workspaceRoots,
} from '../workspaces/workspace-service.js';
import { SPACE_MANAGER_ROLE } from './ensure.js';
import {
  MAX_AUTO_FOLLOWUP_ROUNDS,
  MAX_CONCURRENT_CHILDREN,
  MAX_DELEGATIONS_PER_USER_TURN,
  assertChainDispatchBudget,
  countActiveDelegations,
  lastAssistantSnippet,
  recordChildSettled,
  registerBatchDispatch,
  rollbackBatchDispatch,
  trackActiveDispatch,
  untrackActiveDispatch,
} from './delegation-batches.js';
import {
  assertBotRuntimeAvailable,
  selectRuntimeForDelegation,
  type RuntimeSelectionResult,
} from './runtime-policy.js';
import { SpaceAdminError, requireWorkspace, resolveWorkspaceBot } from './shared.js';

export {
  MAX_AUTO_FOLLOWUP_ROUNDS,
  MAX_CONCURRENT_CHILDREN,
  MAX_DELEGATIONS_PER_USER_TURN,
};

export interface CreateDelegatedSessionInput {
  workspaceId: string;
  parentSessionId: string;
  parentRunId: string;
  /** Effective permission mode of the parent run (already clamped by parent Bot ceiling/readOnly). */
  parentPermissionMode?: ProductPermissionMode;
  /** Autonomous review round depth (0 for direct user turns). */
  delegationDepth?: number;
  /** Shared chain id bounding total delegations across autonomous review rounds. */
  delegationChainId?: string;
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

  const depth = input.delegationDepth ?? 0;
  const chainId = input.delegationChainId ?? `chain_${input.parentRunId}`;
  assertChainDispatchBudget(depth, chainId);

  let selectedBot: Agent | null = null;
  let runtime: string;
  let runtimeSelection: RuntimeSelectionResult | null = null;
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
    runtimeSelection = await selectRuntimeForDelegation(ctx, workspace.id, {
      requested: input.runtime,
      workspaceDefault: workspace.default_runtime,
    });
    runtime = runtimeSelection.runtime;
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
      registerBatchDispatch(ctx, {
        batchId,
        chainId,
        depth,
        workspaceId: workspace.id,
        parentSessionId: parentSession.id,
        parentRunId: input.parentRunId,
        dispatchKey,
        targetSessionId: createdSession.id,
        title,
      });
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
      rollbackBatchDispatch(ctx, batchId, chainId, dispatchKey);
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
    ...(runtimeSelection ? { runtimeSelection } : {}),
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
    delegationDepth?: number;
    delegationChainId?: string;
    targetSessionId?: string;
    bot?: string;
    prompt: string;
    mentions?: string[];
    resetContext?: boolean;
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

  const depth = input.delegationDepth ?? 0;
  const chainId = input.delegationChainId ?? `chain_${input.currentRunId}`;
  assertChainDispatchBudget(depth, chainId);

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

  let contextReset = false;
  if (input.resetContext === true && !createdDirectSessionId) {
    const isOwnedOrDirect =
      Boolean(target.direct_agent_id) || target.parent_session_id === input.currentSessionId;
    if (depth > 0 && !isOwnedOrDirect) {
      throw new SpaceAdminError(
        '自动验收轮不能清空用户普通会话的上下文，仅可重置 Bot 1:1 会话或自身派发的子会话',
        'reset_not_allowed',
      );
    }
    const leader = getLeader(ctx.db, target.id);
    const resetAgentIds = target.direct_agent_id
      ? [target.direct_agent_id]
      : mentionIds.length > 0
        ? mentionIds
        : leader
          ? [leader.id]
          : [];
    for (const agentId of resetAgentIds) {
      const busy =
        ctx.db.turns.listOpenTasks(target.id).some((task) => task.agent_id === agentId) ||
        ctx.db.runs.listRunningRunsForAgent(target.id, agentId).length > 0;
      if (busy) {
        throw new SpaceAdminError(
          '目标会话/Bot 正在运行中，不能清空上下文；请等待完成或先取消后再重置',
          'run_in_progress',
        );
      }
    }
    const discarded: OwnedNativeSession[] = [];
    for (const agentId of resetAgentIds) {
      const hasThread = Boolean(ctx.db.agents.getAgentThread(target.id, agentId));
      const hasNative = Boolean(ctx.db.messages.getNativeThreadForSession(target.id, agentId));
      if (!hasThread && !hasNative) continue;
      discarded.push(...collectAgentNativeSessions(ctx, target.id, agentId));
      if (target.direct_agent_id === agentId) {
        ctx.db.messages.addCommittedMessage({
          sessionId: target.id,
          role: 'system',
          content: 'context_reset',
          agentId,
          turnId: null,
          taskId: null,
        });
      }
      ctx.db.agents.clearAgentThreadByOwner(target.id, agentId);
      ctx.db.agents.clearNativeTranscriptByOwner(target.id, agentId);
      contextReset = true;
    }
    if (discarded.length > 0) {
      void cleanupNativeSessions(ctx, discarded);
    }
    if (contextReset) {
      ctx.db.misc.audit(
        'space_admin_reset_context',
        JSON.stringify({ sessionId: target.id, agentIds: resetAgentIds }),
      );
      target = ctx.db.sessions.getSession(target.id) ?? target;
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
    registerBatchDispatch(ctx, {
      batchId,
      chainId,
      depth,
      workspaceId: workspace.id,
      parentSessionId: input.currentSessionId,
      parentRunId: input.currentRunId,
      dispatchKey,
      targetSessionId: target.id,
      title: target.title || '(未命名会话)',
    });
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
      rollbackBatchDispatch(ctx, batchId, chainId, dispatchKey);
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
    contextReset,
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
  const latestRunIds = [...latestRuns.values()].map((r) => r.id);
  const contextUsage = ctx.db.runs.contextUsageForRuns(latestRunIds);
  const overviewBySession = ctx.db.sessionOverview.listItemsBySessionIds(targetIds);

  const statuses = targets.map((s) => {
    const running = runningRunSessions.has(s.id) || openTaskSessions.has(s.id);
    const waitingPermissionCount = ctx.permissions.countPendingForSession(s.id);
    const latestRun = latestRuns.get(s.id) ?? null;
    const usage = latestRun ? (contextUsage.get(latestRun.id) ?? null) : null;
    const contextTokens = usage?.contextTokens ?? null;
    const contextWindow = usage?.contextWindow ?? null;
    const contextUtilization =
      contextTokens !== null && contextWindow !== null && contextWindow > 0
        ? Math.min(100, Math.round((contextTokens / contextWindow) * 100))
        : null;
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
      contextTokens,
      contextWindow,
      contextUtilization,
      lastAssistantSnippet: lastAssistantSnippet(ctx, s.id, 300),
      overview: (overviewBySession.get(s.id) ?? []).map((row) => ({
        id: row.id,
        content: row.content,
        source: row.source,
        updatedAt: row.updated_at,
      })),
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
