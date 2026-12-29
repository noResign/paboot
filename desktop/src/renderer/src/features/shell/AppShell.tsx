import { Component, type ErrorInfo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useConnection } from '../../store/connection';
import { useScope, useSessions, visiblePeerSessions, visibleSessions } from '../../store/sessions';
import {
  activeWorkspaces,
  fallbackWorkspaceId,
  initialWorkspaceId,
  isPersonalSpace,
  workspaceLabel,
} from '../../store/workspaceList';
import { lastWorkspaceIdentity, readLastWorkspace, writeLastWorkspace } from '../../store/lastWorkspace';
import {
  applyWorkspaceOrder,
  readPinnedWorkspaces,
  readWorkspaceOrder,
  reorderWorkspaceOrder,
  resolveBarWorkspaces,
  togglePinnedWorkspace,
  writePinnedWorkspaces,
  writeWorkspaceOrder,
} from '../../store/pinnedWorkspaces';
import { lastSessionKey, readLastSession, writeLastSession } from '../../store/lastSession';
import { readPersonalWelcomeDone, writePersonalWelcomeDone } from '../../store/personalWelcome';
import { useChat, type NewSessionOptions } from '../../store/chat';
import { subscribeOpenSession, subscribeWorkspaceBotsChanged } from '../../store/sessionBus';
import { bypassAllowedOf, useConfig } from '../../store/config';
import { clampPermissionMode } from '../../../../shared/runtime-identity';
import { apiErrorOf } from '../../../../shared/errors';
import { ASIDE_MIN, useAppearance, type ThemePreference } from '../../store/appearance';
import {
  failedKey,
  mergeNeedsInputKey,
  mergeWorkspaceNeedsInputKey,
  needsInputKey,
  parseNeedsInput,
  workspaceNeedsInputKey,
} from '../../store/chat/selectors';
import { api } from '../../ipc/client';
import { Icon } from '../../ui/Icon';
import { SessionList } from '../sessions/SessionList';
import { ChatView } from '../chat/ChatView';
import { NewSessionDialog } from '../new-session/NewSessionDialog';
import { SettingsPage, type SettingsSection } from '../settings/SettingsPage';
import { WorkspaceOverview } from '../workspaces/WorkspaceOverview';
import { ChatAside, type AsideOpenFileRequest } from '../files/ChatAside';
import { CommandPalette } from '../palette/CommandPalette';
import { ShortcutHelp } from '../palette/ShortcutHelp';
import { ConnectionSwitcher } from '../connect/ConnectionSwitcher';
import { useToolGroups } from '../chat/toolGroups';
import { comboLabel, isEditableTarget, isModifierless, matchShortcut, matchWorkspaceDigit } from '../../shortcuts/shortcuts';
import { IS_MAC, IS_WINDOWS } from '../../ui/platform';
import { createWindowFocus } from './windowFocus';
import { PersonalWelcome } from './PersonalWelcome';
import { ActivityBar, type ActivityNavItem, type ShellPage } from './ActivityBar';
import { WorkspaceTabs } from './WorkspaceTabs';
import { KnowledgePanel } from '../knowledge/KnowledgePanel';
import { KnowledgeLinkContext, type KnowledgeLinkHandlers } from '../knowledge/KnowledgeLinkContext';
import { resolveKnowledgeLink, resolveWorkspaceFileLink } from '../knowledge/knowledgeLink';
import {
  resolveScopedChoice,
  resolveWorkspaceSwitchTarget,
  workspaceViewKey,
  type ConnectionScopedChoice,
  type WorkspaceViewSnapshot,
} from './workspaceViewState';
import { ensureBuiltinShellModules } from './builtinModules';
import { ensureCustomShellModules } from './customModules';
import {
  shellModules,
  type ShellModuleContext,
  type ShellStartSessionOptions,
} from './moduleRegistry';
import type { PaletteItem } from '../../commands/palette';
import { runtimeIdentity } from '../../../../shared/runtime-identity';
import type { AgentProfileDto, SessionDto } from '../../../../shared/contract';

ensureBuiltinShellModules();
ensureCustomShellModules();

/** One per renderer process — see `windowFocus.ts` for why it is memoized. */
const windowFocus = createWindowFocus(() => window.paboot.focusSession());

type Page = ShellPage;
const ACTIVITY_BAR_WIDTH = 48;

/**
 * macOS runs with `titleBarStyle: 'hiddenInset'` (src/main/window.ts), so the
 * traffic lights float over the web content rather than sitting in a title bar.
 * The class reserves the strip they occupy — see `.shell.darwin` in app.css.
 * (`IS_MAC` itself lives in `ui/platform`.)
 */

/** How often the rail re-asks the daemon what is running (sessions.md §6.2). */
const SESSION_POLL_MS = 5000;
/** The narrowest conversation column that still fits its header/action row. */
const CHAT_FLOOR = 560;

/**
 * Left rail + main area. Desktop shows the list and the content side by side
 * rather than pushing pages — "which session is running / waiting on me" has to
 * be visible without navigating.
 */
/**
 * Invokes `module.render(context)` *inside* `ModuleErrorBoundary`'s subtree so
 * synchronous render exceptions from custom space modules are caught instead
 * of throwing during `AppShell`'s own render pass.
 */
function ModuleRenderHost({
  render,
  context,
}: {
  render: (context: ShellModuleContext) => ReactNode;
  context: ShellModuleContext;
}): ReactNode {
  return render(context);
}

class ModuleErrorBoundary extends Component<
  { moduleId: string; onBack: () => void; children: ReactNode },
  { error: Error | null }
> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  override componentDidUpdate(prevProps: { moduleId: string }): void {
    if (prevProps.moduleId !== this.props.moduleId && this.state.error) {
      this.setState({ error: null });
    }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[shellModules] module "${this.props.moduleId}" crashed:`, error, info);
  }

  override render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <div className="main-body" style={{ padding: 24 }}>
        <h3>扩展页面加载异常</h3>
        <p className="hint">{this.state.error.message || '该空间扩展视图遇到了未捕获错误。'}</p>
        <button
          className="btn"
          type="button"
          onClick={() => {
            this.setState({ error: null });
            this.props.onBack();
          }}
        >
          返回会话
        </button>
      </div>
    );
  }
}

export function AppShell() {
  // Several hosts can be live at once (§4); the rail and main area are scoped to
  // whichever one is current.
  const connectionId = useConnection((state) => state.activeId);
  // The daemon's stable identity — survives LAN ↔ loopback address changes.
  const serverId = useConnection(
    (state) => state.views.find((view) => view.id === state.activeId)?.serverId ?? null,
  );
  const disconnectAll = useConnection((state) => state.disconnectAll);
  const scope = useScope(connectionId);
  const loadConfig = useConfig((state) => state.load);
  const daemonConfig = useConfig((state) => state.config);
  const loadWorkspaces = useSessions((state) => state.loadWorkspaces);
  const loadSessions = useSessions((state) => state.loadSessions);
  const patchTitle = useSessions((state) => state.patchTitle);
  const dropSession = useSessions((state) => state.remove);

  const openSession = useChat((state) => state.openSession);
  const startNew = useChat((state) => state.startNew);
  const stopRun = useChat((state) => state.stop);
  const activeChat = useChat((state) => {
    if (!state.activeKey || !connectionId) return undefined;
    const chat = state.byKey[state.activeKey];
    return chat?.connectionId === connectionId ? chat : undefined;
  });
  // Stable primitives, so a streamed token does not re-render the whole shell.
  const chatWaitingKey = useChat((state) => needsInputKey(state.byKey));
  const chatWorkspaceWaitingKey = useChat((state) => workspaceNeedsInputKey(state.byKey));
  const failedIds = useChat((state) => failedKey(state.failedIds));

  const railWidth = useAppearance((state) => state.railWidth);
  const setRailWidth = useAppearance((state) => state.setRailWidth);
  const zoom = useAppearance((state) => state.zoom);
  const setZoom = useAppearance((state) => state.setZoom);
  const setTheme = useAppearance((state) => state.setTheme);
  const toggleToolGroups = useToolGroups((state) => state.toggleAll);
  const asideVisible = useAppearance((state) => state.asideVisible);
  const asideWidth = useAppearance((state) => state.asideWidth);
  const toggleAside = useAppearance((state) => state.toggleAside);
  const setAsideVisible = useAppearance((state) => state.setAsideVisible);
  const railVisible = useAppearance((state) => state.railVisible);
  const toggleRail = useAppearance((state) => state.toggleRail);
  const chatVisible = useAppearance((state) => state.chatVisible);
  const toggleChat = useAppearance((state) => state.toggleChat);

  /*
   * host → workspace → session → run is a nested chain of ids: a workspace id
   * only means something on the connection it was picked on. Keeping the choice
   * in one piece with its connection lets the mismatch be resolved *during
   * render*, so switching hosts never leaves a render holding the previous
   * host's workspace id. Resetting it in an effect (the obvious version) did:
   * the sessions effect then fired once with `(new connection, old workspace)`,
   * and the daemon answered `GET /api/sessions?workspaceId=<unknown>` with 404 —
   * the rail flashed「加载失败（HTTP 404）」before the real list arrived.
   */
  const [workspaceChoice, setWorkspaceChoice] = useState<ConnectionScopedChoice<string>>({
    connectionId: null,
    value: '',
  });
  const workspaceId = resolveScopedChoice(workspaceChoice, connectionId, '');
  const setWorkspaceId = useCallback(
    (value: string) => setWorkspaceChoice({ connectionId, value }),
    [connectionId],
  );
  const workspaceIdentity = lastWorkspaceIdentity(connectionId, serverId);
  const [personalWelcomeDone, setPersonalWelcomeDone] = useState(() =>
    readPersonalWelcomeDone(workspaceIdentity),
  );
  // Session ids are host-scoped just like workspace ids: resolving against the
  // current `connectionId` during render prevents effects in the switch commit
  // from calling `openSession(newHost, oldHostSessionId)` (HTTP 404).
  const [selectedChoice, setSelectedChoice] = useState<ConnectionScopedChoice<string | null>>({
    connectionId: null,
    value: null,
  });
  const selectedId = resolveScopedChoice(selectedChoice, connectionId, null);
  const setSelectedId = useCallback(
    (value: string | null) => setSelectedChoice({ connectionId, value }),
    [connectionId],
  );
  /** Page/session to return to when the workspace overview was opened from somewhere. */
  const [overviewReturn, setOverviewReturn] = useState<{ page: Page; sessionId: string | null } | null>(null);
  /**
   * The overview is a *view* over the live chat, not a reason to tear it down.
   * `leave()` here would make returning re-fetch the session and replay its run —
   * a full skeleton flash for a navigation that never left the session.
   */
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [newSessionOpen, setNewSessionOpen] = useState(false);
  const [page, setPage] = useState<Page>('chat');
  /** When set, the Tasks page shows only this session's tasks. */
  const [taskFilter, setTaskFilter] = useState<{ id: string; title: string | null } | null>(null);
  // Which settings section is showing; kept here so the palette can open one directly.
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('connection');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [workspacePickerOpen, setWorkspacePickerOpen] = useState(false);
  const [pinnedWorkspaceIds, setPinnedWorkspaceIds] = useState<string[] | null>(() =>
    readPinnedWorkspaces(workspaceIdentity),
  );
  const [workspaceOrder, setWorkspaceOrder] = useState<string[]>(() =>
    readWorkspaceOrder(workspaceIdentity),
  );
  const [helpOpen, setHelpOpen] = useState(false);
  const [polledRunningWsIds, setPolledRunningWsIds] = useState<string[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  // The window width decides whether the rail can stay beside the file panel.
  // Tracked here (not in CSS) because the decision changes *which* column is
  // rendered, and the rail's collapse state is persisted while this is not.
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  // The palette searches every workspace, not just the one the rail shows.
  // Fetched fresh each time it opens; until then it falls back to the rail's list.
  const [paletteSessions, setPaletteSessions] = useState<SessionDto[] | null>(null);
  const [workspaceBots, setWorkspaceBots] = useState<AgentProfileDto[]>([]);
  const [pendingClearBot, setPendingClearBot] = useState<{
    bot: AgentProfileDto;
    sessionId: string;
  } | null>(null);
  const [clearingBotHistory, setClearingBotHistory] = useState(false);

  const failed = useMemo(() => new Set(failedIds ? failedIds.split(',') : []), [failedIds]);
  // The loaded batch only belongs to the workspace it was fetched for. Anything
  // else — the "every workspace" answer that used to land before the default
  // workspace resolved, or a batch left over mid-switch — must not render.
  const sessions = useMemo(() => visibleSessions(scope, workspaceId), [scope, workspaceId]);
  const peerSessions = useMemo(() => visiblePeerSessions(scope, workspaceId), [scope, workspaceId]);
  // Pending approvals for never-opened sessions (e.g. delegated children) come
  // from the polled session list; merge per session with the chat-store state.
  const waitingKey = useMemo(
    () => mergeNeedsInputKey(chatWaitingKey, sessions),
    [chatWaitingKey, sessions],
  );
  const workspaceWaitingKey = useMemo(
    () => mergeWorkspaceNeedsInputKey(chatWorkspaceWaitingKey, workspaceId, sessions),
    [chatWorkspaceWaitingKey, workspaceId, sessions],
  );
  const needsInput = useMemo(() => parseNeedsInput(waitingKey), [waitingKey]);
  const workspaceNeedsInput = useMemo(
    () => new Set(workspaceWaitingKey ? workspaceWaitingKey.split(',') : []),
    [workspaceWaitingKey],
  );
  const runningWorkspaces = useMemo(() => {
    const ids = new Set(polledRunningWsIds);
    if (workspaceId && sessions.some((session) => session.running)) {
      ids.add(workspaceId);
    }
    return ids;
  }, [polledRunningWsIds, workspaceId, sessions]);
  const selectedWorkspace = scope.workspaces.find((workspace) => workspace.id === workspaceId) ?? null;
  const selectedWorkspaceLabel = workspaceLabel(selectedWorkspace);
  const hasDevWorkspace = useMemo(
    () => scope.workspaces.some((workspace) => workspace.family !== 'life' && workspace.enabled),
    [scope.workspaces],
  );
  const sessionsLoaded = scope.sessionsWorkspaceId === workspaceId;
  const showPersonalWelcome =
    Boolean(connectionId) &&
    !personalWelcomeDone &&
    !hasDevWorkspace &&
    selectedWorkspace !== undefined &&
    selectedWorkspace !== null &&
    isPersonalSpace(selectedWorkspace) &&
    sessionsLoaded &&
    sessions.length === 0 &&
    !scope.loading;
  /**
   * The overview takes the main area while it is open — and whenever no chat is
   * open at all (fresh launch, just switched workspace, deleted session). The
   * chat can be alive underneath it; the rail selection says what is *shown*.
   */
  const mainShowsOverview = overviewOpen || !activeChat;

  // Security profile is daemon-wide and can change when the host changes.
  useEffect(() => {
    void loadConfig(true);
  }, [connectionId, loadConfig]);

  useEffect(() => {
    setPersonalWelcomeDone(readPersonalWelcomeDone(workspaceIdentity));
    setPinnedWorkspaceIds(readPinnedWorkspaces(workspaceIdentity));
    setWorkspaceOrder(readWorkspaceOrder(workspaceIdentity));
  }, [workspaceIdentity]);

  useEffect(() => {
    setTaskFilter(null);
  }, [connectionId, workspaceId]);

  // A different host means a different workspace & session list: both choices
  // are already connection-scoped and read as empty on the first render for the
  // new host, so only non-scoped shell UI states reset here.
  useEffect(() => {
    setOverviewOpen(false);
    setOverviewReturn(null);
    setWorkspacePickerOpen(false);
    setPolledRunningWsIds([]);
  }, [connectionId]);

  // Workspaces first: they decide which workspace's sessions to ask for.
  useEffect(() => {
    if (!connectionId) return;
    void loadWorkspaces(connectionId);
  }, [connectionId, loadWorkspaces]);

  // Sessions only once a workspace is chosen. Never with an empty id — the daemon
  // answers that with *every* workspace's sessions, which is the batch that used
  // to flash into the rail before the default workspace resolved.
  useEffect(() => {
    if (!connectionId || !workspaceId) return;
    void loadSessions(connectionId, workspaceId);
  }, [connectionId, workspaceId, loadSessions]);

  const loadWorkspaceBots = useCallback(
    async (targetWorkspaceId: string): Promise<void> => {
      const res = await api.workspaceAgents(targetWorkspaceId);
      if (!res.ok) return;
      setWorkspaceBots(res.data.agents.filter((agent) => agent.enabled));
    },
    [],
  );

  // Keep the left-rail permanent Bots list fresh on workspace/host switch and
  // whenever the user returns from Settings → Bots.
  useEffect(() => {
    if (!connectionId || !workspaceId) {
      setWorkspaceBots([]);
      return;
    }
    if (page !== 'chat') return;
    let live = true;
    void api.workspaceAgents(workspaceId).then((res) => {
      if (!live || !res.ok) return;
      setWorkspaceBots(res.data.agents.filter((agent) => agent.enabled));
    });
    return () => {
      live = false;
    };
  }, [connectionId, workspaceId, page]);

  /*
   * The rail's running marker comes from polling, not push (sessions.md §6.2):
   * a run another device started, or one that ended while this client was
   * looking at a different session, is only visible if we ask again. The tray
   * count and the rail-foot count are fed from the same list, so they go stale
   * with it. Silent, so a poll never flashes skeletons over what is on screen.
   */
  useEffect(() => {
    if (!connectionId || !workspaceId) return;
    let live = true;
    let inFlight = false;
    const pollRuns = async (): Promise<void> => {
      const res = await api.activeRuns();
      if (!live || !res.ok) return;
      const next = [
        ...new Set(
          (res.data?.runs ?? [])
            .map((run) => run.workspaceId)
            .filter((id): id is string => typeof id === 'string' && id.length > 0),
        ),
      ].sort();
      setPolledRunningWsIds((prev) =>
        prev.length === next.length && prev.every((id, i) => id === next[i]) ? prev : next,
      );
    };
    void pollRuns();
    const timer = setInterval(() => {
      if (inFlight) return;
      inFlight = true;
      void Promise.all([
        loadSessions(connectionId, workspaceId, { silent: true }),
        pollRuns(),
      ]).finally(() => {
        inFlight = false;
      });
    }, SESSION_POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [connectionId, workspaceId, loadSessions]);

  // Open where this device left off: the workspace it used last, then the
  // daemon default, then the first. Waits for the list so a stale remembered id
  // is never requested.
  useEffect(() => {
    if (workspaceId || scope.workspaces.length === 0) return;
    const chosen = initialWorkspaceId(scope.workspaces, readLastWorkspace(workspaceIdentity));
    if (chosen) setWorkspaceId(chosen);
  }, [scope.workspaces, workspaceId, workspaceIdentity, setWorkspaceId]);

  // Remember the selection per daemon so the next launch opens it.
  useEffect(() => {
    if (workspaceId) writeLastWorkspace(workspaceIdentity, workspaceId);
  }, [workspaceId, workspaceIdentity]);

  const sessionMemoryKey = lastSessionKey(workspaceIdentity, workspaceId || null);
  /** Restore at most once per workspace visit — a manual "new session" must not be undone. */
  const restoredSessionKey = useRef<string | null>(null);
  /** Remember the page/overview/session each workspace was showing before switching away. */
  const workspaceViewsRef = useRef<Map<string, WorkspaceViewSnapshot>>(new Map());

  useEffect(() => {
    restoredSessionKey.current = null;
  }, [connectionId]);

  // Remember the open session per workspace, so switching hosts restores it.
  useEffect(() => {
    if (!sessionMemoryKey || !selectedId) return;
    writeLastSession(sessionMemoryKey, selectedId);
  }, [sessionMemoryKey, selectedId]);

  // Restore only after the workspace's list actually arrived: opening a stale id
  // would show an empty chat, and the selection would then be written back.
  useEffect(() => {
    if (!connectionId || !sessionMemoryKey || selectedId) return;
    if (page !== 'chat' || overviewOpen) return;
    if (scope.loading || sessions.length === 0) return;
    if (restoredSessionKey.current === sessionMemoryKey) return;
    restoredSessionKey.current = sessionMemoryKey;
    const remembered = readLastSession(sessionMemoryKey);
    if (!remembered) return;
    if (!sessions.some((session) => session.id === remembered)) {
      writeLastSession(sessionMemoryKey, null);
      return;
    }
    setPage('chat');
    setSelectedId(remembered);
    void openSession(connectionId, remembered);
  }, [connectionId, sessionMemoryKey, selectedId, page, overviewOpen, scope.loading, sessions, openSession]);

  // Returning to `chat` after a workspace switch that restored a non-chat page
  // leaves `selectedId` highlighted while `activeChat` was cleared by `leave()`.
  // Re-open the selected session instead of dropping into the workspace overview.
  useEffect(() => {
    if (!connectionId || page !== 'chat' || overviewOpen || !selectedId) return;
    if (activeChat?.sessionId === selectedId) return;
    if (activeChat && activeChat.sessionId === null) return;
    void openSession(connectionId, selectedId);
  }, [connectionId, page, overviewOpen, selectedId, activeChat, openSession]);

  // The chosen workspace can disappear or be deactivated under us — fall back to
  // another enabled workspace rather than keeping a dead selection.
  useEffect(() => {
    if (!workspaceId || scope.workspaces.length === 0) return;
    const current = scope.workspaces.find((workspace) => workspace.id === workspaceId);
    if (current?.enabled) return;
    setWorkspaceId(fallbackWorkspaceId(scope.workspaces) ?? '');
    setSelectedId(null);
    useChat.getState().leave();
  }, [scope.workspaces, workspaceId]);

  // A brand-new session only learns its id when the daemon answers the first
  // prompt; highlight it in the rail without re-opening it (that would reload
  // history mid-stream). The overview deliberately deselects, so it must not be
  // dragged back to the session underneath.
  useEffect(() => {
    if (overviewOpen) return;
    if (activeChat?.sessionId && activeChat.sessionId !== selectedId) setSelectedId(activeChat.sessionId);
  }, [activeChat?.sessionId, selectedId, overviewOpen]);

  useEffect(() => {
    const onResize = (): void => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 2400);
    return () => clearTimeout(timer);
  }, [toast]);

  // The command palette spans the whole host, so it needs a session list the
  // rail deliberately doesn't hold (the rail only ever shows one workspace).
  // Pulled on open — a snapshot is enough for search.
  useEffect(() => {
    if (!paletteOpen || !connectionId) return;
    let cancelled = false;
    void api.sessions().then((res) => {
      if (!cancelled && res.ok) setPaletteSessions(res.data.sessions);
    });
    return () => {
      cancelled = true;
    };
  }, [paletteOpen, connectionId]);

  // The tray lives in main; only the renderer knows what is running.
  useEffect(() => {
    const running = sessions.filter((session) => session.running);
    void window.paboot.trayState({
      runningCount: running.length,
      sessions: running.map((session) => ({ id: session.id, title: session.title ?? '未命名会话' })),
    });
  }, [sessions]);

  /*
   * Report which session this window shows: the notification rule needs it, and
   * only main can see every window (§7.4). One window announcing a session that
   * another window is already displaying is the bug this prevents. The overview
   * is not the session, even though the chat stays loaded underneath.
   */
  useEffect(() => {
    void window.paboot.setActiveSession(overviewOpen ? null : (activeChat?.sessionId ?? null));
  }, [activeChat?.sessionId, overviewOpen]);

  // A second window is created with a session to focus; pull it once at boot.
  useEffect(() => {
    if (!connectionId) return;
    void windowFocus.session().then((sessionId) => {
      // No `live` guard on purpose — the pull is one-shot for the process.
      if (!sessionId || !windowFocus.claim()) return;
      setPage('chat');
      setSelectedId(sessionId);
      setOverviewOpen(false);
      setOverviewReturn(null);
      void openSession(connectionId, sessionId);
    });
  }, [connectionId, openSession]);

  // A tray entry or a notification click asked for a specific session.
  useEffect(
    () =>
      window.paboot.onSelectSession((sessionId) => {
        setPage('chat');
        setSelectedId(sessionId);
        setOverviewOpen(false);
        setOverviewReturn(null);
        if (connectionId) void openSession(connectionId, sessionId);
      }),
    [connectionId, openSession],
  );

  // Every daemon workspace is user-visible now: the life workspace is the
  // built-in first-run space and all dev workspaces are explicit choices.
  // Inactive spaces stay in Settings for reactivation, but are not switchable
  // from the session page.
  const shownWorkspaces = useMemo(
    () => applyWorkspaceOrder(activeWorkspaces(scope.workspaces), workspaceOrder),
    [scope.workspaces, workspaceOrder],
  );
  const currentIsVisible = shownWorkspaces.some((workspace) => workspace.id === workspaceId);
  const { barWorkspaces, ephemeralIds: ephemeralWorkspaceIds } = useMemo(
    () =>
      resolveBarWorkspaces(
        shownWorkspaces,
        pinnedWorkspaceIds,
        workspaceId,
        currentIsVisible ? null : selectedWorkspace,
        workspaceOrder,
      ),
    [shownWorkspaces, pinnedWorkspaceIds, workspaceId, currentIsVisible, selectedWorkspace, workspaceOrder],
  );

  const handleReorderWorkspaceTab = useCallback(
    (sourceId: string, targetId: string, position: 'before' | 'after') => {
      const visibleIds = shownWorkspaces.map((ws) => ws.id);
      // A fallback tab (inactive / not in the list) has no slot to move into.
      if (!visibleIds.includes(sourceId) || !visibleIds.includes(targetId)) return;
      // Side effects stay out of state updaters (StrictMode may invoke them twice).
      const next = reorderWorkspaceOrder(visibleIds, workspaceOrder, sourceId, targetId, position);
      setWorkspaceOrder(next);
      writeWorkspaceOrder(workspaceIdentity, next);
      // Dragging a temporary (unpinned) tab into a specific position pins it there.
      if (pinnedWorkspaceIds !== null && !pinnedWorkspaceIds.includes(sourceId)) {
        const nextPinned = togglePinnedWorkspace(visibleIds, pinnedWorkspaceIds, sourceId);
        setPinnedWorkspaceIds(nextPinned);
        writePinnedWorkspaces(workspaceIdentity, nextPinned);
      }
    },
    [shownWorkspaces, workspaceOrder, pinnedWorkspaceIds, workspaceIdentity],
  );

  const handleToggleWorkspacePin = useCallback(
    (targetId: string) => {
      const visibleIds = shownWorkspaces.map((ws) => ws.id);
      setPinnedWorkspaceIds((prev) => {
        const next = togglePinnedWorkspace(visibleIds, prev, targetId);
        writePinnedWorkspaces(workspaceIdentity, next);
        return next;
      });
    },
    [shownWorkspaces, workspaceIdentity],
  );

  const handleResetWorkspacePins = useCallback(() => {
    setPinnedWorkspaceIds(null);
    writePinnedWorkspaces(workspaceIdentity, null);
  }, [workspaceIdentity]);
  /*
   * Four columns are more than a 1280–1440 window can hold. The panel's width
   * is capped so the chat keeps CHAT_FLOOR even at the aside's maximum; the
   * rail only starves when even ASIDE_MIN cannot leave the floor (small
   * windows), and never when the conversation column is collapsed — there is
   * nothing to protect then.
   */
  const railSpace = ACTIVITY_BAR_WIDTH + (page === 'chat' && railVisible ? railWidth : 0);
  const maxAsideWidth = Math.max(ASIDE_MIN, viewportWidth - railSpace - CHAT_FLOOR);
  const effectiveAsideWidth = Math.min(asideWidth, maxAsideWidth);
  const starveIfRailShown =
    asideVisible &&
    chatVisible &&
    page === 'chat' &&
    viewportWidth - ACTIVITY_BAR_WIDTH - railWidth - effectiveAsideWidth < CHAT_FLOOR;
  const railStarved = railVisible && starveIfRailShown;

  /**
   * ⌘B / the strip. Asking for the rail when the file panel is what is in the
   * way closes the panel instead of toggling a flag that cannot change the
   * screen; asking from the collapsed state does both.
   */
  function toggleRailOrMakeRoom(): void {
    if (railVisible && !railStarved) {
      toggleRail();
      return;
    }
    if (!railVisible && !starveIfRailShown) {
      toggleRail();
      return;
    }
    toggleAside();
    if (!railVisible) toggleRail();
  }
  const overlayOpen =
    paletteOpen || workspacePickerOpen || helpOpen || newSessionOpen || pendingClearBot !== null;

  const selectRef = useRef(select);
  selectRef.current = select;
  useEffect(() => subscribeOpenSession((id) => selectRef.current(id)), []);

  const workspaceIdRef = useRef(workspaceId);
  workspaceIdRef.current = workspaceId;
  useEffect(
    () =>
      subscribeWorkspaceBotsChanged((changedWsId) => {
        if (changedWsId && changedWsId === workspaceIdRef.current) {
          void loadWorkspaceBots(changedWsId);
        }
      }),
    [loadWorkspaceBots],
  );

  function openSettings(section: SettingsSection = 'connection'): void {
    setSettingsSection(section);
    setPage('settings');
  }

  function select(id: string): void {
    setPage('chat');
    setSelectedId(id);
    setOverviewOpen(false);
    setOverviewReturn(null);
    if (!connectionId) return;
    // Clicking the session that is already live must not re-open it: that would
    // throw away the transcript and its stream just to rebuild the same
    // conversation. A failed open is the exception — re-click is the retry.
    const live = activeChat?.sessionId === id && !activeChat.error;
    // A run another device started while this one was elsewhere: the rail knows
    // it (its poll says running) but the store has no stream, so a plain render
    // would show a stale transcript. Re-opening is how the stream is attached.
    // Room sessions never have a per-run `streamId`; without the room check,
    // clicking the already-open session mid-run rebuilds (and detaches) it.
    const streaming =
      activeChat !== undefined && (activeChat.streamId !== null || activeChat.roomStreamId !== null);
    const missedRun = live && !streaming && sessions.some((s) => s.id === id && s.running);
    if (!live || missedRun) {
      void openSession(connectionId, id);
    }
  }

  /**
   * Open a session picked from the palette. If it lives in another workspace,
   * switch there first — the rail only ever shows the current workspace, so
   * otherwise there would be no row to highlight.
   */
  const openSessionIn = useCallback(
    (id: string, targetWorkspaceId: string | null): void => {
      if (targetWorkspaceId && targetWorkspaceId !== workspaceId) setWorkspaceId(targetWorkspaceId);
      select(id);
    },
    [workspaceId, setWorkspaceId, select],
  );

  function switchWorkspace(id: string): void {
    if (!shownWorkspaces.some((workspace) => workspace.id === id)) return;
    if (id === workspaceId) return;

    const currentViewKey = workspaceViewKey(connectionId, workspaceId || null);
    if (currentViewKey) {
      workspaceViewsRef.current.set(currentViewKey, {
        page,
        overviewOpen: page === 'chat' && mainShowsOverview,
        selectedId: selectedId ?? activeChat?.sessionId ?? null,
        settingsSection,
      });
    }

    const targetViewKey = workspaceViewKey(connectionId, id);
    const saved = targetViewKey ? workspaceViewsRef.current.get(targetViewKey) : undefined;
    const resolved = resolveWorkspaceSwitchTarget(saved);
    const nextMemoryKey = lastSessionKey(workspaceIdentity, id);

    // Allow `lastSession` auto-restore only on first visit (or when the saved
    // chat view had no active session), and prevent it from overriding an
    // explicitly restored overview / non-chat page / session.
    restoredSessionKey.current = resolved.skipLastSessionRestore ? nextMemoryKey : null;

    setWorkspaceId(id);
    setTaskFilter(null);
    setPage(resolved.page);
    if (resolved.settingsSection) setSettingsSection(resolved.settingsSection);
    setOverviewOpen(resolved.overviewOpen);
    setOverviewReturn(null);
    setSelectedId(resolved.selectedId);

    if (resolved.openSessionId && connectionId) {
      void openSession(connectionId, resolved.openSessionId);
    } else {
      useChat.getState().leave();
    }
  }

  function stepWorkspace(delta: number): void {
    const list = barWorkspaces.length >= 2 ? barWorkspaces : shownWorkspaces;
    if (list.length < 2) return;
    const index = list.findIndex((workspace) => workspace.id === workspaceId);
    const start = index < 0 ? 0 : index;
    const next = list[(start + delta + list.length) % list.length];
    if (next && next.id !== workspaceId) switchWorkspace(next.id);
  }

  /**
   * Take over the main area with the workspace overview. The chat underneath is
   * kept alive: this is navigation, not a session switch, so returning is a
   * render — no refetch, no history skeleton, no run replay.
   */
  function showOverview(): void {
    // Remember where we came from. Re-opening the overview (e.g. from its own
    // directory filter) must not overwrite the earlier target.
    setOverviewReturn((previous) => (overviewOpen ? previous : { page, sessionId: selectedId }));
    setPage('chat');
    setSelectedId(null);
    setOverviewOpen(true);
  }

  const canLeaveOverview =
    overviewReturn !== null &&
    (overviewReturn.page !== 'chat' ||
      (!!overviewReturn.sessionId && sessions.some((session) => session.id === overviewReturn.sessionId)));

  function leaveOverview(): void {
    if (!overviewReturn) return;
    const target = overviewReturn;
    setOverviewReturn(null);
    setOverviewOpen(false);
    if (target.sessionId && sessions.some((session) => session.id === target.sessionId)) {
      select(target.sessionId);
      return;
    }
    setPage(target.page);
  }

  function stepSession(delta: number): void {
    if (sessions.length === 0) return;
    const index = sessions.findIndex((session) => session.id === selectedId);
    const next = sessions[(index + delta + sessions.length) % sessions.length];
    if (next) select(next.id);
  }

  function refresh(): void {
    if (!connectionId) return;
    // Refresh both: a workspace another device just created only shows up if we
    // re-ask for the list (the poll below only re-reads sessions).
    void loadWorkspaces(connectionId, { silent: true });
    if (workspaceId) {
      void loadSessions(connectionId, workspaceId);
      void loadWorkspaceBots(workspaceId);
    }
  }

  function openBot(bot: AgentProfileDto, opts?: { forceNew?: boolean }): void {
    if (!connectionId) return;
    const existing = opts?.forceNew
      ? undefined
      : sessions.find((session) => session.directAgentId === bot.id);
    if (existing) {
      select(existing.id);
      return;
    }
    const allowed = bypassAllowedOf(daemonConfig);
    const defaultMode = bot.readOnly
      ? 'readOnly'
      : clampPermissionMode(
          selectedWorkspace?.defaultPermissionMode ?? daemonConfig?.defaultPermissionMode ?? 'auto',
          allowed,
        );
    setPage('chat');
    setSelectedId(null);
    setOverviewOpen(false);
    setOverviewReturn(null);
    startNew(connectionId, {
      runtime: bot.backend,
      workspaceId: workspaceId || null,
      permissionMode: defaultMode,
      agentId: bot.id,
      agentName: bot.name,
    });
  }

  async function clearBotHistory(
    bot: AgentProfileDto | null,
    sessionId: string,
  ): Promise<void> {
    const botLabel = bot ? `与「${bot.name}」的` : '';
    const res = await api.clearSessionHistory(sessionId);
    if (res.ok) {
      if (connectionId && workspaceId) {
        void loadSessions(connectionId, workspaceId);
      }
      if (selectedId === sessionId || activeChat?.sessionId === sessionId) {
        if (connectionId) {
          useChat.getState().leave();
          void openSession(connectionId, sessionId);
        }
      }
      setToast(`已清空${botLabel}聊天记录（对应 runtime 原生会话已同步删除）`);
      return;
    }
    if (res.status === 409) {
      setToast('该 Bot 正在回答中，请等待完成后再清空');
      return;
    }
    // Backward compatibility with older daemons that predate `POST /clear-history`.
    // Exclude `session_not_found` so a genuinely missing session is not misread
    // as an unsupported route.
    if (res.status === 404 && apiErrorOf(res.data).apiCode !== 'session_not_found') {
      const del = await api.deleteSession(sessionId);
      if (!del.ok) {
        setToast('清空聊天记录失败');
        return;
      }
      if (connectionId) dropSession(connectionId, sessionId);
      if (sessionMemoryKey && readLastSession(sessionMemoryKey) === sessionId) {
        writeLastSession(sessionMemoryKey, null);
      }
      setOverviewReturn((previous) =>
        previous?.sessionId === sessionId ? { ...previous, sessionId: null } : previous,
      );
      if (bot && (selectedId === sessionId || activeChat?.sessionId === sessionId)) {
        openBot(bot, { forceNew: true });
      }
      setToast(`已清空${botLabel}聊天记录（对应 runtime 原生会话已同步删除）`);
      return;
    }
    setToast('清空聊天记录失败');
  }

  async function renameSession(id: string, title: string): Promise<void> {
    const res = await api.renameSession(id, title);
    if (!res.ok) {
      setToast('重命名失败');
      return;
    }
    if (connectionId) {
      patchTitle(connectionId, id, title);
      useChat.getState().patchTitle(connectionId, id, title);
    }
  }

  async function deleteSession(id: string): Promise<void> {
    const res = await api.deleteSession(id);
    if (!res.ok) {
      setToast('删除失败');
      return;
    }
    if (connectionId) dropSession(connectionId, id);
    // The overview deselects the rail but keeps the chat loaded, so `selectedId`
    // alone is not enough to tell which session is actually on screen.
    if (selectedId === id || activeChat?.sessionId === id) {
      setSelectedId(null);
      useChat.getState().leave();
    }
    setOverviewReturn((previous) =>
      previous?.sessionId === id ? { ...previous, sessionId: null } : previous,
    );
    if (sessionMemoryKey && readLastSession(sessionMemoryKey) === id) {
      writeLastSession(sessionMemoryKey, null);
    }
    setToast('会话已删除');
  }

  function copyText(text: string): void {
    void navigator.clipboard.writeText(text).then(
      () => setToast('已复制'),
      () => setToast('复制失败'),
    );
  }

  function createSession(options: NewSessionOptions): void {
    if (!connectionId) return;
    setNewSessionOpen(false);
    setPage('chat');
    setSelectedId(null);
    setOverviewOpen(false);
    setOverviewReturn(null);
    startNew(connectionId, { ...options, workspaceId: workspaceId || null });
  }

  /** Leave the current page; from the overview, return to where it was opened. */
  function goBack(): void {
    if (page !== 'chat') {
      setPage('chat');
      return;
    }
    // `overviewReturn` is only set while the overview is up, so this cannot fire
    // from a normal chat page.
    if (canLeaveOverview) leaveOverview();
  }

  const actions: Record<string, () => void> = {
    'command-palette': () => {
      setWorkspacePickerOpen(false);
      setPaletteOpen((open) => !open);
    },
    'workspace-switcher': () => {
      setPaletteOpen(false);
      setWorkspacePickerOpen((open) => !open);
    },
    'prev-workspace': () => stepWorkspace(-1),
    'next-workspace': () => stepWorkspace(1),
    'new-session': () => setNewSessionOpen(true),
    'toggle-rail': toggleRailOrMakeRoom,
    'go-sessions': () => setPage('chat'),
    'go-tasks': () => {
      setTaskFilter(null);
      setPage('tasks');
    },
    'go-todos': () => setPage('todos'),
    'go-cabinet': () => setPage('cabinet'),
    'go-settings': () => openSettings(),
    back: goBack,
    refresh,
    'stop-run': stopRun,
    'next-session': () => stepSession(1),
    'prev-session': () => stepSession(-1),
    'zoom-in': () => setZoom(zoom + 10),
    'zoom-out': () => setZoom(zoom - 10),
    'zoom-reset': () => setZoom(100),
    'toggle-tool-groups': toggleToolGroups,
    'toggle-devtools': () => void window.paboot.toggleDevTools(),
    help: () => setHelpOpen(true),
  };

  useEffect(() => {
    const handler = (event: KeyboardEvent): void => {
      const wsDigit = matchWorkspaceDigit(event);
      if (wsDigit !== null) {
        if (overlayOpen && !workspacePickerOpen) return;
        const target = barWorkspaces[wsDigit];
        if (!target) return;
        event.preventDefault();
        setWorkspacePickerOpen(false);
        if (target.id !== workspaceId) switchWorkspace(target.id);
        return;
      }
      const shortcut = matchShortcut(event);
      if (!shortcut) return;
      if (isModifierless(shortcut.combo) && isEditableTarget(event.target)) return;
      if (
        overlayOpen &&
        shortcut.id !== 'command-palette' &&
        shortcut.id !== 'workspace-switcher'
      ) {
        return;
      }
      const action = actions[shortcut.id];
      if (!action) return;
      event.preventDefault();
      action();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  });

  function buildPaletteItems(): PaletteItem[] {
    const items: PaletteItem[] = [
      {
        id: 'go-cabinet',
        section: '导航',
        label: '内阁',
        hint: '会议 / 方案 / 阁员',
        keywords: 'cabinet',
        run: () => setPage('cabinet'),
      },
    ];
    for (const bot of workspaceBots) {
      const existing = sessions.find((session) => session.directAgentId === bot.id);
      items.push({
        id: `bot:${bot.id}`,
        section: 'Bots',
        label: bot.name,
        hint: [
          bot.kind === 'peer' ? '远端' : runtimeIdentity(bot.backend).displayName,
          existing?.running ? '运行中' : null,
          bot.summary && bot.summary !== bot.name ? bot.summary : null,
        ]
          .filter(Boolean)
          .join(' · '),
        keywords: `bot ${bot.backend} ${bot.summary ?? ''}`,
        run: () => openBot(bot),
      });
    }
    for (const session of paletteSessions ?? sessions) {
      if (session.directAgentId) continue;
      items.push({
        id: `session:${session.id}`,
        section: '会话',
        label: session.title ?? '未命名会话',
        hint: [
          workspaceLabel(scope.workspaces.find((workspace) => workspace.id === session.workspaceId)),
          runtimeIdentity(session.runtime).displayName,
          session.running ? '运行中' : null,
        ]
          .filter(Boolean)
          .join(' · '),
        keywords: session.cwd,
        run: () => openSessionIn(session.id, session.workspaceId),
      });
    }
    for (const workspace of shownWorkspaces) {
      items.push({
        id: `workspace:${workspace.id}`,
        section: '工作区',
        label: workspaceLabel(workspace) ?? '',
        hint: `${workspace.sessionCount} 个会话`,
        keywords: 'workspace',
        run: () => switchWorkspace(workspace.id),
      });
    }
    const theme = (value: ThemePreference, label: string): PaletteItem => ({
      id: `theme:${value}`,
      section: '动作',
      label,
      keywords: 'theme appearance',
      run: () => setTheme(value),
    });
    items.push(
      { id: 'action:new-session', section: '动作', label: '新建会话', keywords: 'new create', run: () => setNewSessionOpen(true) },
      { id: 'action:settings', section: '动作', label: '打开设置', keywords: 'preferences', run: () => openSettings() },
      {
        id: 'action:workspace-overview',
        section: '动作',
        label: '工作区：概览',
        keywords: 'workspace overview 工作区 目录',
        run: showOverview,
      },
      {
        id: 'action:workspaces',
        section: '动作',
        label: '管理工作区',
        keywords: 'workspace 工作区',
        run: () => openSettings('workspaces'),
      },
      {
        id: 'action:tasks',
        section: '动作',
        label: '定时任务',
        keywords: 'schedule cron 定时 任务',
        run: () => {
          setTaskFilter(null);
          setPage('tasks');
        },
      },
      {
        id: 'action:todos',
        section: '动作',
        label: '待办',
        keywords: 'todo 待办 任务清单',
        run: () => setPage('todos'),
      },
      ...spaceActivityItems.map((item) => ({
        id: `action:${item.id}`,
        section: '动作' as const,
        label: item.label,
        keywords: `space 空间 ${item.label} ${item.id}`,
        run: item.run,
      })),
      { id: 'action:refresh', section: '动作', label: '刷新会话列表', keywords: 'reload refresh', run: refresh },
      { id: 'action:stop', section: '动作', label: '停止当前运行', keywords: 'cancel abort', run: stopRun },
      theme('light', '主题：浅色'),
      theme('dark', '主题：深色'),
      theme('system', '主题：跟随系统'),
      { id: 'action:help', section: '动作', label: '快捷键帮助', keywords: 'help keys', run: () => setHelpOpen(true) },
      {
        id: 'action:disconnect',
        section: '动作',
        label: '断开全部连接',
        keywords: 'disconnect logout',
        run: () => void disconnectAll(),
      },
    );
    return items;
  }

  function startResize(event: React.MouseEvent): void {
    event.preventDefault();
    const onMove = (move: MouseEvent): void => setRailWidth(move.clientX);
    const onUp = (): void => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  function enterPersonalSpace(): void {
    writePersonalWelcomeDone(workspaceIdentity);
    setPersonalWelcomeDone(true);
  }

  function addProjectFromWelcome(): void {
    enterPersonalSpace();
    openSettings('workspaces');
  }

  function handleTopbarWorkspaceClick(): void {
    if (!selectedWorkspace) return;
    if (page !== 'chat') {
      setPage('chat');
      showOverview();
      return;
    }
    if (mainShowsOverview) {
      if (canLeaveOverview) leaveOverview();
      return;
    }
    showOverview();
  }

  const activeModule = shellModules.resolveActiveModule(page, selectedWorkspace ?? null);
  const spaceNavItems = shellModules.resolveSpaceNavItems(selectedWorkspace ?? null);

  // Keep all hooks unconditionally above any early return (`showPersonalWelcome`).
  // If the active space-scoped page is no longer available after switching
  // workspaces (e.g. leaving an enterprise space), fall back to chat cleanly.
  useEffect(() => {
    if (page !== 'chat' && page !== 'settings' && !activeModule) {
      setPage('chat');
    }
  }, [page, activeModule]);

  const startSessionFromModule = useCallback(
    async (options: ShellStartSessionOptions): Promise<string | null> => {
      if (!selectedWorkspace) return null;
      const created = await api.createSession({
        workspaceId: selectedWorkspace.id,
        ...(options.agentId ? { agentId: options.agentId, direct: false } : {}),
        ...(options.title ? { title: options.title } : {}),
        ...(options.prompt ? { prompt: options.prompt } : {}),
      });
      if (!created.ok) return null;
      const sessionId = created.data.session.id;
      if (connectionId) void loadSessions(connectionId, selectedWorkspace.id);
      openSessionIn(sessionId, selectedWorkspace.id);
      return sessionId;
    },
    [selectedWorkspace, connectionId, loadSessions, openSessionIn],
  );

  /** Knowledge doc opened from a link in a Bot reply (scoped to its host + workspace). */
  const [knowledgeTarget, setKnowledgeTarget] = useState<{
    connectionId: string;
    workspaceId: string;
    path: string;
  } | null>(null);
  /** Workspace file opened from a link in a Bot reply (scoped to its host + workspace). */
  const asideFileSeqRef = useRef(0);
  const [asideFileTarget, setAsideFileTarget] = useState<
    (AsideOpenFileRequest & { connectionId: string; workspaceId: string }) | null
  >(null);
  const knowledgeLinks = useMemo<KnowledgeLinkHandlers | null>(() => {
    if (!connectionId || !selectedWorkspace) return null;
    const target = selectedWorkspace;
    return {
      resolve: (raw) => resolveKnowledgeLink(raw, target),
      open: (path) => setKnowledgeTarget({ connectionId, workspaceId: target.id, path }),
      resolveFile: (raw) => resolveWorkspaceFileLink(raw, target),
      openFile: (file) => {
        asideFileSeqRef.current += 1;
        setAsideFileTarget({
          seq: asideFileSeqRef.current,
          connectionId,
          workspaceId: target.id,
          ...file,
        });
        setAsideVisible(true);
      },
    };
  }, [connectionId, selectedWorkspace, setAsideVisible]);
  const shownKnowledgeTarget =
    knowledgeTarget &&
    knowledgeTarget.connectionId === connectionId &&
    knowledgeTarget.workspaceId === selectedWorkspace?.id
      ? knowledgeTarget
      : null;
  const shownAsideFileTarget: AsideOpenFileRequest | null =
    asideFileTarget &&
    asideFileTarget.connectionId === connectionId &&
    asideFileTarget.workspaceId === selectedWorkspace?.id
      ? asideFileTarget
      : null;

  if (showPersonalWelcome) {
    return (
      <div className={`shell personal-welcome-shell${IS_MAC ? ' darwin' : ''}${IS_WINDOWS ? ' win32' : ''}`}>
        <PersonalWelcome onEnter={enterPersonalSpace} onAddProject={addProjectFromWelcome} />
      </div>
    );
  }

  const railShown = page === 'chat' && railVisible && !railStarved;

  const showAside = asideVisible;
  const asideFill = page === 'chat' && !chatVisible && showAside;

  const activeDirectAgentId =
    activeChat?.directAgentId ?? activeChat?.pendingNew?.agentId ?? null;
  const inOverview = page === 'chat' && mainShowsOverview;

  const moduleContext: ShellModuleContext = {
    connectionId,
    currentWorkspaceId: workspaceId || null,
    currentWorkspace: selectedWorkspace ?? null,
    workspaces: scope.workspaces,
    visibleWorkspaces: shownWorkspaces,
    taskFilter,
    clearTaskFilter: () => setTaskFilter(null),
    switchWorkspace,
    openSession: select,
    openSessionInWorkspace: openSessionIn,
    deleteSession,
    openSettings,
    startSession: startSessionFromModule,
  };

  const globalActivityItems: ActivityNavItem[] = [
    { id: 'chat', label: '会话', icon: 'message', combo: 'go-sessions', run: () => setPage('chat') },
    ...shellModules.globalModules().map((mod) => ({
      id: mod.id,
      label: mod.label,
      icon: mod.icon,
      combo: mod.shortcut,
      run: () => {
        mod.onSelect?.(moduleContext);
        setPage(mod.id);
      },
    })),
  ];

  const spaceActivityItems: ActivityNavItem[] = spaceNavItems.map((item) => ({
    id: item.pageId,
    label: item.label,
    icon: item.icon,
    run: () => {
      item.module.onSelect?.(moduleContext);
      setPage(item.pageId);
    },
  }));

  const shell = (
    <div className={`shell${IS_MAC ? ' darwin' : ''}${IS_WINDOWS ? ' win32' : ''}`}>
      <header className="shell-topbar">
        {page === 'chat' && (
          <div className="shell-topbar-left">
            <button
              className={`shell-topbar-btn${railShown ? ' is-active' : ''}`}
              title={
                railStarved
                  ? '关闭文件栏，恢复会话栏'
                  : railVisible
                    ? `收起会话栏 ${comboLabel('toggle-rail', IS_MAC)}`
                    : starveIfRailShown
                      ? '关闭文件栏并展开会话栏'
                      : `展开会话栏 ${comboLabel('toggle-rail', IS_MAC)}`
              }
              onClick={toggleRailOrMakeRoom}
            >
              <Icon name="panel-left" size={16} />
            </button>
          </div>
        )}

        <WorkspaceTabs
          workspaces={shownWorkspaces}
          barWorkspaces={barWorkspaces}
          ephemeralIds={ephemeralWorkspaceIds}
          pinnedIds={pinnedWorkspaceIds}
          activeId={workspaceId}
          fallbackWorkspace={currentIsVisible ? null : selectedWorkspace}
          runningIds={runningWorkspaces}
          needsInputIds={workspaceNeedsInput}
          pickerOpen={workspacePickerOpen}
          onPickerOpenChange={setWorkspacePickerOpen}
          onSelect={switchWorkspace}
          onReorder={handleReorderWorkspaceTab}
          onTogglePin={handleToggleWorkspacePin}
          onResetPins={handleResetWorkspacePins}
          onManageWorkspaces={() => openSettings('workspaces')}
        />

        <div className="shell-topbar-drag" aria-hidden="true" />

        <div className="shell-topbar-right">
          <ConnectionSwitcher />
          <button
            className={`shell-topbar-btn${asideVisible ? ' is-active' : ''}`}
            title={asideVisible ? '收起文件栏' : '在右侧显示文件改动 / 全部文件'}
            onClick={toggleAside}
          >
            <Icon name="panel-right" size={16} />
          </button>
        </div>
      </header>

      <div className="shell-body">
      <ActivityBar
        page={page}
        globalItems={globalActivityItems}
        spaceItems={spaceActivityItems}
        onOpenSearch={() => setPaletteOpen(true)}
        onGoSettings={() => openSettings()}
      />
      {railShown && (
        <aside className="rail" style={{ width: railWidth }}>
          <div className="rail-head">
            <div className="rail-head-actions">
              <button
                className="btn soft rail-new-btn"
                onClick={() => setNewSessionOpen(true)}
                title={`新建会话 ${comboLabel('new-session', IS_MAC)}`}
              >
                <Icon name="plus" size={15} />
                新建会话
              </button>
              {selectedWorkspace && (
                <button
                  type="button"
                  className={`rail-overview-btn${inOverview ? ' is-active' : ''}`}
                  title={inOverview ? (canLeaveOverview ? '返回当前会话' : '当前在工作区概览') : '打开工作区概览'}
                  aria-label="工作区概览"
                  onClick={handleTopbarWorkspaceClick}
                >
                  <Icon name="folder" size={15} />
                </button>
              )}
            </div>
          </div>

          <div className="rail-list">
            {scope.error ? (
              <div className="empty" style={{ color: 'var(--error)' }}>
                {scope.error}
              </div>
            ) : (
              <SessionList
                workspaceId={workspaceId}
                bots={workspaceBots}
                activeDirectAgentId={mainShowsOverview ? null : activeDirectAgentId}
                sessions={sessions}
                peerSessions={peerSessions}
                selectedId={selectedId}
                needsInput={needsInput}
                failed={failed}
                loading={scope.loading}
                onSelect={select}
                onSelectBot={(bot) => openBot(bot)}
                onClearBotHistory={(bot, sessionId) => setPendingClearBot({ bot, sessionId })}
                onOpenBotSettings={() => openSettings('agents')}
                onRename={(id, title) => void renameSession(id, title)}
                onDelete={(id) => void deleteSession(id)}
                onCopy={copyText}
                onRefresh={refresh}
                onOpenWindow={(id) => void window.paboot.openSessionWindow(id)}
              />
            )}
          </div>

          <div className="rail-resize" onMouseDown={startResize} title="拖拽调整宽度" />
        </aside>
      )}

      <main className={`main${asideFill ? ' is-collapsed' : ''}`}>
        {page === 'settings' ? (
          <SettingsPage
            section={settingsSection}
            onSectionChange={setSettingsSection}
            currentWorkspaceId={workspaceId || null}
          />
        ) : activeModule ? (
          <ModuleErrorBoundary moduleId={activeModule.module.id} onBack={() => setPage('chat')}>
            <ModuleRenderHost render={activeModule.module.render} context={moduleContext} />
          </ModuleErrorBoundary>
        ) : (
          <div className="chat-row">
            {chatVisible ? (
              mainShowsOverview ? (
                connectionId ? (
                  selectedWorkspace ? (
                    <WorkspaceOverview
                      connectionId={connectionId}
                      workspace={selectedWorkspace}
                      sessions={sessions}
                      onNewSession={() => setNewSessionOpen(true)}
                      onOpenSession={select}
                      onCopy={copyText}
                      onOpenSettings={() => openSettings('workspaces')}
                      onWorkspaceCreated={(id) => switchWorkspace(id)}
                      onBack={canLeaveOverview ? leaveOverview : undefined}
                    />
                  ) : (
                    <div className="main-body">{scope.error ?? '正在加载工作区…'}</div>
                  )
                ) : (
                  <div className="main-body">从左侧选择一个会话</div>
                )
              ) : (
                <ChatView
                  workspaceId={workspaceId || null}
                  sessions={sessions}
                  onRenameSession={renameSession}
                  onOpenTasks={(sessionId, title) => {
                    setTaskFilter({ id: sessionId, title });
                    setPage('tasks');
                  }}
                  onOpenSession={select}
                  onClearDirectHistory={async (agentId, sessionId) => {
                    const bot = workspaceBots.find((item) => item.id === agentId) ?? null;
                    await clearBotHistory(bot, sessionId);
                  }}
                  onSessionActivity={() => {
                    if (connectionId && workspaceId) {
                      void loadSessions(connectionId, workspaceId, { silent: true });
                    }
                  }}
                  onNotify={(message) => setToast(message)}
                />
              )
            ) : (
              // Same treatment as the rail: a strip, so there is always a way back.
              <div className="chat-strip">
                <button className="icon-btn" title="展开会话" onClick={toggleChat}>
                  <Icon name="chevron-right" size={16} />
                </button>
              </div>
            )}
          </div>
        )}
      </main>
      {showAside && (
        // Remount per connection: the browser's tree, root and open file
        // are all host-specific state that must not survive a host switch.
        <ChatAside
          key={connectionId ?? 'none'}
          workspaceId={workspaceId || null}
          openRequest={shownAsideFileTarget}
          fill={asideFill}
          onToggleFill={page === 'chat' ? toggleChat : undefined}
          onCollapse={toggleAside}
          maxWidth={maxAsideWidth}
        />
      )}
      </div>

      {newSessionOpen && (
        <NewSessionDialog
          workspaceName={selectedWorkspaceLabel}
          workspacePath={selectedWorkspace?.path ?? null}
          defaultRuntime={selectedWorkspace?.defaultRuntime ?? null}
          defaultPermissionMode={selectedWorkspace?.defaultPermissionMode ?? null}
          onCancel={() => setNewSessionOpen(false)}
          onCreate={createSession}
        />
      )}

      {pendingClearBot && (
        <div
          className="modal-scrim"
          onClick={() => !clearingBotHistory && setPendingClearBot(null)}
        >
          <div
            className="modal reset-context-modal"
            role="dialog"
            aria-modal="true"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-head">
              <span>清空与「{pendingClearBot.bot.name}」的聊天记录？</span>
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
                disabled={clearingBotHistory}
                onClick={() => setPendingClearBot(null)}
              >
                取消
              </button>
              <button
                className="btn danger"
                disabled={clearingBotHistory}
                onClick={() => {
                  const target = pendingClearBot;
                  setClearingBotHistory(true);
                  void clearBotHistory(target.bot, target.sessionId).finally(() => {
                    setClearingBotHistory(false);
                    setPendingClearBot(null);
                  });
                }}
              >
                {clearingBotHistory ? '清空中…' : '清空聊天记录'}
              </button>
            </div>
          </div>
        </div>
      )}

      {paletteOpen && <CommandPalette items={buildPaletteItems()} onClose={() => setPaletteOpen(false)} />}
      {helpOpen && <ShortcutHelp onClose={() => setHelpOpen(false)} />}
      {toast && <div className="toast">{toast}</div>}
      {shownKnowledgeTarget && selectedWorkspace && (
        <KnowledgePanel
          key={`${shownKnowledgeTarget.connectionId}::${selectedWorkspace.id}`}
          workspaceId={selectedWorkspace.id}
          workspaceName={selectedWorkspaceLabel ?? selectedWorkspace.name}
          initialPath={shownKnowledgeTarget.path}
          onClose={() => setKnowledgeTarget(null)}
        />
      )}
    </div>
  );
  return <KnowledgeLinkContext.Provider value={knowledgeLinks}>{shell}</KnowledgeLinkContext.Provider>;
}
