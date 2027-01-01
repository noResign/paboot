import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useChat } from '../../store/chat';
import { api } from '../../ipc/client';
import { formatContextUsage, contextPercent } from '../../../../shared/format';
import {
  clampPermissionMode,
  permissionModeOptions,
  runtimeIdentity,
} from '../../../../shared/runtime-identity';
import { bypassAllowedOf, useConfig } from '../../store/config';
import { RuntimeBadge } from '../../ui/RuntimeIcon';
import { Icon } from '../../ui/Icon';
import { ContextMenu, useContextMenu, type MenuItem } from '../../ui/ContextMenu';
import { requiresModal } from '../../store/chat/permissions';
import { Transcript } from './Transcript';
import { TurnRail } from './TurnRail';
import { extractTurnRailItems } from './turnRailModel';
import { agentDisplayName } from './agentLabel';
import { mentionedAgentIds, type MentionAgent } from './mentions';
import { findAwaitingAnswer } from './liveAnswers';
import { QuestionDialog, askerName } from './QuestionDialog';
import { Composer, type SlashCommand } from './Composer';
import { resolveActiveModel } from './ComposerModelPicker';
import { PlanPickerDialog } from '../cabinet/PlanPickerDialog';
import { PlanViewerDialog } from '../cabinet/PlanViewerDialog';
import { useStickToBottom } from './useStickToBottom';
import { TabBar, TabPanels, type TabItem } from '../../ui/Tabs';
import { transcriptSignature } from './transcriptSignature';
import { PermissionDialog, InlinePermissionCard } from '../permissions/PermissionDialog';
import { AssistantTab } from './AssistantTab';
import { ForwardMessageDialog } from './ForwardMessageDialog';
import { QuickPromptsDialog } from './QuickPromptsDialog';
import { useQuickPrompts } from './useQuickPrompts';
import { CabinetHeaderControls } from '../cabinet/CabinetHeaderControls';
import { useSessionPanel } from '../cabinet/useSessionPanel';
import { apiErrorOf, friendlyMessage } from '../../../../shared/errors';
import { subscribeMembersChanged } from '../../store/sessionBus';
import { SessionPermissionsDialog } from '../permissions/SessionPermissionsDialog';
import { SessionOverviewPopover } from './SessionOverviewPopover';
import { TranscriptSkeleton } from '../../ui/Skeleton';
import type { ChatSessionState } from '../../store/chat/types';
import type {
  AgentProfileDto,
  ModelOptionDto,
  ProductPermissionMode,
  RuntimeQuotaDto,
  SessionAgentDto,
  SessionDto,
} from '../../../../shared/contract';

/** Chat pages. Add a `TabItem` and extend this union together. */
type ChatTab = 'chat' | 'assistants';

/** Composer slash commands backed by the cabinet plan list. */
const PLAN_COMMANDS: readonly SlashCommand[] = [
  { id: 'implement', label: '/implement', description: '引用一个方案到输入框' },
];

interface Props {
  workspaceId: string | null;
  /** Workspace sessions available as forward targets. */
  sessions?: SessionDto[];
  /** Persist an inline session title rename initiated from the chat header. */
  onRenameSession?: (sessionId: string, title: string) => Promise<void> | void;
  /** Open the Tasks page filtered to this session. */
  onOpenTasks?: (sessionId: string, title: string | null) => void;
  /** Switch to another session (e.g. after forwarding a Bot conclusion). */
  onOpenSession?: (sessionId: string) => void;
  /** Clear all chat history of a permanent 1:1 direct-bot session. */
  onClearDirectHistory?: (agentId: string, sessionId: string) => Promise<void> | void;
  /** Refresh the workspace session list after an out-of-band send. */
  onSessionActivity?: () => void;
  /** Show a brief toast notification in the shell. */
  onNotify?: (message: string) => void;
}

export function ChatView({
  workspaceId,
  sessions = [],
  onRenameSession,
  onOpenTasks,
  onOpenSession,
  onClearDirectHistory,
  onSessionActivity,
  onNotify,
}: Props) {
  const chat = useChat((state) => (state.activeKey ? state.byKey[state.activeKey] : undefined));
  const { panel, setPanel } = useSessionPanel(chat?.sessionId ?? null);
  const panelRunning =
    panel?.status === 'scouting' ||
    panel?.status === 'debating' ||
    panel?.status === 'synthesizing';
  const panelPending = panel?.status === 'pending';
  const bypassAllowed = bypassAllowedOf(useConfig((state) => state.config));
  const send = useChat((state) => state.send);
  const ensureRoomStream = useChat((state) => state.ensureRoomStream);
  const setLeaderAgentId = useChat((state) => state.setLeaderAgentId);
  const stop = useChat((state) => state.stop);
  const cancelTask = useChat((state) => state.cancelTask);
  const decide = useChat((state) => state.decide);
  const setPermissionMode = useChat((state) => state.setPermissionMode);
  const clearError = useChat((state) => state.clearError);
  const appendContextResetDivider = useChat((state) => state.appendContextResetDivider);
  const setMemoryMode = useChat((state) => state.setMemoryMode);
  const setSessionSelection = useChat((state) => state.setSessionSelection);

  const [showPerms, setShowPerms] = useState(false);
  const [renamingTitle, setRenamingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [confirmDirectReset, setConfirmDirectReset] = useState(false);
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);
  const [clearingHistory, setClearingHistory] = useState(false);
  const [resettingDirect, setResettingDirect] = useState(false);
  const [resetDirectError, setResetDirectError] = useState<string | null>(null);
  const [permError, setPermError] = useState<string | null>(null);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [forwardDraft, setForwardDraft] = useState<{ author: string; text: string } | null>(null);
  const [planPickerOpen, setPlanPickerOpen] = useState(false);
  const [previewPlanId, setPreviewPlanId] = useState<string | null>(null);
  const [planRef, setPlanRef] = useState<{ id: string; title: string } | null>(null);
  /**
   * Questions the user waved away. A blocking question opens the dialog once;
   * re-opening it on every re-render would fight the user, and the status strip
   * above the composer stays as the way back in.
   */
  const [dismissedQuestions, setDismissedQuestions] = useState<string[]>([]);
  /** A message the user picked "引用" on; prepended to the next prompt. */
  const [quote, setQuote] = useState<{ author: string | null; text: string } | null>(null);
  const [jumpTarget, setJumpTarget] = useState<{ navId: string; messageId: string; nonce: number } | null>(null);
  const [cabinetMode, setCabinetMode] = useState<'chat' | 'continue'>('chat');
  const [continueRounds, setContinueRounds] = useState(1);
  const [noteTarget, setNoteTarget] = useState('');
  const [cabinetBusy, setCabinetBusy] = useState(false);
  const [cabinetFeedback, setCabinetFeedback] = useState<{ kind: 'notice' | 'error'; text: string } | null>(null);
  const [cabinetOpsNonce, setCabinetOpsNonce] = useState(0);
  const [tab, setTab] = useState<ChatTab>('chat');
  /** 名册用来把消息上的 agentId 翻成显示名；只有一个成员时不标注。 */
  const [sessionAgents, setSessionAgents] = useState<SessionAgentDto[]>([]);
  /** Room capacity from the daemon, so "add" can be disabled instead of failing. */
  const [roomCapacity, setRoomCapacity] = useState<{ used: number; max: number } | null>(null);
  /** 工作区里的 agent：@ 的候选池；点名一个非成员会把会话升级成群聊。 */
  const [workspaceAgents, setWorkspaceAgents] = useState<AgentProfileDto[]>([]);
  const [models, setModels] = useState<ModelOptionDto[]>([]);
  const [modelsError, setModelsError] = useState<string | null>(null);
  /** 订阅额度（模型浮层头部展示）；API key 登录时 daemon 直接答 `supported: false`。 */
  const [quota, setQuota] = useState<RuntimeQuotaDto | null>(null);
  const { menu, open: openMenu, close: closeMenu } = useContextMenu();

  // Refresh the roster used by both the transcript labels and the 助手 tab.
  useEffect(() => {
    const sessionId = chat?.sessionId;
    if (!sessionId) {
      // A new chat has no roster yet. Drop the previous session's, or its
      // members leak into the 助手 badge and the @ picker's "member" flags.
      setLeaderAgentId(null);
      setSessionAgents([]);
      setRoomCapacity(null);
      return;
    }
    let live = true;
    void api.sessionAgents(sessionId).then((res) => {
      if (!live) return;
      setSessionAgents(res.ok ? res.data.agents : []);
      setLeaderAgentId(res.ok ? (res.data.leaderId ?? null) : null);
      setRoomCapacity(res.ok ? (res.data.capacity ?? null) : null);
    });
    return () => {
      live = false;
    };
  }, [chat?.sessionId]);

  /** Re-read the roster after the assistant dialog changed its membership. */
  function refreshAgents(): void {
    const sessionId = chat?.sessionId;
    if (!sessionId) return;
    void api.sessionAgents(sessionId).then((res) => {
      setSessionAgents(res.ok ? res.data.agents : []);
      setLeaderAgentId(res.ok ? (res.data.leaderId ?? null) : null);
      setRoomCapacity(res.ok ? (res.data.capacity ?? null) : null);
    });
    refreshMentionAgents();
  }

  // A member added/removed or the leader handed over on another client or tab.
  useEffect(() => {
    const sessionId = chat?.sessionId;
    if (!sessionId) return undefined;
    return subscribeMembersChanged((changed) => {
      if (changed === sessionId) refreshAgents();
    });
    // `refreshAgents` closes over the same session id; re-subscribing on every
    // render would churn the listener set without changing behavior.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat?.sessionId]);

  // Refresh the roster whenever a run settles (or live tasks drain) so
  // `hasContext` and `taskStatus` stay current without switching sessions.
  const committedAssistantCount = useMemo(
    () =>
      chat?.messages.reduce(
        (count, message) => (message.kind === 'assistant' && message.done ? count + 1 : count),
        0,
      ) ?? 0,
    [chat?.messages],
  );
  const liveTaskCount =
    (chat?.pendingAnswers.length ?? 0) + (chat?.dispatchedTasks.length ?? 0);
  const lastRosterSync = useRef<{ sessionId: string | null; committed: number; live: number }>({
    sessionId: null,
    committed: 0,
    live: 0,
  });
  useEffect(() => {
    const sessionId = chat?.sessionId ?? null;
    const prev = lastRosterSync.current;
    lastRosterSync.current = {
      sessionId,
      committed: committedAssistantCount,
      live: liveTaskCount,
    };
    if (!sessionId || prev.sessionId !== sessionId) return;
    if (
      committedAssistantCount > prev.committed ||
      liveTaskCount < prev.live
    ) {
      refreshAgents();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat?.sessionId, committedAssistantCount, liveTaskCount]);

  /** Clear one member's context from its `@` row (the row itself never selects). */
  async function clearMentionContext(agent: MentionAgent): Promise<void> {
    const sessionId = chat?.sessionId;
    if (!sessionId) return;
    if (!window.confirm(`清空「${agent.name}」的上下文？房间历史会保留。`)) return;
    const res = await api.resetAgentContext(sessionId, agent.id);
    if (!res.ok) {
      const data = res.data as { error?: unknown; message?: unknown } | null;
      window.alert(
        (typeof data?.message === 'string' && data.message) ||
          (typeof data?.error === 'string' && data.error) ||
          '清空失败',
      );
      return;
    }
    refreshAgents();
  }

  const liveBusyAgentIds = useMemo(() => {
    const ids = new Set<string>();
    for (const answer of chat?.pendingAnswers ?? []) {
      if (answer.agentId) ids.add(answer.agentId);
    }
    for (const task of chat?.dispatchedTasks ?? []) {
      if (task.agentId) ids.add(task.agentId);
    }
    for (const message of chat?.messages ?? []) {
      if (message.kind === 'assistant' && !message.done && message.agentId) {
        ids.add(message.agentId);
      }
    }
    return ids;
  }, [chat?.pendingAnswers, chat?.dispatchedTasks, chat?.messages]);

  const turnRailItems = useMemo(
    () => (chat ? extractTurnRailItems(chat.messages, chat.pendingAnswers, panel?.rounds) : []),
    [chat?.messages, chat?.pendingAnswers, panel?.rounds],
  );

  const mentionWorkspaceId = chat?.workspaceId ?? workspaceId;
  /**
   * `@` candidates: session members first (cabinet advisors never appear in the
   * workspace catalogue), then the rest of the workspace roster.
   */
  const mentionAgentList = useMemo<MentionAgent[]>(() => {
    const list: MentionAgent[] = [];
    const seen = new Set<string>();
    for (const agent of sessionAgents) {
      // The implicit leader ("默认") is roster-only: no one types `@默认`.
      // Older daemons omit `isImplicit`, so fall back to both id shapes.
      if (
        agent.isImplicit ||
        agent.id.startsWith('implicit:') ||
        agent.id.startsWith('synth:')
      ) {
        continue;
      }
      seen.add(agent.id);
      const liveBusy = chat?.roomStreamId
        ? liveBusyAgentIds.has(agent.id)
        : agent.taskStatus === 'running' || agent.taskStatus === 'queued';
      list.push({
        id: agent.id,
        name: agent.name,
        summary: agent.summary,
        available: agent.available,
        heavy: agent.heavy,
        member: true,
        hasContext: agent.hasContext,
        busy: liveBusy,
      });
    }
    for (const agent of workspaceAgents) {
      if (seen.has(agent.id)) continue;
      seen.add(agent.id);
      list.push({
        id: agent.id,
        name: agent.name,
        summary: agent.summary,
        available: agent.available,
        heavy: agent.heavy,
        member: false,
      });
    }
    return list;
  }, [sessionAgents, workspaceAgents, chat?.roomStreamId, liveBusyAgentIds]);

  /**
   * Re-run a user message. The message text is the source of truth: the
   * composer's resolved mention ids were never stored on it, so they are
   * re-derived here — otherwise a room message would quietly fall back to the
   * leader on resend.
   */
  function resend(text: string, attachmentIds?: string[]): void {
    const direct = Boolean(chat?.directAgentId ?? chat?.pendingNew?.agentId);
    const mentionIds = direct ? [] : mentionedAgentIds(text, mentionAgentList);
    void send(text, attachmentIds, mentionIds.length > 0 ? mentionIds : undefined).then(() =>
      refreshAgents(),
    );
  }

  async function refreshMentionAgents(): Promise<void> {
    if (!mentionWorkspaceId) return;
    const res = await api.workspaceAgents(mentionWorkspaceId);
    if (res.ok) setWorkspaceAgents(res.data.agents);
  }

  useEffect(() => {
    void refreshMentionAgents();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mentionWorkspaceId]);

  // Every interactive session uses the multiplexed room stream, even when it
  // currently has one agent. Single-agent is just a room with one leader.
  useEffect(() => {
    if (!chat?.sessionId) return;
    void ensureRoomStream();
  }, [chat?.sessionId, ensureRoomStream]);

  // `sessions.runtime` mirrors the leader; the roster's backend is the same
  // value once loaded (and updates live on `members_changed`), so both the
  // header and the composer's model picker follow it immediately.
  const leaderBackend = sessionAgents.find((agent) => agent.role === 'leader')?.backend ?? null;
  const activeRuntime = leaderBackend ?? chat?.runtime ?? null;
  const activeRuntimeRef = useRef<string | null>(activeRuntime);
  activeRuntimeRef.current = activeRuntime;

  const [modelsNonce, setModelsNonce] = useState(0);
  const forceModelRefreshRef = useRef(false);

  // The catalogue belongs to the runtime. The daemon caches it, so refetching
  // per session is cheap after the first call. A session that has not been
  // created yet already knows its runtime (`startNew`), so the picker can be
  // populated before the first message.
  useEffect(() => {
    const runtime = activeRuntime;
    setModelsError(null);
    if (!runtime) {
      setModels([]);
      setQuota(null);
      setModelsLoading(false);
      return;
    }
    let live = true;
    const forceRefresh = forceModelRefreshRef.current;
    forceModelRefreshRef.current = false;
    if (!forceRefresh) setQuota(null);
    setModelsLoading(true);
    void api.agentModels(runtime, { refresh: forceRefresh }).then((res) => {
      if (!live) return;
      setModelsLoading(false);
      if (res.ok) {
        setModels(res.data.models);
      } else {
        setModels([]);
        setModelsError('模型列表加载失败');
      }
    });
    // Subscription quota is best-effort and can take 10–15s (e.g. Antigravity),
    // so it updates independently without holding up the model catalogue state.
    void api.agentQuota(runtime, { refresh: forceRefresh }).then((res) => {
      if (!live) return;
      setQuota(res.ok ? res.data.quota : null);
    });
    return () => {
      live = false;
    };
  }, [activeRuntime, modelsNonce]);

  // This component outlives the session switch (it reads the active chat from
  // the store), so clear session-scoped ephemeral UI state on switch.
  useEffect(() => {
    // Message ids belong to one session; carrying the dismissed set across a
    // switch would silently suppress a dialog in the next session.
    setDismissedQuestions([]);
    // A quote points at a message in the session being left.
    setQuote(null);
    setJumpTarget(null);
    setCabinetMode('chat');
    setContinueRounds(1);
    setNoteTarget('');
    setCabinetBusy(false);
    setCabinetFeedback(null);
    setConfirmDirectReset(false);
    setConfirmClearHistory(false);
    setClearingHistory(false);
    setResettingDirect(false);
    setResetDirectError(null);
    setPermError(null);
    setForwardDraft(null);
    setRenamingTitle(false);
  }, [chat?.key]);

  useEffect(() => {
    if (panelRunning) setCabinetMode('chat');
  }, [panelRunning]);

  const tabsId = useId();

  const directAgentId = chat?.directAgentId ?? chat?.pendingNew?.agentId ?? null;
  const isDirectBot = Boolean(directAgentId);
  const directAgentRow = directAgentId
    ? (sessionAgents.find((agent) => agent.id === directAgentId) ?? null)
    : null;
  const directWorkspaceAgent = directAgentId
    ? (workspaceAgents.find((agent) => agent.id === directAgentId) ?? null)
    : null;
  const directAgentName = directAgentId
    ? (directAgentRow?.name ??
      directWorkspaceAgent?.name ??
      chat?.directAgentName ??
      chat?.pendingNew?.agentName ??
      null)
    : null;

  const agentNameMap = useMemo(() => {
    if (isDirectBot) {
      return directAgentId && directAgentName
        ? new Map([[directAgentId, directAgentName] as const])
        : undefined;
    }
    if (sessionAgents.length > 0 || workspaceAgents.length > 0) {
      return new Map([
        ...workspaceAgents.map((agent) => [agent.id, agent.name] as const),
        ...sessionAgents.map((agent) => [agent.id, agentDisplayName(agent)] as const),
      ]);
    }
    return undefined;
  }, [isDirectBot, directAgentId, directAgentName, sessionAgents, workspaceAgents]);

  // Keep transcript callbacks referentially stable across streaming deltas so
  // `React.memo` on `UserRow` / `AssistantRow` skips all committed history rows.
  const latestTranscriptActionsRef = useRef({
    resend,
    refreshAgents,
    directAgentName,
  });
  latestTranscriptActionsRef.current = {
    resend,
    refreshAgents,
    directAgentName,
  };

  const handleQuote = useCallback((author: string | null, text: string) => {
    setQuote({ author, text });
  }, []);

  const handleForward = useCallback((author: string | null, text: string) => {
    setForwardDraft({
      author: author ?? latestTranscriptActionsRef.current.directAgentName ?? 'Bot',
      text,
    });
  }, []);

  const handleCancelTask = useCallback(
    (taskId: string) => {
      void cancelTask(taskId).then(() => latestTranscriptActionsRef.current.refreshAgents());
    },
    [cancelTask],
  );

  const quick = useQuickPrompts({
    chatKey: chat?.key ?? null,
    isDirectBot,
    directAgentId,
    sessionId: chat?.sessionId ?? null,
  });

  useEffect(() => {
    setTab('chat');
  }, [chat?.key, isDirectBot]);

  // Hooks must run before the early return below.
  const loadMoreHistory = useChat((s) => s.loadMoreHistory);
  const handleLoadMoreHistory = useCallback(() => {
    void loadMoreHistory();
  }, [loadMoreHistory]);
  const { ref: scrollRef, showJump, jumpToBottom, onScroll } = useStickToBottom({
    resetKey: chat?.key ?? null,
    prependNonce: chat?.prependNonce ?? 0,
    signature: transcriptSignature(chat?.messages ?? [], {
      pendingAnswers: chat?.pendingAnswers,
      displayQueue: chat?.displayQueue,
      dispatchedCount: chat?.dispatchedTasks.length,
      turnSending: chat?.turnSending,
    }),
  });

  const handleResend = useCallback(
    (text: string, attachmentIds?: string[]) => {
      latestTranscriptActionsRef.current.resend(text, attachmentIds);
      jumpToBottom();
    },
    [jumpToBottom],
  );

  if (!chat) {
    return <div className="main-body">从左侧选择一个会话</div>;
  }

  const pending = chat.permissions.active;
  /** A shared run belongs to the remote visitor: watch only, never act. */
  const readOnly = chat.purpose === 'peer';
  const busy = chat.phase === 'connecting' || chat.phase === 'live' || chat.phase === 'reconnecting';
  const roomRunning =
    Boolean(chat.roomStreamId) &&
    (chat.dispatchedTasks.length > 0 ||
      chat.pendingAnswers.length > 0 ||
      chat.messages.some((message) => message.kind === 'assistant' && !message.done));
  const leaderAgentId =
    sessionAgents.find((agent) => agent.role === 'leader')?.id ?? chat.leaderAgentId;
  const liveCount =
    (chat.turnSending ? 1 : 0) +
    chat.dispatchedTasks.length +
    chat.pendingAnswers.length +
    chat.displayQueue.length;
  // Builtin/Codex questions emit no permission_request, so the only hint that
  // the room is blocked on the user is this badge (and the dialog). It also has
  // to see per-run stream answers, which live in `messages`.
  // The remote visitor answers their own questions; the exposing side must not
  // open an answer dialog it is not allowed to submit.
  const awaitingAnswer = readOnly ? null : findAwaitingAnswer(chat);
  const awaitingName = awaitingAnswer
    ? (askerName(awaitingAnswer, sessionAgents, workspaceAgents) ?? 'Bot')
    : null;

  /** Secondary session actions, so the header keeps two or three visible controls. */
  function overflowMenu(current: ChatSessionState): MenuItem[] {
    const items: MenuItem[] = [];
    // Renaming writes `PATCH /api/sessions/:id`; direct-bot chats are named
    // after their Bot and are not renamed per prompt.
    if (current.sessionId && onRenameSession && !isDirectBot && !readOnly) {
      items.push({
        id: 'rename',
        label: '重命名会话',
        run: () => {
          setTitleDraft(current.title ?? '');
          setRenamingTitle(true);
        },
      });
    }
    if (current.sessionId && isDirectBot && directAgentId && onClearDirectHistory) {
      items.push({
        id: 'clear-direct-history',
        label: '清空聊天记录…',
        disabled: directAgentBusy || clearingHistory,
        danger: true,
        run: () => setConfirmClearHistory(true),
      });
    }
    if (!readOnly && quick.scopeType && quick.scopeId) {
      items.push({
        id: 'quick-prompts',
        label: '快捷输入',
        run: () => quick.setDialogOpen(true),
      });
    } else if (!readOnly && current.pendingNew) {
      items.push({
        id: 'quick-prompts-disabled',
        label: '快捷输入（需先发消息）',
        disabled: true,
        run: () => {},
      });
    }
    if (current.sessionId) {
      items.push({ id: 'permissions', label: '会话权限', run: () => setShowPerms(true) });
      const memoryMode = current.memoryMode ?? 'normal';
      items.push(
        {
          id: 'memory-normal',
          label: '记忆：正常',
          disabled: memoryMode === 'normal',
          run: () => void setMemoryMode('normal'),
        },
        {
          id: 'memory-no-injection',
          label: '记忆：只记录，不注入',
          disabled: memoryMode === 'no_injection',
          run: () => void setMemoryMode('no_injection'),
        },
        {
          id: 'memory-off',
          label: '记忆：本会话关闭',
          disabled: memoryMode === 'off',
          run: () => void setMemoryMode('off'),
        },
      );
      if (onOpenTasks) {
        items.push({
          id: 'tasks',
          label: '本会话的定时任务',
          run: () => onOpenTasks(current.sessionId as string, current.title ?? null),
        });
      }
    } else if (current.pendingNew) {
      // Same menu shape as a real session, so the header does not grow a set of
      // items the moment the first message lands. All three write `sessions.*`,
      // which has no row to write to yet — hence disabled, not hidden.
      items.push(
        { id: 'permissions', label: '会话权限（需先发消息）', disabled: true, run: () => {} },
        { id: 'memory', label: '记忆（需先发消息）', disabled: true, run: () => {} },
        { id: 'tasks', label: '定时任务（需先发消息）', disabled: true, run: () => {} },
      );
    }
    return items;
  }

  async function handleInlinePermissionModeChange(next: ProductPermissionMode): Promise<void> {
    if (!chat) return;
    setPermError(null);
    if (!chat.sessionId) {
      setPermissionMode(next);
      return;
    }
    const res = await api.setSessionPermissionMode(chat.sessionId, next);
    if (!res.ok) {
      const err = apiErrorOf(res.data);
      setPermError(
        res.status === 400 && (next === 'readOnly' || next === 'auto')
          ? '切换权限模式失败：当前运行的 daemon 版本较旧，暂不支持该模式，请更新并重启 daemon 后重试。'
          : friendlyMessage(err.apiCode, res.status, err.message, '切换权限模式失败'),
      );
      return;
    }
    setPermissionMode(res.data.mode ?? next);
  }

  const isDirectReadOnlyBot = Boolean(
    isDirectBot && (directAgentRow?.readOnly ?? directWorkspaceAgent?.readOnly),
  );
  const isDirectSpaceManagerOffline = Boolean(
    isDirectBot &&
      directWorkspaceAgent?.systemRole === 'space_manager' &&
      directWorkspaceAgent.enabled &&
      !directWorkspaceAgent.online,
  );
  const canClearDirectContext = Boolean(directAgentRow?.hasContext);
  const directAgentBusy = Boolean(
    busy ||
      roomRunning ||
      (directAgentId && liveBusyAgentIds.has(directAgentId)) ||
      directAgentRow?.taskStatus === 'running' ||
      directAgentRow?.taskStatus === 'queued',
  );

  async function confirmClearDirectContext(): Promise<void> {
    const sessionId = chat?.sessionId;
    if (!sessionId || !directAgentId || resettingDirect) return;
    setResettingDirect(true);
    setResetDirectError(null);
    const res = await api.resetAgentContext(sessionId, directAgentId);
    setResettingDirect(false);
    if (!res.ok) {
      const { apiCode, message } = apiErrorOf(res.data);
      setResetDirectError(friendlyMessage(apiCode, res.status, message, '清空上下文失败'));
      return;
    }
    setConfirmDirectReset(false);
    appendContextResetDivider();
    refreshAgents();
    onNotify?.(`已清空「${directAgentName ?? 'Bot'}」的上下文`);
  }

  async function confirmClearDirectHistory(): Promise<void> {
    const sessionId = chat?.sessionId;
    if (!sessionId || !directAgentId || !onClearDirectHistory || clearingHistory) return;
    setClearingHistory(true);
    try {
      await onClearDirectHistory(directAgentId, sessionId);
      setConfirmClearHistory(false);
    } finally {
      setClearingHistory(false);
    }
  }

  const hasTranscriptContent = chat.messages.length > 0 || liveCount > 0;
  const hasTurnRail = !chat.historyLoading && turnRailItems.length >= 2;

  const chatPanel = (
    <div className={`chat-scroll-wrap${hasTurnRail ? ' has-turn-rail' : ''}`}>
      <div className="chat-scroll" ref={scrollRef} onScroll={onScroll}>
        {chat.historyLoading ? (
          <TranscriptSkeleton />
        ) : !hasTranscriptContent ? (
          <div className="main-body">发送一条消息开始对话</div>
        ) : (
          <Transcript
            messages={chat.messages}
            scrollRef={scrollRef}
            interactive={!readOnly}
            runs={chat.runs}
            rounds={panel?.rounds}
            agentNames={agentNameMap}
            leaderAgentId={leaderAgentId}
            pendingAnswers={chat.pendingAnswers}
            displayQueue={chat.displayQueue}
            dispatchedTasks={chat.dispatchedTasks}
            turnSending={chat.turnSending}
            hasSession={Boolean(chat.sessionId)}
            jumpTarget={jumpTarget}
            hasMoreHistory={chat.hasMoreHistory}
            loadingMoreHistory={chat.loadingMoreHistory}
            loadMoreError={chat.loadMoreError}
            prependNonce={chat.prependNonce}
            onLoadMoreHistory={handleLoadMoreHistory}
            onCancelTask={handleCancelTask}
            onQuote={handleQuote}
            onForward={readOnly ? undefined : handleForward}
            onResend={handleResend}
            resendDisabled={readOnly || busy || chat.historyLoading || chat.turnSending}
          />
        )}
      </div>

      {hasTurnRail && (
        <TurnRail
          turns={turnRailItems}
          scrollRef={scrollRef}
          onJump={(target) =>
            setJumpTarget((prev) => ({
              navId: target.navId,
              messageId: target.messageId,
              nonce: (prev?.nonce ?? 0) + 1,
            }))
          }
        />
      )}

      {showJump && (
        <button className="jump-latest" onClick={jumpToBottom} title="有新内容，跳到最新">
          ↓ 跳到最新
        </button>
      )}
    </div>
  );

  // Before the first message the session has no roster yet, but it already has
  // exactly one agent: the chosen assistant, or the runtime's implicit leader.
  const pendingAgentName =
    !chat.sessionId && chat.pendingNew
      ? (workspaceAgents.find((agent) => agent.id === chat.pendingNew!.agentId)?.name
          ?? runtimeIdentity(chat.pendingNew.runtime ?? chat.runtime ?? '').displayName)
      : null;

  const assistantPanel = (
    <div className="assistant-page">
      <div className="chat-scroll">
        <AssistantTab
          sessionId={chat.sessionId}
          workspaceId={workspaceId}
          cabinet={panel !== null}
          agents={sessionAgents}
          pendingAgentName={pendingAgentName}
          capacity={roomCapacity}
          workspaceAgents={workspaceAgents}
          chat={chat}
          onChanged={refreshAgents}
        />
      </div>
    </div>
  );

  const tabs: TabItem[] = [
    { id: 'chat', label: '对话', content: chatPanel },
    {
      id: 'assistants',
      label: 'Bots',
      disabled: !chat.sessionId && !chat.pendingNew,
      content: assistantPanel,
    },
  ];

  const sessionTitleLabel =
    chat.title?.trim() || (chat.pendingNew ? '新会话' : '未命名会话');
  const canRenameTitle = Boolean(chat.sessionId && onRenameSession && !isDirectBot && !readOnly);

  async function commitTitleRename(): Promise<void> {
    const next = titleDraft.trim();
    setRenamingTitle(false);
    if (!chat?.sessionId || !onRenameSession || !next || next === chat.title) return;
    await onRenameSession(chat.sessionId, next);
  }

  return (
    <div className="chat">
      <div className="chat-head">
        {!isDirectBot && (
          <>
            <TabBar
              tabs={tabs}
              activeId={tab}
              onChange={(id) => setTab(id as ChatTab)}
              label="会话与 Bots"
              idPrefix={tabsId}
            />
            <span className="chat-head-sep" aria-hidden="true" />
          </>
        )}
        <div className="chat-sub">
          {isDirectBot && directAgentName ? (
            <span className="direct-bot-chip" title={`1:1 直接对话 · ${directAgentName}`}>
              {directAgentName}
            </span>
          ) : canRenameTitle && renamingTitle ? (
            <input
              className="chat-head-title-input"
              autoFocus
              aria-label="会话标题"
              value={titleDraft}
              onChange={(event) => setTitleDraft(event.target.value)}
              onBlur={() => void commitTitleRename()}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void commitTitleRename();
                if (event.key === 'Escape') setRenamingTitle(false);
              }}
            />
          ) : canRenameTitle ? (
            <button
              type="button"
              className="chat-head-title-btn"
              title={`${sessionTitleLabel}（点击重命名）`}
              onClick={() => {
                setTitleDraft(chat.title ?? '');
                setRenamingTitle(true);
              }}
            >
              {sessionTitleLabel}
            </button>
          ) : (
            <span className="chat-head-title" title={sessionTitleLabel}>
              {sessionTitleLabel}
            </span>
          )}
          {/* The header names the room's leader, not whichever member last spoke. */}
          {(leaderBackend ?? chat.runtime) && (
            <RuntimeBadge id={(leaderBackend ?? chat.runtime)!} />
          )}
        </div>

        <div className="chat-head-actions">
          {isDirectBot && chat.sessionId && !readOnly && (
            <button
              type="button"
              className="badge-btn clear-ctx-btn"
              disabled={!canClearDirectContext || directAgentBusy || resettingDirect}
              title={
                directAgentBusy
                  ? '正在回答，结束后再清空'
                  : canClearDirectContext
                    ? '清空该 Bot 的上下文（保留聊天记录）'
                    : '当前已是空白上下文'
              }
              onClick={() => {
                setResetDirectError(null);
                setConfirmDirectReset(true);
              }}
            >
              清空上下文
            </button>
          )}
          {chat.contextUsage ? <ContextRing usage={chat.contextUsage} /> : <ContextRingPlaceholder />}
          {chat.sessionId && (
            <SessionOverviewPopover
              sessionId={chat.sessionId}
              readOnlyView={readOnly}
              aiOrganizeDisabled={
                chat.permissionMode === 'readOnly' || chat.purpose === 'cabinet' || panelRunning
              }
              busy={busy}
              onOrganized={() => {
                jumpToBottom();
                void ensureRoomStream();
                onSessionActivity?.();
              }}
              onNotify={onNotify}
            />
          )}
          {panel ? (
            <CabinetHeaderControls
              panel={panel}
              opsNonce={cabinetOpsNonce}
              onOpenPlan={(planId) => setPreviewPlanId(planId)}
            />
          ) : (
            <RunStatus chat={chat} />
          )}
          <button
            className="icon-btn"
            title="更多操作"
            onClick={(event) => openMenu(event, overflowMenu(chat))}
          >
            <Icon name="more" size={16} />
          </button>
        </div>
      </div>

      {(chat.error || permError) && (
        <div className="chat-banner error chat-banner-dismissible">
          <span>{permError ?? chat.error}</span>
          <button
            className="chat-banner-close"
            title="关闭"
            aria-label="关闭"
            onClick={() => {
              setPermError(null);
              clearError();
            }}
          >
            <Icon name="x" size={14} />
          </button>
        </div>
      )}
      {chat.phase === 'reconnecting' && <div className="chat-banner">连接中断，正在重连…</div>}
      {chat.phase === 'settled' && (
        <div className="chat-banner">该运行已结束（daemon 侧已不在运行），以上为已收到的事件。</div>
      )}

      {previewPlanId && workspaceId && (
        <PlanViewerDialog
          workspaceId={workspaceId}
          planId={previewPlanId}
          onClose={() => setPreviewPlanId(null)}
        />
      )}

      {!readOnly && pending && !requiresModal(pending.toolName) && (
        <InlinePermissionCard
          permission={pending}
          queued={chat.permissions.queue.length}
          submitting={chat.permissions.submitting}
          inputError={chat.permissions.inputError}
          runtime={chat.runtime}
          onDecide={(decision, reason, response) => void decide(decision, reason, response)}
        />
      )}

      {isDirectBot ? chatPanel : <TabPanels tabs={tabs} activeId={tab} idPrefix={tabsId} />}

      {(isDirectBot || tab === 'chat') && awaitingAnswer !== null && (
        <button
          className="chat-live-status attention"
          onClick={() => {
            // Re-open a dismissed blocking question dialog so waving it away is
            // never a dead end.
            setDismissedQuestions((current) =>
              current.filter((id) => id !== awaitingAnswer.message.id),
            );
          }}
        >
          <span className="pending-answer-dot" />
          <span className="chat-live-status-text">{`${awaitingName ?? 'Bot'} 需要你的回答`}</span>
          <span className="chat-live-status-link">去回答</span>
        </button>
      )}

      {readOnly && (
        <div className="chat-banner">
          远端访客发起的共享运行 · 只读监控（不能在此发言或审批）
        </div>
      )}

      {(() => {
        const panelCanNote =
          panel !== null && (panel.status === 'scouting' || panel.status === 'debating');
        const maxTotalRounds = panel?.maxTotalRounds ?? 20;
        const highestPanelRound = panel
          ? Math.max(panel.round, ...(panel.rounds ?? []).map((r) => r.round))
          : 0;
        const remainingContinueRounds = panel
          ? Math.max(0, maxTotalRounds - highestPanelRound)
          : 0;
        const continueRoundChoices = [1, 2, 3].filter((n) => n <= remainingContinueRounds);
        const effectiveContinueRounds = Math.min(
          continueRounds,
          Math.max(1, remainingContinueRounds),
        );
        const panelCanContinue =
          panel !== null &&
          (panel.status === 'done' ||
            panel.status === 'cancelled' ||
            panel.status === 'failed' ||
            panel.status === 'interrupted') &&
          remainingContinueRounds >= 1;
        const inNoteMode = panelCanNote && !readOnly;
        const inContinueMode = panelCanContinue && !readOnly && cabinetMode === 'continue';

        const flashCabinet = (kind: 'notice' | 'error', text: string): void => {
          setCabinetFeedback({ kind, text });
          if (kind === 'notice') {
            window.setTimeout(() => {
              setCabinetFeedback((cur) => (cur?.text === text ? null : cur));
            }, 2_400);
          }
        };

        const headerSlot = inNoteMode && panel ? (
          <div className="composer-cabinet-bar">
            <span className="composer-cabinet-tag">
              <Icon name="cabinet" size={12} />
              补充到下一轮
            </span>
            <select
              className="composer-cabinet-select"
              value={noteTarget}
              disabled={cabinetBusy}
              onChange={(event) => setNoteTarget(event.target.value)}
              title="补充要求的对象"
            >
              <option value="">所有阁员</option>
              {panel.participants.map((person) => (
                <option key={person.agentId} value={person.agentId}>
                  {person.name}
                </option>
              ))}
            </select>
            {cabinetFeedback && (
              <span className={`composer-cabinet-msg is-${cabinetFeedback.kind}`}>
                {cabinetFeedback.text}
              </span>
            )}
          </div>
        ) : panelCanContinue && !readOnly ? (
          <div className="composer-cabinet-bar">
            <div className="composer-cabinet-seg" role="tablist" aria-label="发送模式">
              <button
                type="button"
                role="tab"
                aria-selected={!inContinueMode}
                className={`composer-cabinet-seg-btn${!inContinueMode ? ' active' : ''}`}
                onClick={() => {
                  setCabinetMode('chat');
                  setCabinetFeedback(null);
                }}
              >
                单聊 / @Bot
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={inContinueMode}
                className={`composer-cabinet-seg-btn${inContinueMode ? ' active' : ''}`}
                onClick={() => {
                  setCabinetMode('continue');
                  setCabinetFeedback(null);
                }}
              >
                <Icon name="cabinet" size={12} />
                内阁再议
              </button>
            </div>
            {inContinueMode && (
              <select
                className="composer-cabinet-select"
                value={effectiveContinueRounds}
                disabled={cabinetBusy}
                onChange={(event) => setContinueRounds(Number(event.target.value))}
                title="追加讨论轮数"
              >
                {continueRoundChoices.map((n) => (
                  <option key={n} value={n}>
                    再议 {n} 轮
                  </option>
                ))}
              </select>
            )}
            {cabinetFeedback && (
              <span className={`composer-cabinet-msg is-${cabinetFeedback.kind}`}>
                {cabinetFeedback.text}
              </span>
            )}
          </div>
        ) : undefined;

        const composerDisabled = inNoteMode
          ? cabinetBusy
          : inContinueMode
            ? busy || chat.historyLoading || chat.turnSending || cabinetBusy
            : busy || chat.historyLoading || chat.turnSending || readOnly || panelRunning;

        const composerPlaceholder = panelPending
          ? '发送第一条消息开始内阁会议…'
          : inNoteMode
            ? '给下一轮补充一句（不会打断当前轮）…'
            : panel?.status === 'synthesizing'
              ? '首辅正在收敛方案…'
              : inContinueMode
                ? '输入你的新观点、补充约束或调整方向（基于已有讨论与方案再议）…'
                : busy
                  ? '任务正在运行…'
                  : readOnly
                    ? '远端访客发起 · 只读监控'
                    : panelCanContinue
                      ? '直接输入与首辅对话，@ 可指定其他阁员…'
                      : isDirectBot && directAgentName
                        ? `给 ${directAgentName} 发消息`
                        : '给 Agent 发消息';

        return (
          <Composer
            disabled={composerDisabled}
            busy={inNoteMode ? false : busy}
            placeholder={composerPlaceholder}
            headerSlot={headerSlot}
            allowAttachments={!inNoteMode && !inContinueMode && !panelPending}
            sendLabel={
              panelPending
                ? '开始会议'
                : inNoteMode
                  ? '补充'
                  : inContinueMode
                    ? cabinetBusy
                      ? '启动中…'
                      : '开始再议'
                    : '发送'
            }
            hintOverride={
              panelPending
                ? 'Enter 开始会议 · 首条消息将作为补充要求'
                : inNoteMode
                  ? 'Enter 补充 · 不打断当前轮，下一轮生效'
                  : inContinueMode
                    ? 'Enter 开始再议 · 讨论结束后重新收敛方案'
                    : isDirectSpaceManagerOffline
                      ? '空间管家基于 Builtin 运行，请先在「设置 → 模型」配置一个模型 Provider'
                      : null
            }
            showModel={!inNoteMode && !inContinueMode && Boolean(chat.sessionId || chat.pendingNew)}
            permissionMode={
              !inNoteMode && !inContinueMode && chat.permissionMode
                ? isDirectReadOnlyBot
                  ? 'readOnly'
                  : clampPermissionMode(chat.permissionMode as ProductPermissionMode, bypassAllowed)
                : null
            }
            permissionOptions={permissionModeOptions(leaderBackend ?? chat.runtime, bypassAllowed)}
            onPermissionModeChange={(next) => void handleInlinePermissionModeChange(next)}
            onManagePermissions={chat.sessionId ? () => setShowPerms(true) : undefined}
            permissionDisabled={readOnly}
            modelDisabled={readOnly}
            permissionLockedReason={
              isDirectReadOnlyBot
                ? '该 Bot 在 Bot 管理页设为只读，已锁定为只读模式；如需修改代码或执行写命令，请前往「设置 → Bots」切换为可写。'
                : null
            }
            model={chat.model}
            models={models}
            modelsLoading={modelsLoading}
            modelsError={modelsError}
            quota={quota}
            imagesSupported={resolveActiveModel(chat.model, models)?.supportsImages !== false}
            modelParameters={chat.modelParameters}
            onModelSelectionChange={(nextModel, nextParams) => {
              void setSessionSelection(nextModel, nextParams);
            }}
            onRefreshModels={() => {
              forceModelRefreshRef.current = true;
              setModelsNonce((n) => n + 1);
            }}
            onModelPickerOpen={() => {
              const runtime = activeRuntimeRef.current;
              if (!runtime) return;
              // Hits the daemon's 60s cache when warm; refreshes silently in long sessions.
              void api.agentQuota(runtime).then((res) => {
                if (activeRuntimeRef.current !== runtime) return;
                if (res.ok) setQuota(res.data.quota);
              });
            }}
            onSend={(text, attachmentIds, mentionIds, planId) => {
              if (inNoteMode && panel) {
                setCabinetBusy(true);
                setCabinetFeedback(null);
                void api.panelNotes(panel.id, text, noteTarget || null).then((res) => {
                  setCabinetBusy(false);
                  if (!res.ok) {
                    flashCabinet('error', '补充失败');
                    return;
                  }
                  setNoteTarget('');
                  setCabinetOpsNonce((n) => n + 1);
                  flashCabinet('notice', '已加入下一轮');
                });
                return;
              }
              if (inContinueMode && panel) {
                setCabinetBusy(true);
                setCabinetFeedback(null);
                void api
                  .continuePanel(panel.id, { prompt: text, rounds: effectiveContinueRounds })
                  .then((res) => {
                    setCabinetBusy(false);
                    if (!res.ok) {
                      const err = apiErrorOf(res.data);
                      flashCabinet(
                        'error',
                        res.status === 404
                          ? '当前 daemon 暂不支持会后继续讨论（重启 daemon 后可用）'
                          : friendlyMessage(err.apiCode, res.status, err.message, '启动再议失败'),
                      );
                      return;
                    }
                    setCabinetMode('chat');
                    setPanel(res.data.panel);
                    if (chat.sessionId) void ensureRoomStream();
                    flashCabinet('notice', `已开始再议（${continueRounds} 轮）`);
                  });
                return;
              }
              // One interactive path: create the session lazily if needed, open the
              // room stream, then POST a turn. Single-agent sessions simply route
              // that turn to the leader.
              jumpToBottom();
              void send(text, attachmentIds, mentionIds, planId).then(() => refreshAgents());
            }}
            canStop={!inNoteMode && !readOnly && !busy && roomRunning}
            onStop={stop}
            mentionAgents={
              isDirectBot || inNoteMode || inContinueMode ? undefined : mentionAgentList
            }
            quote={inNoteMode || inContinueMode ? null : quote}
            onClearQuote={() => setQuote(null)}
            slashCommands={!inNoteMode && !inContinueMode && workspaceId ? PLAN_COMMANDS : undefined}
            onSlashCommand={() => setPlanPickerOpen(true)}
            planRef={inNoteMode || inContinueMode ? null : planRef}
            onClearPlanRef={() => setPlanRef(null)}
            onClearAgentContext={(agent) => void clearMentionContext(agent)}
            quickPrompts={
              !readOnly && !inNoteMode && !inContinueMode && quick.scopeId
                ? quick.prompts
                : undefined
            }
            showQuickPromptsBar={
              !readOnly &&
              !inNoteMode &&
              !inContinueMode &&
              Boolean(quick.scopeId) &&
              quick.barVisible
            }
            onManageQuickPrompts={
              !readOnly && !inNoteMode && !inContinueMode && quick.scopeId
                ? () => quick.setDialogOpen(true)
                : undefined
            }
            onCloseQuickPromptsBar={
              !readOnly && !inNoteMode && !inContinueMode && quick.scopeId
                ? () => quick.setBarVisible(false)
                : undefined
            }
          />
        );
      })()}

      {planPickerOpen && workspaceId && (
        <PlanPickerDialog
          workspaceId={workspaceId}
          onPick={(plan) => {
            setPlanRef({ id: plan.id, title: plan.title });
            setPlanPickerOpen(false);
          }}
          onClose={() => setPlanPickerOpen(false)}
        />
      )}

      <ContextMenu menu={menu} onClose={closeMenu} />

      {showPerms && chat.sessionId && (
        <SessionPermissionsDialog
          sessionId={chat.sessionId}
          runtime={chat.runtime}
          lockedReadOnly={isDirectReadOnlyBot}
          lockedReason={
            isDirectReadOnlyBot
              ? '该 Bot 在 Bot 管理页设为只读，已锁定为只读模式；如需修改代码或执行写命令，请前往「设置 → Bots」切换为可写。'
              : null
          }
          onClose={() => setShowPerms(false)}
          onModeChanged={(mode) => setPermissionMode(mode)}
        />
      )}

      {awaitingAnswer && !dismissedQuestions.includes(awaitingAnswer.message.id) && !pending && (
        <QuestionDialog
          answer={awaitingAnswer}
          agentName={awaitingName}
          onClose={() =>
            setDismissedQuestions((current) =>
              current.includes(awaitingAnswer.message.id)
                ? current
                : [...current, awaitingAnswer.message.id],
            )
          }
        />
      )}

      {confirmDirectReset && chat.sessionId && directAgentId && (
        <div className="modal-scrim" onClick={() => !resettingDirect && setConfirmDirectReset(false)}>
          <div
            className="modal reset-context-modal"
            role="dialog"
            aria-modal="true"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-head">
              <span>清空「{directAgentName ?? 'Bot'}」的上下文？</span>
            </div>
            <p className="reset-context-desc">
              聊天记录会保留；它下一次回答会从空白上下文开始，相当于新开一段对话。
            </p>
            <p className="reset-context-note">
              runtime 侧的会话记录（例如 Claude 的 transcript、Codex 的 thread）会同时删除，无法恢复。
            </p>
            <p className="reset-context-note">
              不会删除 runtime 自己保存的记忆（例如 Claude 的项目记忆、CLAUDE.md），那部分不归
              paboot 管。
            </p>
            {resetDirectError && <div className="error-text">{resetDirectError}</div>}
            <div className="modal-actions">
              <button
                className="btn"
                disabled={resettingDirect}
                onClick={() => setConfirmDirectReset(false)}
              >
                取消
              </button>
              <button
                className="btn danger"
                disabled={resettingDirect}
                onClick={() => void confirmClearDirectContext()}
              >
                {resettingDirect ? '清空中…' : '清空上下文'}
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmClearHistory && chat.sessionId && directAgentId && (
        <div
          className="modal-scrim"
          onClick={() => !clearingHistory && setConfirmClearHistory(false)}
        >
          <div
            className="modal reset-context-modal"
            role="dialog"
            aria-modal="true"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-head">
              <span>清空与「{directAgentName ?? 'Bot'}」的聊天记录？</span>
            </div>
            <p className="reset-context-desc">
              会永久删除该 Bot 对话里的全部历史消息、运行记录和附件，并从空白状态重新开始；Bot 本身仍保留在左侧「Bots」中。
            </p>
            <p className="reset-context-note">
              runtime 侧的会话记录会同时删除，无法恢复。
            </p>
            <div className="modal-actions">
              <button
                className="btn"
                disabled={clearingHistory}
                onClick={() => setConfirmClearHistory(false)}
              >
                取消
              </button>
              <button
                className="btn danger"
                disabled={clearingHistory}
                onClick={() => void confirmClearDirectHistory()}
              >
                {clearingHistory ? '清空中…' : '清空聊天记录'}
              </button>
            </div>
          </div>
        </div>
      )}

      {quick.dialogOpen && quick.scopeType && quick.scopeId && (
        <QuickPromptsDialog
          scopeType={quick.scopeType}
          scopeId={quick.scopeId}
          scopeName={
            quick.scopeType === 'agent'
              ? (directAgentName ?? 'Bot')
              : (chat.title?.trim() || '当前会话')
          }
          prompts={quick.prompts}
          barVisible={quick.barVisible}
          onBarVisibleChange={quick.setBarVisible}
          onChanged={quick.updatePrompts}
          onClose={() => quick.setDialogOpen(false)}
        />
      )}

      {forwardDraft && (
        <ForwardMessageDialog
          connectionId={chat.connectionId}
          workspaceId={chat.workspaceId ?? workspaceId}
          currentSessionId={chat.sessionId}
          sessions={sessions}
          sourceAuthor={forwardDraft.author}
          sourceText={forwardDraft.text}
          onClose={() => setForwardDraft(null)}
          onSent={(targetId, targetTitle, jump) => {
            setForwardDraft(null);
            onSessionActivity?.();
            onNotify?.(`已发送到「${targetTitle}」`);
            if (jump) onOpenSession?.(targetId);
          }}
        />
      )}

      {!readOnly && pending && requiresModal(pending.toolName) && (
        <PermissionDialog
          permission={pending}
          queued={chat.permissions.queue.length}
          submitting={chat.permissions.submitting}
          inputError={chat.permissions.inputError}
          runtime={chat.runtime}
          onDecide={(decision, reason, response) => void decide(decision, reason, response)}
        />
      )}
    </div>
  );
}

function RunStatus({ chat }: { chat: ChatSessionState }) {
  switch (chat.phase) {
    case 'connecting':
      return <span className="run-pill live">连接中…</span>;
    case 'live':
      return <span className="run-pill live">执行中…</span>;
    case 'reconnecting':
      return <span className="run-pill warn">重连中…</span>;
    case 'gaveup':
      return <span className="run-pill error">已断开</span>;
    case 'settled':
      return <span className="run-pill">已结束</span>;
    default: {
      const last = chat.messages[chat.messages.length - 1];
      if (!last || last.kind !== 'assistant') return null;
      if (last.error) return <span className="run-pill error">失败</span>;
      return last.done ? <span className="run-pill ok">完成</span> : null;
    }
  }
}

/**
 * Occupancy of the context window. No number on the ring itself (it is too
 * small to read) — the exact `45.2k / 168k · 27%` lives in the tooltip. With no
 * reported capacity it degrades to mono text rather than inventing a
 * denominator.
 */
function ContextRing({ usage }: { usage: NonNullable<ChatSessionState['contextUsage']> }) {
  const percent = contextPercent(usage);
  if (percent === null) {
    return (
      <span className="ctx-text mono" title={formatContextUsage(usage)}>
        {formatContextUsage(usage)}
      </span>
    );
  }
  const radius = 9;
  const circumference = 2 * Math.PI * radius;
  return (
    <span className="ctx-ring" title={formatContextUsage(usage)}>
      <svg width="24" height="24" viewBox="0 0 24 24">
        <circle cx="12" cy="12" r={radius} fill="none" stroke="var(--border)" strokeWidth="2.5" />
        <circle
          cx="12"
          cy="12"
          r={radius}
          fill="none"
          stroke="var(--primary)"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - percent / 100)}
          transform="rotate(-90 12 12)"
        />
      </svg>
    </span>
  );
}

/**
 * No run has reported usage yet — a session that has not sent its first message,
 * or a runtime that never sends `usage`. Draws the same empty track a 0% ring
 * would: it holds the ring's place so the header does not shift when real data
 * arrives, without inventing a number.
 */
function ContextRingPlaceholder() {
  return (
    <span className="ctx-ring" title="还没有上下文用量（发出第一条消息后显示）">
      <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r={9} fill="none" stroke="var(--border)" strokeWidth="2.5" />
      </svg>
    </span>
  );
}
