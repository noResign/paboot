import { useEffect, useId, useMemo, useState } from 'react';
import { useChat } from '../../store/chat';
import { api } from '../../ipc/client';
import { useSessions } from '../../store/sessions';
import { formatContextUsage, contextPercent } from '../../../../shared/format';
import {
  PERMISSION_MODE_LABEL,
  clampPermissionMode,
  permissionModeLabel,
  permissionModeOptions,
  runtimeIdentity,
} from '../../../../shared/runtime-identity';
import { bypassAllowedOf, useConfig } from '../../store/config';
import { RuntimeBadge } from '../../ui/RuntimeIcon';
import { Icon } from '../../ui/Icon';
import { ContextMenu, useContextMenu, type MenuItem } from '../../ui/ContextMenu';
import { requiresModal } from '../../store/chat/permissions';
import { Transcript } from './Transcript';
import { agentDisplayName } from './agentLabel';
import { mentionedAgentIds, type MentionAgent } from './mentions';
import { findAwaitingAnswer, leadActivity, traceTargetOnJump, type AgentActivity } from './liveAnswers';
import { QuestionDialog, askerName } from './QuestionDialog';
import { Composer, type SlashCommand } from './Composer';
import { PlanPickerDialog } from '../cabinet/PlanPickerDialog';
import { PlanViewerDialog } from '../cabinet/PlanViewerDialog';
import { CreatePanelDialog } from '../cabinet/CreatePanelDialog';
import { parseCabinetCommand } from './cabinetCommand';
import { useStickToBottom } from './useStickToBottom';
import { TabBar, TabPanels, type TabItem } from '../../ui/Tabs';
import { transcriptSignature } from './transcriptSignature';
import { TodoPanel } from './TodoPanel';
import { PermissionDialog, InlinePermissionCard } from '../permissions/PermissionDialog';
import { AssistantTab } from './AssistantTab';
import { CabinetStatusStrip } from '../cabinet/CabinetStatusStrip';
import { useSessionPanel } from '../cabinet/useSessionPanel';
import { subscribeMembersChanged } from '../../store/sessionBus';
import { RunTracePane } from './RunTracePane';
import { SessionPermissionsDialog } from '../permissions/SessionPermissionsDialog';
import { TranscriptSkeleton } from '../../ui/Skeleton';
import type { ChatSessionState } from '../../store/chat/types';
import type {
  AgentProfileDto,
  ModelOptionDto,
  ProductPermissionMode,
  SessionAgentDto,
} from '../../../../shared/contract';

/** Chat pages. Add a `TabItem` and extend this union together. */
type ChatTab = 'chat' | 'assistants';

/** Composer slash commands backed by the cabinet plan list. */
const PLAN_COMMANDS: readonly SlashCommand[] = [
  { id: 'implement', label: '/implement', description: '引用一个方案到输入框' },
];

interface Props {
  workspaceName: string | null;
  workspaceId: string | null;
  asideVisible: boolean;
  onToggleAside(): void;
  /** Collapse the conversation column so the right panel gets the width. */
  onCollapseChat(): void;
  /** Open the Tasks page filtered to this session. */
  onOpenTasks?: (sessionId: string, title: string | null) => void;
  /** Navigate to a session this view just created (`/cabinet`). */
  onOpenSession?: (sessionId: string) => void;
}

export function ChatView({
  workspaceName,
  workspaceId,
  asideVisible,
  onToggleAside,
  onCollapseChat,
  onOpenTasks,
  onOpenSession,
}: Props) {
  const chat = useChat((state) => (state.activeKey ? state.byKey[state.activeKey] : undefined));
  const { panel } = useSessionPanel(chat?.sessionId ?? null);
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
  const decide = useChat((state) => state.decide);
  const patchSessionTitle = useSessions((state) => state.patchTitle);
  const patchChatTitle = useChat((state) => state.patchTitle);
  const setPermissionMode = useChat((state) => state.setPermissionMode);
  const clearError = useChat((state) => state.clearError);
  const setMemoryMode = useChat((state) => state.setMemoryMode);
  const setSessionSelection = useChat((state) => state.setSessionSelection);

  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState('');
  const [showPerms, setShowPerms] = useState(false);
  const [planPickerOpen, setPlanPickerOpen] = useState(false);
  const [previewPlanId, setPreviewPlanId] = useState<string | null>(null);
  const [planRef, setPlanRef] = useState<{ id: string; title: string } | null>(null);
  const [cabinetOpen, setCabinetOpen] = useState(false);
  const [cabinetIdea, setCabinetIdea] = useState('');

  // `/cabinet` only makes sense from an existing (non-cabinet) conversation.
  const slashCommands = useMemo((): readonly SlashCommand[] | undefined => {
    if (!workspaceId) return undefined;
    const commands: SlashCommand[] = [...PLAN_COMMANDS];
    if (chat?.sessionId && chat.purpose !== 'cabinet') {
      commands.unshift({
        id: 'cabinet',
        label: '/cabinet',
        description: '从当前会话发起内阁会议',
      });
    }
    return commands;
  }, [workspaceId, chat?.sessionId, chat?.purpose]);

  function openCabinet(rawIdea?: string): void {
    const lastUser = chat
      ? [...chat.messages].reverse().find((message) => message.kind === 'user')
      : undefined;
    const suggested =
      rawIdea?.trim() ||
      (lastUser?.kind === 'user' ? lastUser.text.trim().slice(0, 300) : '') ||
      chat?.title ||
      '';
    setCabinetIdea(suggested);
    setCabinetOpen(true);
  }
  /**
   * Questions the user waved away. A blocking question opens the dialog once;
   * re-opening it on every re-render would fight the user, and the status strip
   * above the composer stays as the way back in.
   */
  const [dismissedQuestions, setDismissedQuestions] = useState<string[]>([]);
  /** A message the user picked "引用" on; prepended to the next prompt. */
  const [quote, setQuote] = useState<{ author: string | null; text: string } | null>(null);
  const [tab, setTab] = useState<ChatTab>('chat');
  const [traceRunId, setTraceRunId] = useState<string | null>(null);
  /** Whether the live strip reopens the run trace on jump. Off once the user
   *  explicitly closes a trace, back on when they open one themselves. */
  const [traceAutoOpen, setTraceAutoOpen] = useState<boolean>(readTraceAutoOpen);
  /** 名册用来把消息上的 agentId 翻成显示名；只有一个成员时不标注。 */
  const [sessionAgents, setSessionAgents] = useState<SessionAgentDto[]>([]);
  /** Room capacity from the daemon, so "add" can be disabled instead of failing. */
  const [roomCapacity, setRoomCapacity] = useState<{ used: number; max: number } | null>(null);
  /** 工作区里的 agent：@ 的候选池；点名一个非成员会把会话升级成群聊。 */
  const [workspaceAgents, setWorkspaceAgents] = useState<AgentProfileDto[]>([]);
  const [models, setModels] = useState<ModelOptionDto[]>([]);
  const [modelsError, setModelsError] = useState<string | null>(null);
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
      list.push({
        id: agent.id,
        name: agent.name,
        summary: agent.summary,
        available: agent.available,
        heavy: agent.heavy,
        member: true,
        hasContext: agent.hasContext,
        busy: agent.taskStatus === 'running' || agent.taskStatus === 'queued',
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
  }, [sessionAgents, workspaceAgents]);

  /**
   * Re-run a user message. The message text is the source of truth: the
   * composer's resolved mention ids were never stored on it, so they are
   * re-derived here — otherwise a room message would quietly fall back to the
   * leader on resend.
   */
  function resend(text: string, attachmentIds?: string[]): void {
    const mentionIds = mentionedAgentIds(text, mentionAgentList);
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

  // The catalogue belongs to the runtime. The daemon caches it, so refetching
  // per session is cheap after the first call. A session that has not been
  // created yet already knows its runtime (`startNew`), so the picker can be
  // populated before the first message.
  useEffect(() => {
    const runtime = chat?.runtime;
    setModelsError(null);
    if (!runtime) {
      setModels([]);
      return;
    }
    let live = true;
    void api.agentModels(runtime).then((res) => {
      if (!live) return;
      if (res.ok) {
        setModels(res.data.models);
      } else {
        setModels([]);
        setModelsError('模型列表加载失败');
      }
    });
    return () => {
      live = false;
    };
  }, [chat?.runtime]);

  // This component outlives the session switch (it reads the active chat from
  // the store), so an open rename box would otherwise follow the user to the
  // next session and put the previous title into an input over the new one —
  // including a session that has no title to rename yet.
  useEffect(() => {
    setRenaming(false);
    setDraft('');
    // Message ids belong to one session; carrying the dismissed set across a
    // switch would silently suppress a dialog in the next session.
    setDismissedQuestions([]);
    // A quote points at a message in the session being left.
    setQuote(null);
  }, [chat?.key]);

  const tabsId = useId();

  useEffect(() => {
    setTab('chat');
    setTraceRunId(null);
  }, [chat?.key]);

  // Hooks must run before the early return below.
  const { ref: scrollRef, showJump, jumpToBottom, onScroll } = useStickToBottom({
    resetKey: chat?.key ?? null,
    signature: transcriptSignature(chat?.messages ?? []),
  });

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
  // `sessions.runtime` mirrors the leader; the roster's backend is the same
  // value once loaded, and it is what the header must show even while a member
  // on another backend is answering.
  const leaderBackend = sessionAgents.find((agent) => agent.role === 'leader')?.backend ?? null;
  const liveCount =
    (chat.turnSending ? 1 : 0) +
    chat.dispatchedTasks.length +
    chat.pendingAnswers.length +
    chat.displayQueue.length;
  const nameOfAgent = (agentId: string | null): string | null => {
    if (!agentId) return null;
    const member = sessionAgents.find((agent) => agent.id === agentId);
    return member
      ? agentDisplayName(member)
      : (workspaceAgents.find((agent) => agent.id === agentId)?.name ?? null);
  };
  // Show one agent's live activity, not a roster: whichever answer started
  // first. Several agents' actions competing for one line turns into noise.
  const activity = leadActivity(chat);
  const activityName = activity ? nameOfAgent(activity.agentId) : null;
  const queuedName = chat.dispatchedTasks[0]
    ? nameOfAgent(chat.dispatchedTasks[0].agentId)
    : null;
  // Builtin/Codex questions emit no permission_request, so the only hint that
  // the room is blocked on the user is this badge (and the live-card one). It
  // also has to see per-run stream answers, which live in `messages`.
  // The remote visitor answers their own questions; the exposing side must not
  // open an answer dialog it is not allowed to submit.
  const awaitingAnswer = readOnly ? null : findAwaitingAnswer(chat);
  const awaitingName = awaitingAnswer
    ? (askerName(awaitingAnswer, sessionAgents, workspaceAgents) ?? '助手')
    : null;
  const liveStatusText = awaitingAnswer
    ? `${awaitingName ?? '助手'} 需要你的回答`
    : chat.turnSending
      ? '正在发送消息…'
      : activity
        ? `${activityName ?? '助手'} ${activityLabel(activity)}`
        : chat.dispatchedTasks.length > 0
          ? `${queuedName ?? '助手'} 正在排队…`
          : '回答已就绪，稍后显示…';

  /** Open a run trace by hand; doing so re-enables auto-open on the live strip. */
  function openTrace(runId: string): void {
    setTraceRunId(runId);
    if (!traceAutoOpen) {
      setTraceAutoOpen(true);
      writeTraceAutoOpen(true);
    }
  }

  /** Secondary session actions, so the header keeps two or three visible controls. */
  function overflowMenu(current: ChatSessionState): MenuItem[] {
    const items: MenuItem[] = [];
    // Renaming writes `PATCH /api/sessions/:id`; a session that does not exist
    // yet takes its title from the first prompt instead.
    if (current.sessionId) {
      items.push({
        id: 'rename',
        label: '重命名会话',
        run: () => {
          setDraft(current.title ?? '');
          setRenaming(true);
        },
      });
    }
    if (current.sessionId) {
      items.push({ id: 'permissions', label: '会话权限…', run: () => setShowPerms(true) });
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
    items.push({ id: 'collapse-chat', label: '收起会话列', run: onCollapseChat });
    return items;
  }

  /** The permission mode pill: a real session opens ⑩, a pending one edits the creation parameter. */
  function openPermissionControl(event: React.MouseEvent, current: ChatSessionState): void {
    if (current.sessionId) {
      setShowPerms(true);
      return;
    }
    openMenu(
      event,
      permissionModeOptions(current.runtime, bypassAllowed).map((option) => ({
        id: `mode-${option.mode}`,
        label: PERMISSION_MODE_LABEL[option.mode],
        disabled: current.permissionMode === option.mode,
        run: () => setPermissionMode(option.mode),
      })),
    );
  }

  async function commitRename(): Promise<void> {
    const title = draft.trim();
    setRenaming(false);
    if (!chat || !chat.sessionId || !title || title === chat.title) return;
    const res = await api.renameSession(chat.sessionId, title);
    if (res.ok) {
      patchSessionTitle(chat.connectionId, chat.sessionId, title);
      patchChatTitle(chat.connectionId, chat.sessionId, title);
    }
  }

  const chatPanel = (
    <div className="chat-scroll-wrap">
      <div className="chat-scroll" ref={scrollRef} onScroll={onScroll}>
        {chat.historyLoading ? (
          <TranscriptSkeleton />
        ) : chat.messages.length === 0 ? (
          <div className="main-body">发送一条消息开始对话</div>
        ) : (
          <Transcript
            messages={chat.messages}
            scrollRef={scrollRef}
            interactive={!readOnly}
            runs={chat.runs}
            rounds={panel?.rounds}
            agentNames={
              sessionAgents.length > 0
                ? new Map(sessionAgents.map((agent) => [agent.id, agentDisplayName(agent)]))
                : undefined
            }
            leaderAgentId={leaderAgentId}
            onOpenTrace={(runId) => {
              openTrace(runId);
              setTab('assistants');
            }}
            onQuote={(author, text) => setQuote({ author, text })}
            onResend={resend}
            resendDisabled={readOnly || busy || chat.historyLoading || chat.turnSending}
          />
        )}
      </div>

      {showJump && (
        <button className="jump-latest" onClick={jumpToBottom} title="有新内容，跳到最新">
          ↓ 跳到最新
        </button>
      )}
    </div>
  );

  const traceAgentId = traceRunId
    ? (chat.runs.find((run) => run.id === traceRunId)?.agentId ?? null)
    : null;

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
          onOpenTrace={openTrace}
          onChanged={refreshAgents}
        />
      </div>
      {traceRunId && (
        <RunTracePane
          // Keyed by run: everything this pane holds (the fetched snapshot, the
          // remembered speaker, the scroll position) describes one run. Switching
          // agents must start from a clean instance, not reconcile the previous
          // one — the render guard in the pane covers the content, this covers
          // the state around it.
          key={traceRunId}
          runId={traceRunId}
          chat={chat}
          agents={sessionAgents}
          agentId={traceAgentId}
          active={tab === 'assistants'}
          onClose={() => {
            setTraceRunId(null);
            setTraceAutoOpen(false);
            writeTraceAutoOpen(false);
          }}
        />
      )}
    </div>
  );

  // Before the first message the session does not exist, but it will have
  // exactly one agent (the chosen assistant or the runtime's implicit leader).
  const agentCount = chat.sessionId ? sessionAgents.length : chat.pendingNew ? 1 : 0;

  const tabs: TabItem[] = [
    { id: 'chat', label: '对话', content: chatPanel },
    {
      id: 'assistants',
      label: (
        <>
          助手
          {agentCount > 0 && <span className="tab-count">{agentCount}</span>}
          {awaitingAnswer && <span className="tab-ask">需回答</span>}
          {liveCount > 0 && <span className="tab-live" title="有回答正在进行或等待显示" />}
        </>
      ),
      disabled: !chat.sessionId && !chat.pendingNew,
      content: assistantPanel,
    },
  ];

  return (
    <div className="chat">
      <div className="chat-head">
        <div className="chat-head-main">
          {/*
            A session that does not exist yet has no title to edit — the daemon
            names it after the first prompt. The `sessionId` guard is structural,
            not just defensive: `renaming` is component-local and must never be
            able to put a text box where the "新会话" label belongs.
          */}
          {renaming && chat.sessionId ? (
            <input
              className="title-input"
              autoFocus
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onBlur={() => void commitRename()}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void commitRename();
                if (event.key === 'Escape') setRenaming(false);
              }}
            />
          ) : (
            <div
              className={`chat-title${chat.sessionId ? '' : ' no-rename'}`}
              title={
                chat.sessionId
                  ? `${chat.title ?? '未命名会话'}（点击重命名）`
                  : '标题由第一条消息生成'
              }
              onClick={() => {
                // The daemon names a new session after its first prompt; there
                // is nothing to rename until then.
                if (!chat.sessionId) return;
                setDraft(chat.title ?? '');
                setRenaming(true);
              }}
            >
              {chat.title ?? (chat.pendingNew ? '新会话' : '未命名会话')}
            </div>
          )}
          <div className="chat-sub">
            {/* The header names the room's leader, not whichever member last spoke. */}
            {(leaderBackend ?? chat.runtime) && (
              <RuntimeBadge id={(leaderBackend ?? chat.runtime)!} />
            )}
            {chat.cwd ? (
              <span className="mono cwd" title={chat.cwd}>
                {shortCwd(chat.cwd)}
              </span>
            ) : (
              workspaceName && <span>{workspaceName}</span>
            )}
            {chat.permissionMode && (
              <button
                className="badge-btn"
                title={
                  chat.sessionId
                    ? '会话权限设置'
                    : '首条消息之前切换权限模式（随这条消息一起提交）'
                }
                onClick={(event) => openPermissionControl(event, chat)}
              >
                {permissionModeLabel(
                  clampPermissionMode(chat.permissionMode as ProductPermissionMode, bypassAllowed),
                )}
              </button>
            )}
          </div>
        </div>

        <div className="chat-head-actions">
          {(chat.sessionId || chat.pendingNew) && (
            <button
              className={`btn ghost${asideVisible ? ' active' : ''}`}
              title={asideVisible ? '收起文件栏' : '在右侧显示文件改动 / 全部文件'}
              onClick={onToggleAside}
            >
              <Icon name="panel-right" size={15} />
              文件
            </button>
          )}
          {chat.contextUsage ? <ContextRing usage={chat.contextUsage} /> : <ContextRingPlaceholder />}
          <RunStatus chat={chat} />
          <button
            className="icon-btn"
            title="更多操作"
            onClick={(event) => openMenu(event, overflowMenu(chat))}
          >
            <Icon name="more" size={16} />
          </button>
        </div>
      </div>

      <TabBar
        tabs={tabs}
        activeId={tab}
        onChange={(id) => setTab(id as ChatTab)}
        label="会话与助手"
        idPrefix={tabsId}
      />

      {/*
        Keyed by session: the strip's "was this list put away?" answer belongs to
        one conversation, and remounting is what makes the first render read the
        right one. Without the key the component survives a session switch and
        paints the previous session's dismissal for a frame.
      */}
      <TodoPanel key={chat.sessionId ?? 'new'} todos={chat.todos} sessionId={chat.sessionId} />

      {chat.error && (
        <div className="chat-banner error chat-banner-dismissible">
          <span>{chat.error}</span>
          <button
            className="chat-banner-close"
            title="关闭"
            aria-label="关闭"
            onClick={clearError}
          >
            <Icon name="x" size={14} />
          </button>
        </div>
      )}
      {chat.phase === 'reconnecting' && <div className="chat-banner">连接中断，正在重连…</div>}
      {chat.phase === 'settled' && (
        <div className="chat-banner">该运行已结束（daemon 侧已不在运行），以上为已收到的事件。</div>
      )}

      {panel && (
        <CabinetStatusStrip panel={panel} onOpenPlan={(planId) => setPreviewPlanId(planId)} />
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

      <TabPanels tabs={tabs} activeId={tab} idPrefix={tabsId} />

      {tab === 'chat' && (liveCount > 0 || awaitingAnswer !== null) && (
        <button
          className={`chat-live-status${awaitingAnswer ? ' attention' : ''}`}
          onClick={() => {
            // A blocked question opens the answer dialog again (dismissing it
            // earlier must not be a dead end). Other live work goes to the
            // assistant tab, where the per-run detail lives.
            if (awaitingAnswer) {
              setDismissedQuestions((current) =>
                current.filter((id) => id !== awaitingAnswer.message.id),
              );
              return;
            }
            // Default to showing the run the strip is describing. If the user
            // has explicitly closed a trace before, honor that: keep the pane
            // closed and let them pick from the tab's live cards instead.
            if (traceAutoOpen) {
              setTraceRunId(activity?.runId ?? null);
            } else {
              setTraceRunId((open) => traceTargetOnJump(chat, open));
            }
            setTab('assistants');
          }}
        >
          <span className="pending-answer-dot" />
          {/* Keyed so each new activity (thinking → tool → writing) replays the
              fade-in, giving the strip a rolling feel without faking a cycle. */}
          <span className="chat-live-status-text" key={liveStatusText}>
            {liveStatusText}
          </span>
          <span className="chat-live-status-link">
            {awaitingAnswer ? '去回答' : '查看助手'}
          </span>
        </button>
      )}

      {readOnly && (
        <div className="chat-banner">
          远端访客发起的共享运行 · 只读监控（不能在此发言或审批）
        </div>
      )}

      <Composer
        disabled={busy || chat.historyLoading || chat.turnSending || readOnly || panelRunning}
        busy={busy}
        placeholder={
          panelPending
            ? '发送第一条消息开始内阁会议…'
            : panelRunning
              ? '内阁会议进行中…'
              : busy
              ? '任务正在运行…'
              : readOnly
                ? '远端访客发起 · 只读监控'
                : '给 Agent 发消息'
        }
        showModel={Boolean(chat.sessionId || chat.pendingNew)}
        model={chat.model}
        models={models}
        modelsError={modelsError}
        imagesSupported={models.find((option) => option.id === chat.model)?.supportsImages !== false}
        parameters={models.find((option) => option.id === chat.model)?.parameters ?? []}
        modelParameters={chat.modelParameters}
        onModelChange={(model) => {
          // Keep only knobs the new model still supports; the rest fall back
          // to that model's defaults.
          const supported = models.find((option) => option.id === model)?.parameters ?? [];
          const next = Object.fromEntries(
            Object.entries(chat.modelParameters).filter(([key, value]) =>
              supported.some(
                (parameter) =>
                  parameter.id === key && parameter.values.some((option) => option.id === value),
              ),
            ),
          );
          void setSessionSelection(model, next);
        }}
        onParameterChange={(parameterId, valueId) => {
          const next = { ...chat.modelParameters };
          if (valueId === null) delete next[parameterId];
          else next[parameterId] = valueId;
          void setSessionSelection(chat.model, next);
        }}
        onSend={(text, attachmentIds, mentionIds, planId) => {
          // `/cabinet [idea]` starts a meeting instead of sending this turn;
          // the origin session travels along for the scout brief.
          const cabinet = parseCabinetCommand(text);
          if (cabinet) {
            openCabinet(cabinet.idea);
            return;
          }
          // One interactive path: create the session lazily if needed, open the
          // room stream, then POST a turn. Single-agent sessions simply route
          // that turn to the leader.
          void send(text, attachmentIds, mentionIds, planId).then(() => refreshAgents());
        }}
        canStop={!readOnly && !busy && roomRunning}
        onStop={stop}
        mentionAgents={mentionAgentList}
        quote={quote}
        onClearQuote={() => setQuote(null)}
        slashCommands={slashCommands}
        onSlashCommand={(id) => {
          if (id === 'cabinet') openCabinet();
          else setPlanPickerOpen(true);
        }}
        planRef={planRef}
        onClearPlanRef={() => setPlanRef(null)}
        onClearAgentContext={(agent) => void clearMentionContext(agent)}
      />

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

      {cabinetOpen && workspaceId && (
        <CreatePanelDialog
          workspaceId={workspaceId}
          workspaceName={workspaceName}
          initialIdea={cabinetIdea}
          sourceSessionId={chat?.sessionId ?? null}
          onClose={() => setCabinetOpen(false)}
          onCreated={(sessionId) => {
            setCabinetOpen(false);
            onOpenSession?.(sessionId);
          }}
        />
      )}

      <ContextMenu menu={menu} onClose={closeMenu} />

      {showPerms && chat.sessionId && (
        <SessionPermissionsDialog
          sessionId={chat.sessionId}
          runtime={chat.runtime}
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

/** `…/OpenProject/paboot`: the tail identifies the directory, the prefix does not. */
function shortCwd(path: string): string {
  const parts = path.split('/').filter(Boolean);
  if (parts.length <= 3) return path;
  return `…/${parts.slice(-3).join('/')}`;
}

const TRACE_AUTO_OPEN_KEY = 'paboot.trace.auto-open';

/**
 * Whether the live strip should reopen the run trace when the user jumps to
 * the assistant tab. Default on; the user turns it off by explicitly closing a
 * trace pane, and back on by opening one themselves.
 */
function readTraceAutoOpen(): boolean {
  try {
    return localStorage.getItem(TRACE_AUTO_OPEN_KEY) !== 'false';
  } catch {
    return true;
  }
}

function writeTraceAutoOpen(value: boolean): void {
  try {
    localStorage.setItem(TRACE_AUTO_OPEN_KEY, value ? 'true' : 'false');
  } catch {
    // Storage unavailable (e.g. privacy mode): keep the in-memory state only.
  }
}

/** The status strip's live-activity copy, per agent state. */
function activityLabel(activity: AgentActivity): string {
  switch (activity.kind) {
    case 'thinking':
      return '正在思考…';
    case 'tool':
      return activity.toolName ? `正在调用工具 ${activity.toolName}…` : '正在调用工具…';
    case 'writing':
      return '正在输出…';
    default:
      return '正在回答…';
  }
}
