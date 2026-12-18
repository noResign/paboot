import { useMemo, useState, type ReactNode } from 'react';
import { DEFAULT_SESSION_SECTIONS, useAppearance } from '../../store/appearance';
import { bucketSessions, BUCKET_LABELS, type BucketId } from '../../store/sessionBuckets';
import { ContextMenu, useContextMenu, type MenuItem } from '../../ui/ContextMenu';
import { RuntimeIcon } from '../../ui/RuntimeIcon';
import { Icon } from '../../ui/Icon';
import { IS_MAC } from '../../ui/platform';
import { comboLabel } from '../../shortcuts/shortcuts';
import { runtimeIdentity } from '../../../../shared/runtime-identity';
import { SessionListSkeleton } from '../../ui/Skeleton';
import type { PeerSessionDto, SessionDto } from '../../../../shared/contract';

interface Props {
  /** Group choices are per workspace; '' is the no-workspace fallback. */
  workspaceId: string;
  sessions: SessionDto[];
  /** Hidden sessions a remote peer is driving with our exposed agents. */
  peerSessions: PeerSessionDto[];
  selectedId: string | null;
  /** sessionId → number of approvals waiting in it. */
  needsInput: ReadonlyMap<string, number>;
  failed: ReadonlySet<string>;
  loading: boolean;
  onSelect(id: string): void;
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
  sessions,
  peerSessions,
  selectedId,
  needsInput,
  failed,
  loading,
  onSelect,
  onRename,
  onDelete,
  onCopy,
  onRefresh,
  onOpenWindow,
}: Props) {
  // 「更早」(>3 days) starts collapsed, like the mobile clients; every other
  // bucket follows the "first two non-empty open" rule below.
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({ older: true });
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [taskCollapsed, setTaskCollapsed] = useState(false);
  const [peerCollapsed, setPeerCollapsed] = useState(false);
  const [cabinetCollapsed, setCabinetCollapsed] = useState(false);
  const [sectionsOpen, setSectionsOpen] = useState(false);
  const { menu, open, close } = useContextMenu();
  const sections = useAppearance(
    (state) => state.sessionSectionsByWorkspace[workspaceId] ?? DEFAULT_SESSION_SECTIONS,
  );
  const setSessionSection = useAppearance((state) => state.setSessionSection);

  const isTaskRelated = (session: SessionDto): boolean =>
    (session.scheduledTaskCount ?? 0) > 0 || session.purpose === 'task_config';
  const taskSessions = useMemo(() => sessions.filter(isTaskRelated), [sessions]);
  const cabinetSessions = useMemo(
    () => sessions.filter((session) => !isTaskRelated(session) && session.purpose === 'cabinet'),
    [sessions],
  );
  // 会话 holds everything unless 内阁会议 is pulled out; checking 更早/远端 only
  // moves those rows, it never removes them from the list.
  const normalSessions = useMemo(
    () =>
      sessions.filter(
        (session) =>
          !isTaskRelated(session) && !(sections.cabinet && session.purpose === 'cabinet'),
      ),
    [sessions, sections.cabinet],
  );
  const baseBuckets = useMemo(
    () => bucketSessions({ sessions: normalSessions, needsInput: new Set(needsInput.keys()), failed }),
    [normalSessions, needsInput, failed],
  );
  // 更早 off → those rows stay inside 会话 instead of getting their own bucket.
  const buckets = useMemo(() => {
    if (sections.older) return baseBuckets;
    const older = baseBuckets.find((bucket) => bucket.id === 'older')?.sessions ?? [];
    return baseBuckets
      .filter((bucket) => bucket.id !== 'older')
      .map((bucket) =>
        bucket.id === 'rest' && older.length > 0
          ? {
              ...bucket,
              sessions: [...bucket.sessions, ...older].sort(
                (a, b) => b.lastActiveAt - a.lastActiveAt,
              ),
            }
          : bucket,
      );
  }, [baseBuckets, sections.older]);
  const nonEmpty = buckets.filter((bucket) => bucket.sessions.length > 0);
  const restBucket = buckets.find((bucket) => bucket.id === 'rest')!;
  const olderBucket = buckets.find((bucket) => bucket.id === 'older');
  const defaultOpen = useMemo(() => {
    const open = new Set(nonEmpty.filter((bucket) => bucket.id !== 'older').map((bucket) => bucket.id as string));
    // 会话 stays open even when it is only carrying merged peer rows.
    open.add('rest');
    return open;
  }, [nonEmpty]);
  const isOpen = (id: BucketId): boolean => collapsed[id] !== undefined ? !collapsed[id] : defaultOpen.has(id);

  if (loading && sessions.length === 0 && peerSessions.length === 0) return <SessionListSkeleton />;
  if (sessions.length === 0 && peerSessions.length === 0) {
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
            <span className="agent" style={{ color: identity.color }} title={identity.displayName}>
              <RuntimeIcon id={session.runtime} size={11} />
              {identity.displayName}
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

  return (
    <>
      {buckets
        .filter(
          (bucket) =>
            bucket.id !== 'rest' && bucket.id !== 'older' && bucket.sessions.length > 0,
        )
        .map((bucket) => {
          const open_ = isOpen(bucket.id);
          return (
            <section key={bucket.id} className="bucket">
              <button
                className={`bucket-head${open_ ? '' : ' collapsed'}`}
                onClick={() => setCollapsed((state) => ({ ...state, [bucket.id]: open_ }))}
                title={open_ ? '折叠' : '展开'}
              >
                <span className="chevron">
                  <Icon name={open_ ? 'chevron-down' : 'chevron-right'} size={12} />
                </span>
                <span className={`bucket-label ${bucket.id}`}>{BUCKET_LABELS[bucket.id]}</span>
                <span className="bucket-count">{bucket.sessions.length}</span>
              </button>

              {open_ && bucket.sessions.map(renderRow)}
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
            <span className="chevron">
              <Icon name={isOpen('rest') ? 'chevron-down' : 'chevron-right'} size={12} />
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
                    { id: 'older', label: '更早' },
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
            {restBucket.sessions.map(renderRow)}
            {!sections.peer && peerSessions.map(renderPeerRow)}
          </>
        )}
      </section>

      {sections.older && olderBucket !== undefined && olderBucket.sessions.length > 0 && (
        <section className="bucket">
          <button
            className={`bucket-head${isOpen('older') ? '' : ' collapsed'}`}
            onClick={() => setCollapsed((state) => ({ ...state, older: isOpen('older') }))}
            title={isOpen('older') ? '折叠' : '展开'}
          >
            <span className="chevron">
              <Icon name={isOpen('older') ? 'chevron-down' : 'chevron-right'} size={12} />
            </span>
            <span className="bucket-label older">更早</span>
            <span className="bucket-count">{olderBucket.sessions.length}</span>
          </button>
          {isOpen('older') && olderBucket.sessions.map(renderRow)}
        </section>
      )}

      {sections.cabinet && cabinetSessions.length > 0 && (
        <section className="bucket">
          <button
            className={`bucket-head${cabinetCollapsed ? ' collapsed' : ''}`}
            onClick={() => setCabinetCollapsed((value) => !value)}
            title={cabinetCollapsed ? '展开' : '折叠'}
          >
            <span className="chevron">
              <Icon name={cabinetCollapsed ? 'chevron-right' : 'chevron-down'} size={12} />
            </span>
            <span className="bucket-label">内阁会议</span>
            <span className="bucket-count">{cabinetSessions.length}</span>
          </button>
          {!cabinetCollapsed && cabinetSessions.map(renderRow)}
        </section>
      )}

      {sections.peer && peerSessions.length > 0 && (
        <section className="bucket">
          <button
            className={`bucket-head${peerCollapsed ? ' collapsed' : ''}`}
            onClick={() => setPeerCollapsed((value) => !value)}
            title={peerCollapsed ? '展开' : '折叠'}
          >
            <span className="chevron">
              <Icon name={peerCollapsed ? 'chevron-right' : 'chevron-down'} size={12} />
            </span>
            <span className="bucket-label">远端会话</span>
            <span className="bucket-count">{peerSessions.length}</span>
          </button>
          {!peerCollapsed && peerSessions.map(renderPeerRow)}
        </section>
      )}

      {taskSessions.length > 0 && (
        <section className="bucket">
          <button
            className={`bucket-head${taskCollapsed ? ' collapsed' : ''}`}
            onClick={() => setTaskCollapsed((value) => !value)}
            title={taskCollapsed ? '展开' : '折叠'}
          >
            <span className="chevron">
              <Icon name={taskCollapsed ? 'chevron-right' : 'chevron-down'} size={12} />
            </span>
            <span className="bucket-label">定时任务</span>
            <span className="bucket-count">{taskSessions.length}</span>
          </button>
          {!taskCollapsed && taskSessions.map(renderRow)}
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
