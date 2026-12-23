import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { DEFAULT_SESSION_SECTIONS, useAppearance } from '../../store/appearance';
import {
  bucketSessions,
  BUCKET_LABELS,
  filterVisibleGroupItems,
  SESSION_LOAD_MORE_STEP,
  SESSION_PAGE_SIZE,
  type BucketId,
} from '../../store/sessionBuckets';
import { ContextMenu, useContextMenu, type MenuItem } from '../../ui/ContextMenu';
import { RuntimeIcon } from '../../ui/RuntimeIcon';
import { Icon } from '../../ui/Icon';
import { IS_MAC } from '../../ui/platform';
import { comboLabel } from '../../shortcuts/shortcuts';
import { runtimeIdentity } from '../../../../shared/runtime-identity';
import { SessionListSkeleton } from '../../ui/Skeleton';
import type { AgentProfileDto, PeerSessionDto, SessionDto } from '../../../../shared/contract';

interface Props {
  /** Group choices are per workspace; '' is the no-workspace fallback. */
  workspaceId: string;
  /** Enabled workspace Bots shown in the permanent `Bots` section. */
  bots: AgentProfileDto[];
  /** Currently open direct-bot id (covers both created and blank pending chats). */
  activeDirectAgentId: string | null;
  sessions: SessionDto[];
  /** Hidden sessions a remote peer is driving with our exposed agents. */
  peerSessions: PeerSessionDto[];
  selectedId: string | null;
  /** sessionId → number of approvals waiting in it. */
  needsInput: ReadonlyMap<string, number>;
  failed: ReadonlySet<string>;
  loading: boolean;
  onSelect(id: string): void;
  onSelectBot(bot: AgentProfileDto): void;
  onClearBotHistory(bot: AgentProfileDto, sessionId: string): void;
  onOpenBotSettings(): void;
  onRename(id: string, title: string): void;
  onDelete(id: string): void;
  onCopy(text: string): void;
  onRefresh(): void;
  /** Open this session in a second window (§7.3). */
  onOpenWindow(id: string): void;
}

/**
 * The rail's reason for existing: see which session is running or waiting on
 * you *without* switching sessions. Hence status buckets rather than a plain
 * recency sort (docs/local/pages/sessions.md §6.2).
 */
export function SessionList({
  workspaceId,
  bots,
  activeDirectAgentId,
  sessions,
  peerSessions,
  selectedId,
  needsInput,
  failed,
  loading,
  onSelect,
  onSelectBot,
  onClearBotHistory,
  onOpenBotSettings,
  onRename,
  onDelete,
  onCopy,
  onRefresh,
  onOpenWindow,
}: Props) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [visibleCounts, setVisibleCounts] = useState<Record<string, number>>({});
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [botsCollapsed, setBotsCollapsed] = useState(false);
  const [delegatedCollapsed, setDelegatedCollapsed] = useState(false);
  const [taskCollapsed, setTaskCollapsed] = useState(false);
  const [peerCollapsed, setPeerCollapsed] = useState(false);
  const [cabinetCollapsed, setCabinetCollapsed] = useState(false);
  const [sectionsOpen, setSectionsOpen] = useState(false);
  const { menu, open, close } = useContextMenu();
  const sections = useAppearance(
    (state) => state.sessionSectionsByWorkspace[workspaceId] ?? DEFAULT_SESSION_SECTIONS,
  );
  const setSessionSection = useAppearance((state) => state.setSessionSection);

  useEffect(() => {
    setVisibleCounts({});
  }, [workspaceId]);

  const visibleLimit = (groupKey: string): number => visibleCounts[groupKey] ?? SESSION_PAGE_SIZE;
  const expandMore = (groupKey: string): void => {
    setVisibleCounts((state) => ({
      ...state,
      [groupKey]: (state[groupKey] ?? SESSION_PAGE_SIZE) + SESSION_LOAD_MORE_STEP,
    }));
  };

  const visibleBotIds = useMemo(() => new Set(bots.map((bot) => bot.id)), [bots]);
  const directSessionByBot = useMemo(() => {
    const map = new Map<string, SessionDto>();
    for (const session of sessions) {
      if (!session.directAgentId) continue;
      const existing = map.get(session.directAgentId);
      if (!existing || session.lastActiveAt > existing.lastActiveAt) {
        map.set(session.directAgentId, session);
      }
    }
    return map;
  }, [sessions]);
  // Only hide the single primary 1:1 session bound to an enabled Bot in the top
  // `Bots` strip; disabled Bots or historical duplicate 1:1 sessions stay
  // visible in 会话 so nothing becomes unreachable.
  const isDirectBotSession = (session: SessionDto): boolean =>
    Boolean(
      session.directAgentId &&
        visibleBotIds.has(session.directAgentId) &&
        directSessionByBot.get(session.directAgentId)?.id === session.id,
    );

  const sortedBots = useMemo(() => {
    return [...bots].sort((a, b) => {
      const aManager = a.systemRole === 'space_manager';
      const bManager = b.systemRole === 'space_manager';
      if (aManager !== bManager) return aManager ? -1 : 1;
      const sa = directSessionByBot.get(a.id);
      const sb = directSessionByBot.get(b.id);
      if (sa && sb) return sb.lastActiveAt - sa.lastActiveAt;
      if (sa) return -1;
      if (sb) return 1;
      return 0;
    });
  }, [bots, directSessionByBot]);

  const isTaskRelated = (session: SessionDto): boolean =>
    (session.scheduledTaskCount ?? 0) > 0 || session.purpose === 'task_config';
  const taskSessions = useMemo(
    () => sessions.filter((session) => !isDirectBotSession(session) && isTaskRelated(session)),
    [sessions, visibleBotIds],
  );
  const cabinetSessions = useMemo(
    () =>
      sessions.filter(
        (session) =>
          !isDirectBotSession(session) && !isTaskRelated(session) && session.purpose === 'cabinet',
      ),
    [sessions, visibleBotIds],
  );
  const isDelegated = (session: SessionDto): boolean => Boolean(session.parentSessionId);
  // Delegated child sessions live in a collapsible 「子会话」 bucket unless they
  // need user approval or failed, in which case bucketSessions surfaces them up top.
  const delegatedSessions = useMemo(
    () =>
      sessions.filter(
        (session) =>
          !isDirectBotSession(session) &&
          !isTaskRelated(session) &&
          !(sections.cabinet && session.purpose === 'cabinet') &&
          isDelegated(session) &&
          (needsInput.get(session.id) ?? 0) === 0 &&
          !failed.has(session.id),
      ),
    [sessions, sections.cabinet, visibleBotIds, needsInput, failed],
  );
  // 会话 holds ordinary task sessions (active 1:1 direct-bot chats live in the
  // `Bots` strip above so they never drift into chronological history).
  const normalSessions = useMemo(
    () =>
      sessions.filter(
        (session) =>
          !isDirectBotSession(session) &&
          !isTaskRelated(session) &&
          !(sections.cabinet && session.purpose === 'cabinet') &&
          (!isDelegated(session) || (needsInput.get(session.id) ?? 0) > 0 || failed.has(session.id)),
      ),
    [sessions, sections.cabinet, visibleBotIds, needsInput, failed],
  );
  const visibleDelegatedSessions = useMemo(
    () => filterVisibleGroupItems(delegatedSessions, { selectedId }),
    [delegatedSessions, selectedId],
  );
  const visibleCabinetSessions = useMemo(
    () => filterVisibleGroupItems(cabinetSessions, { selectedId }),
    [cabinetSessions, selectedId],
  );
  const visiblePeerSessions = useMemo(
    () => filterVisibleGroupItems(peerSessions, { selectedId }),
    [peerSessions, selectedId],
  );
  const buckets = useMemo(
    () => bucketSessions({ sessions: normalSessions, needsInput: new Set(needsInput.keys()), failed }),
    [normalSessions, needsInput, failed],
  );
  const nonEmpty = buckets.filter((bucket) => bucket.sessions.length > 0);
  const restBucket = buckets.find((bucket) => bucket.id === 'rest')!;
  const restFeed = useMemo(() => {
    const items: Array<
      | { kind: 'session'; id: string; lastActiveAt: number; running: boolean; session: SessionDto }
      | { kind: 'peer'; id: string; lastActiveAt: number; running: boolean; peer: PeerSessionDto }
    > = restBucket.sessions.map((session) => ({
      kind: 'session',
      id: session.id,
      lastActiveAt: session.lastActiveAt,
      running: session.running,
      session,
    }));
    if (!sections.peer) {
      for (const peer of peerSessions) {
        items.push({
          kind: 'peer',
          id: peer.id,
          lastActiveAt: peer.lastActiveAt,
          running: peer.running,
          peer,
        });
      }
      items.sort((a, b) => b.lastActiveAt - a.lastActiveAt);
    }
    return filterVisibleGroupItems(items, { selectedId });
  }, [restBucket.sessions, sections.peer, peerSessions, selectedId]);
  const defaultOpen = useMemo(() => {
    const open = new Set(nonEmpty.map((bucket) => bucket.id as string));
    // 会话 stays open even when it is only carrying merged peer rows.
    open.add('rest');
    return open;
  }, [nonEmpty]);
  const isOpen = (id: BucketId): boolean => collapsed[id] !== undefined ? !collapsed[id] : defaultOpen.has(id);

  if (loading && sessions.length === 0 && peerSessions.length === 0 && bots.length === 0) {
    return <SessionListSkeleton />;
  }
  if (sessions.length === 0 && peerSessions.length === 0 && bots.length === 0) {
    return (
      <div className="empty">
        还没有会话
        <br />
        点上方「新建会话」，在个人空间开始
      </div>
    );
  }

  function menuFor(session: SessionDto): MenuItem[] {
    return [
      { id: 'new-window', label: '在新窗口打开', run: () => onOpenWindow(session.id) },
      { id: 'rename', label: '重命名', run: () => setRenamingId(session.id) },
      { id: 'copy-cwd', label: '复制工作目录', run: () => onCopy(session.cwd) },
      { id: 'refresh', label: '刷新列表', run: onRefresh },
      { id: 'delete', label: '删除会话', danger: true, run: () => setConfirmingId(session.id) },
    ];
  }

  function renderRow(session: SessionDto): ReactNode {
    const waiting = needsInput.get(session.id) ?? 0;
    const identity = runtimeIdentity(session.runtime);
    const isRenaming = renamingId === session.id;
    const isConfirming = confirmingId === session.id;
    const taskCount = session.scheduledTaskCount ?? 0;

    return (
      <div
        key={session.id}
        className={[
          'session-row',
          session.id === selectedId ? 'selected' : '',
          session.running ? 'running' : '',
          waiting > 0 ? 'waiting' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        onClick={() => onSelect(session.id)}
        onContextMenu={(event) => open(event, menuFor(session))}
      >
        <span className="row-marker" />

        <div className="session-info">
          {isRenaming ? (
            <input
              className="session-rename"
              autoFocus
              defaultValue={session.title ?? ''}
              onClick={(event) => event.stopPropagation()}
              onBlur={(event) => {
                setRenamingId(null);
                const next = event.target.value.trim();
                if (next && next !== session.title) onRename(session.id, next);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
                if (event.key === 'Escape') setRenamingId(null);
              }}
            />
          ) : (
            <div className="session-title">{session.title ?? '未命名会话'}</div>
          )}
          <div className="session-meta">
            <span
              className="agent"
              style={{ color: identity.color }}
              title={
                session.directAgentName
                  ? `${session.directAgentName} · ${identity.displayName}`
                  : identity.displayName
              }
            >
              <RuntimeIcon id={session.runtime} size={11} />
              {session.directAgentName ?? identity.displayName}
            </span>
            {(taskCount > 0 || session.purpose === 'task_config') && (
              <>
                <span className="sep">·</span>
                <span>{taskCount > 0 ? `${taskCount} 个定时任务` : '定时任务配置'}</span>
              </>
            )}
            {session.purpose === 'cabinet' && (
              <>
                <span className="sep">·</span>
                <span className="cabinet-badge">内阁</span>
              </>
            )}
            {session.parentSessionId && (
              <>
                <span className="sep">·</span>
                <span className="cabinet-badge">子会话</span>
              </>
            )}
            <span className="session-time">{relativeTime(session.lastActiveAt)}</span>
          </div>
        </div>

        {waiting > 0 && (
          <span className="wait-badge" title={`${waiting} 个待审批请求`}>
            {waiting}
          </span>
        )}
        {waiting === 0 && session.running && <span className="pulse" />}

        <div className="row-actions">
          <button
            className="icon-btn"
            title="更多操作"
            onClick={(event) => {
              event.stopPropagation();
              open(event, menuFor(session));
            }}
          >
            <Icon name="more" size={15} />
          </button>
        </div>

        {isConfirming && (
          <div className="row-confirm" onClick={(event) => event.stopPropagation()}>
            <span>删除该会话？</span>
            <button
              className="btn tiny danger"
              onClick={() => {
                setConfirmingId(null);
                onDelete(session.id);
              }}
            >
              删除
            </button>
            <button className="btn tiny ghost" onClick={() => setConfirmingId(null)}>
              取消
            </button>
          </div>
        )}
      </div>
    );
  }

  /** A remote peer's hidden session: watch-only; only the record can be removed. */
  function renderPeerRow(session: PeerSessionDto): ReactNode {
    const isConfirming = confirmingId === session.id;
    return (
      <div
        key={session.id}
        className={[
          'session-row',
          session.id === selectedId ? 'selected' : '',
          session.running ? 'running' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        onClick={() => onSelect(session.id)}
        onContextMenu={(event) =>
          open(event, [
            { id: 'delete', label: '删除记录', danger: true, run: () => setConfirmingId(session.id) },
          ])
        }
        title="远端访客发起 · 只读监控"
      >
        <span className="row-marker" />
        <div className="session-info">
          <div className="session-title">{session.title ?? '共享运行'}</div>
          <div className="session-meta">
            <span className="agent">
              <RuntimeIcon id="peer" size={11} />
              {session.agentName}
            </span>
            <span className="sep">·</span>
            <span className="peer-origin" title={`来自 ${session.peerLabel}`}>
              来自 {session.peerLabel}
            </span>
            <span className="session-time">{relativeTime(session.lastActiveAt)}</span>
          </div>
        </div>
        {session.running && <span className="pulse" />}
        {isConfirming && (
          <div className="row-confirm" onClick={(event) => event.stopPropagation()}>
            <span>删除这条远端记录？</span>
            <button
              className="btn tiny danger"
              onClick={() => {
                setConfirmingId(null);
                onDelete(session.id);
              }}
            >
              删除
            </button>
            <button className="btn tiny ghost" onClick={() => setConfirmingId(null)}>
              取消
            </button>
          </div>
        )}
      </div>
    );
  }

  function botMenuFor(bot: AgentProfileDto, directSession: SessionDto | undefined): MenuItem[] {
    const items: MenuItem[] = [];
    if (directSession) {
      items.push({
        id: 'new-window',
        label: '在新窗口打开',
        run: () => onOpenWindow(directSession.id),
      });
      items.push({
        id: 'clear-history',
        label: '清空聊天记录',
        danger: true,
        run: () => onClearBotHistory(bot, directSession.id),
      });
    }
    items.push({
      id: 'manage-bots',
      label: '管理 Bots…',
      run: onOpenBotSettings,
    });
    return items;
  }

  function renderBotAvatar(bot: AgentProfileDto): ReactNode {
    const directSession = directSessionByBot.get(bot.id);
    const waiting = directSession ? (needsInput.get(directSession.id) ?? 0) : 0;
    const running = directSession?.running ?? false;
    const identity = runtimeIdentity(bot.backend);
    const selected =
      (directSession !== undefined && directSession.id === selectedId) ||
      activeDirectAgentId === bot.id;
    const isManager = bot.systemRole === 'space_manager';
    const offline = !bot.available && bot.kind !== 'peer';
    const tooltip = [
      bot.name,
      isManager ? '内置空间管家' : bot.kind === 'peer' ? '远端' : identity.displayName,
      offline
        ? isManager
          ? '未配置 Builtin 模型 Provider，请先在设置中配置'
          : '当前离线'
        : null,
      directSession ? `最近 ${relativeTime(directSession.lastActiveAt)}` : '点击开始 1:1 对话',
      bot.summary && bot.summary !== bot.name ? bot.summary : null,
    ]
      .filter(Boolean)
      .join(' · ');

    return (
      <button
        key={bot.id}
        type="button"
        className={[
          'bot-avatar-item',
          selected ? 'is-selected' : '',
          offline ? 'is-offline' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        onClick={() => onSelectBot(bot)}
        onContextMenu={(event) => open(event, botMenuFor(bot, directSession))}
        title={tooltip}
      >
        <span
          className="bot-avatar-circle"
          style={{ '--bot-accent': identity.color } as CSSProperties}
        >
          {bot.avatar?.trim() ? (
            <span className="bot-avatar-glyph">{bot.avatar.trim()}</span>
          ) : (
            <RuntimeIcon id={bot.backend} size={18} />
          )}
          {waiting > 0 && (
            <span className="bot-avatar-wait" aria-label={`${waiting} 个待审批`}>
              {waiting}
            </span>
          )}
          {waiting === 0 && running && <span className="bot-avatar-pulse" aria-label="运行中" />}
          {waiting === 0 && !running && bot.kind === 'peer' && (
            <span className="bot-avatar-peer" title="远端 Bot">
              远
            </span>
          )}
          {waiting === 0 && !running && isManager && (
            <span className="bot-avatar-peer" title="内置空间管家">
              管
            </span>
          )}
        </span>
        <span className="bot-avatar-name">{bot.name}</span>
      </button>
    );
  }

  function renderMoreButton(groupKey: string, totalCount: number): ReactNode {
    if (totalCount <= visibleLimit(groupKey)) return null;
    return (
      <button
        type="button"
        className="bucket-more-btn"
        onClick={() => expandMore(groupKey)}
      >
        <Icon name="more" size={11} />
        <span>更多</span>
      </button>
    );
  }

  return (
    <>
      {sortedBots.length > 0 && (
        <section className="bucket bot-strip-bucket">
          <div className="bucket-head-wrap">
            <button
              className={`bucket-head${botsCollapsed ? ' collapsed' : ''}`}
              onClick={() => setBotsCollapsed((value) => !value)}
              title={botsCollapsed ? '展开' : '折叠'}
            >
              <span className="chevron" aria-hidden="true">
                <Icon name="caret-right" size={10} />
              </span>
              <span className="bucket-label">Bots</span>
            </button>
            <button
              className="icon-btn bucket-settings"
              title="管理 Bots"
              aria-label="管理 Bots"
              onClick={onOpenBotSettings}
            >
              <Icon name="settings" size={13} />
            </button>
          </div>
          {!botsCollapsed && (
            <div
              className="bot-strip"
              role="list"
              aria-label="工作区 Bots"
              onWheel={(event) => {
                const el = event.currentTarget;
                if (el.scrollWidth <= el.clientWidth) return;
                if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
                  el.scrollLeft += event.deltaY;
                }
              }}
            >
              {sortedBots.map(renderBotAvatar)}
            </div>
          )}
        </section>
      )}

      {buckets
        .filter((bucket) => bucket.id !== 'rest' && bucket.sessions.length > 0)
        .map((bucket) => {
          const open_ = isOpen(bucket.id);
          const shown = bucket.sessions.slice(0, visibleLimit(bucket.id));
          return (
            <section key={bucket.id} className="bucket">
              <button
                className={`bucket-head${open_ ? '' : ' collapsed'}`}
                onClick={() => setCollapsed((state) => ({ ...state, [bucket.id]: open_ }))}
                title={open_ ? '折叠' : '展开'}
              >
                <span className="chevron" aria-hidden="true">
                  <Icon name="caret-right" size={10} />
                </span>
                <span className={`bucket-label ${bucket.id}`}>{BUCKET_LABELS[bucket.id]}</span>
              </button>

              {open_ && (
                <>
                  {shown.map(renderRow)}
                  {renderMoreButton(bucket.id, bucket.sessions.length)}
                </>
              )}
            </section>
          );
        })}

      <section className="bucket">
        <div className="bucket-head-wrap">
          <button
            className={`bucket-head${isOpen('rest') ? '' : ' collapsed'}`}
            onClick={() => setCollapsed((state) => ({ ...state, rest: isOpen('rest') }))}
            title={isOpen('rest') ? '折叠' : '展开'}
          >
            <span className="chevron" aria-hidden="true">
              <Icon name="caret-right" size={10} />
            </span>
            <span className="bucket-label rest">会话</span>
          </button>
          <button
            className="icon-btn bucket-settings"
            title={`刷新列表 ${comboLabel('refresh', IS_MAC)}`}
            aria-label="刷新列表"
            onClick={onRefresh}
          >
            <Icon name="refresh" size={13} />
          </button>
          <button
            className="icon-btn bucket-settings"
            title="选择哪些分组"
            aria-label="选择哪些分组"
            aria-expanded={sectionsOpen}
            onClick={() => setSectionsOpen((value) => !value)}
          >
            <Icon name="sliders" size={14} />
          </button>
          {sectionsOpen && (
            <>
              <div className="session-sections-scrim" onClick={() => setSectionsOpen(false)} />
              <div className="session-sections-menu" role="menu">
                <div className="session-section-item is-static">
                  <span>会话</span>
                  <span className="session-section-check" aria-hidden="true">
                    <Icon name="check" size={12} />
                  </span>
                </div>
                {(
                  [
                    { id: 'cabinet', label: '内阁会议' },
                    { id: 'peer', label: '远端会话' },
                  ] as const
                ).map((row) => (
                  <button
                    key={row.id}
                    type="button"
                    className="session-section-item"
                    onClick={() => setSessionSection(workspaceId, row.id, !sections[row.id])}
                  >
                    <span>{row.label}</span>
                    {sections[row.id] && (
                      <span className="session-section-check" aria-hidden="true">
                        <Icon name="check" size={12} />
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
        {isOpen('rest') && (
          <>
            {restFeed.slice(0, visibleLimit('rest')).map((entry) =>
              entry.kind === 'session' ? renderRow(entry.session) : renderPeerRow(entry.peer),
            )}
            {renderMoreButton('rest', restFeed.length)}
          </>
        )}
      </section>

      {visibleDelegatedSessions.length > 0 && (
        <section className="bucket">
          <button
            className={`bucket-head${delegatedCollapsed ? ' collapsed' : ''}`}
            onClick={() => setDelegatedCollapsed((value) => !value)}
            title={delegatedCollapsed ? '展开' : '折叠'}
          >
            <span className="chevron" aria-hidden="true">
              <Icon name="caret-right" size={10} />
            </span>
            <span className="bucket-label">子会话</span>
          </button>
          {!delegatedCollapsed && (
            <>
              {visibleDelegatedSessions.slice(0, visibleLimit('delegated')).map(renderRow)}
              {renderMoreButton('delegated', visibleDelegatedSessions.length)}
            </>
          )}
        </section>
      )}

      {sections.cabinet && visibleCabinetSessions.length > 0 && (
        <section className="bucket">
          <button
            className={`bucket-head${cabinetCollapsed ? ' collapsed' : ''}`}
            onClick={() => setCabinetCollapsed((value) => !value)}
            title={cabinetCollapsed ? '展开' : '折叠'}
          >
            <span className="chevron" aria-hidden="true">
              <Icon name="caret-right" size={10} />
            </span>
            <span className="bucket-label">内阁会议</span>
          </button>
          {!cabinetCollapsed && (
            <>
              {visibleCabinetSessions.slice(0, visibleLimit('cabinet')).map(renderRow)}
              {renderMoreButton('cabinet', visibleCabinetSessions.length)}
            </>
          )}
        </section>
      )}

      {sections.peer && visiblePeerSessions.length > 0 && (
        <section className="bucket">
          <button
            className={`bucket-head${peerCollapsed ? ' collapsed' : ''}`}
            onClick={() => setPeerCollapsed((value) => !value)}
            title={peerCollapsed ? '展开' : '折叠'}
          >
            <span className="chevron" aria-hidden="true">
              <Icon name="caret-right" size={10} />
            </span>
            <span className="bucket-label">远端会话</span>
          </button>
          {!peerCollapsed && (
            <>
              {visiblePeerSessions.slice(0, visibleLimit('peer')).map(renderPeerRow)}
              {renderMoreButton('peer', visiblePeerSessions.length)}
            </>
          )}
        </section>
      )}

      {taskSessions.length > 0 && (
        <section className="bucket">
          <button
            className={`bucket-head${taskCollapsed ? ' collapsed' : ''}`}
            onClick={() => setTaskCollapsed((value) => !value)}
            title={taskCollapsed ? '展开' : '折叠'}
          >
            <span className="chevron" aria-hidden="true">
              <Icon name="caret-right" size={10} />
            </span>
            <span className="bucket-label">定时任务</span>
          </button>
          {!taskCollapsed && (
            <>
              {taskSessions.slice(0, visibleLimit('tasks')).map(renderRow)}
              {renderMoreButton('tasks', taskSessions.length)}
            </>
          )}
        </section>
      )}

      <ContextMenu menu={menu} onClose={close} />
    </>
  );
}

function relativeTime(ts: number): string {
  if (!ts) return '';
  const diff = Date.now() - ts;
  const minute = 60_000;
  if (diff < minute) return '刚刚';
  if (diff < 60 * minute) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < 24 * 60 * minute) return `${Math.floor(diff / (60 * minute))} 小时前`;
  if (diff < 30 * 24 * 60 * minute) return `${Math.floor(diff / (24 * 60 * minute))} 天前`;
  return new Date(ts).toLocaleDateString();
}
