import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../../ipc/client';
import { Icon } from '../../ui/Icon';
import { formatMessageTime } from '../../../../shared/format';
import type {
  PanelPhase,
  PanelSummaryDto,
  PlanSummaryDto,
  WorkspaceDto,
} from '../../../../shared/contract';
import { AdvisorBench } from './AdvisorBench';
import { CreatePanelDialog } from './CreatePanelDialog';
import { PlanPane } from './PlanPane';

interface Props {
  connectionId: string | null;
  currentWorkspaceId: string | null;
  workspaces: readonly WorkspaceDto[];
  onSwitchWorkspace(id: string): void;
  onOpenSession(sessionId: string): void;
  onDeleteSession(sessionId: string): Promise<void>;
}

type Tab = 'meetings' | 'plans' | 'advisors';

const RUNNING: ReadonlySet<PanelSummaryDto['status']> = new Set([
  'scouting',
  'debating',
  'synthesizing',
]);

const PANEL_STATUS: Record<PanelSummaryDto['status'], string> = {
  pending: '待开始',
  scouting: '勘察中',
  debating: '商讨中',
  synthesizing: '收敛中',
  done: '已完成',
  failed: '失败',
  cancelled: '已停止',
  interrupted: '已中断',
};

const PANEL_PHASE: Record<PanelPhase, string> = {
  scout: '勘察',
  diverge: '发散',
  critique: '质询',
  synth: '收敛',
  digest: '纪要',
};

function friendlyPanelError(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower.includes('without calling save_plan')) {
    return '主持人在未保存方案的情况下结束了会议';
  }
  if (lower.includes('interrupted') || lower.includes('daemon restart')) {
    return '会议因服务重启而中断';
  }
  if (lower.includes('no available') || lower.includes('no provider')) {
    return '没有可用的模型或运行时，无法继续会议';
  }
  return raw;
}

function errorMessage(data: unknown, status: number): string {
  if (data && typeof data === 'object') {
    const record = data as { error?: unknown; message?: unknown; code?: unknown };
    if (typeof record.error === 'string' && record.error) return record.error;
    if (typeof record.message === 'string' && record.message) return record.message;
  }
  return `请求失败（HTTP ${status}）`;
}

function exactTime(value: number): string {
  try {
    return new Date(value).toLocaleString();
  } catch {
    return '';
  }
}

/** Workspace-scoped home for cabinet meetings and their plans. */
export function CabinetPage({
  connectionId: _connectionId,
  currentWorkspaceId,
  workspaces,
  onSwitchWorkspace,
  onOpenSession,
  onDeleteSession,
}: Props) {
  const [tab, setTab] = useState<Tab>('meetings');
  const [panels, setPanels] = useState<PanelSummaryDto[]>([]);
  const [plans, setPlans] = useState<PlanSummaryDto[]>([]);
  const [plansLoaded, setPlansLoaded] = useState(false);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [focusPlanId, setFocusPlanId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PanelSummaryDto | null>(null);
  const [deleting, setDeleting] = useState(false);

  const workspace = useMemo(
    () => workspaces.find((item) => item.id === currentWorkspaceId) ?? null,
    [workspaces, currentWorkspaceId],
  );

  const loadPanels = useCallback(async (): Promise<void> => {
    if (!currentWorkspaceId) {
      setPanels([]);
      return;
    }
    const res = await api.panels(currentWorkspaceId);
    if (!res.ok) {
      setError(errorMessage(res.data, res.status));
      return;
    }
    setError(null);
    setPanels(res.data.panels);
    setLoadedOnce(true);
  }, [currentWorkspaceId]);

  // Plans are only fetched on the plan tab: `/plans` also runs `git rev-parse`,
  // so polling it from the meeting tab would cost the daemon a sync process
  // every few seconds for nothing.
  const loadPlans = useCallback(async (): Promise<void> => {
    if (!currentWorkspaceId) {
      setPlans([]);
      return;
    }
    const res = await api.plans(currentWorkspaceId);
    if (!res.ok) {
      setError(errorMessage(res.data, res.status));
      return;
    }
    setError(null);
    setPlans(res.data.plans);
    setPlansLoaded(true);
  }, [currentWorkspaceId]);

  useEffect(() => {
    if (!currentWorkspaceId) {
      setPanels([]);
      setPlans([]);
      setLoadedOnce(false);
      setPlansLoaded(false);
      return undefined;
    }
    setLoadedOnce(false);
    setPlansLoaded(false);
    void loadPanels();
    // The dashboard is a background list; the open meeting itself is event-driven.
    const timer = setInterval(() => void loadPanels(), 15_000);
    return () => clearInterval(timer);
  }, [currentWorkspaceId, loadPanels]);

  useEffect(() => {
    if (tab !== 'plans' || !currentWorkspaceId) return undefined;
    void loadPlans();
    const timer = setInterval(() => void loadPlans(), 15_000);
    return () => clearInterval(timer);
  }, [tab, currentWorkspaceId, loadPlans]);

  useEffect(() => {
    if (!pendingDelete) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !deleting) setPendingDelete(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingDelete, deleting]);

  const runningCount = panels.filter((panel) => RUNNING.has(panel.status)).length;
  const orderedPanels = useMemo(
    () =>
      [...panels].sort((a, b) => {
        const running = Number(RUNNING.has(b.status)) - Number(RUNNING.has(a.status));
        return running !== 0 ? running : b.updatedAt - a.updatedAt;
      }),
    [panels],
  );

  async function stopPanel(panel: PanelSummaryDto): Promise<void> {
    setError(null);
    const res = await api.cancelPanel(panel.id);
    if (!res.ok) setError(errorMessage(res.data, res.status));
    else void loadPanels();
  }

  async function confirmDeletePanel(): Promise<void> {
    if (!pendingDelete || deleting) return;
    const target = pendingDelete;
    setDeleting(true);
    setError(null);
    try {
      await onDeleteSession(target.sessionId);
      setPanels((current) => current.filter((item) => item.id !== target.id));
      setPendingDelete(null);
      void loadPanels();
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="cabinet-page">
      <div className="cabinet-shell">
        <header className="cabinet-page-head">
          <div className="cabinet-title">
            <div className="cabinet-title-row">
              <h1>内阁</h1>
              {loadedOnce && <span className="agent-total">{panels.length}</span>}
              {runningCount > 0 && (
                <span className="cabinet-live-pill">
                  <span className="cabinet-live-dot" />
                  {runningCount} 场进行中
                </span>
              )}
            </div>
            <p>多视角议事、沉淀方案与管理阁员。</p>
          </div>
          <div className="cabinet-head-actions">
            <select
              className="ws-select"
              aria-label="当前工作区"
              value={currentWorkspaceId ?? ''}
              onChange={(event) => onSwitchWorkspace(event.target.value)}
              disabled={workspaces.length === 0}
            >
              {!currentWorkspaceId && <option value="">选择工作区…</option>}
              {workspaces.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
            <button
              className="btn primary"
              disabled={!currentWorkspaceId}
              onClick={() => setCreateOpen(true)}
            >
              <Icon name="plus" size={14} />
              组阁
            </button>
          </div>
        </header>

        <div className="cabinet-tabs" role="tablist">
          <button
            role="tab"
            aria-selected={tab === 'meetings'}
            className={tab === 'meetings' ? 'active' : ''}
            onClick={() => setTab('meetings')}
          >
            <span>会议</span>
            {loadedOnce && <span className="cabinet-tab-count">{panels.length}</span>}
          </button>
          <button
            role="tab"
            aria-selected={tab === 'plans'}
            className={tab === 'plans' ? 'active' : ''}
            onClick={() => setTab('plans')}
          >
            <span>方案</span>
            {plansLoaded && <span className="cabinet-tab-count">{plans.length}</span>}
          </button>
          <button
            role="tab"
            aria-selected={tab === 'advisors'}
            className={tab === 'advisors' ? 'active' : ''}
            onClick={() => setTab('advisors')}
          >
            <span>阁员</span>
          </button>
        </div>

        {error && <div className="cabinet-error">{error}</div>}

        {!currentWorkspaceId ? (
          <div className="cabinet-empty">先选择一个工作区。</div>
        ) : tab === 'meetings' ? (
          <div className="cabinet-list">
            {orderedPanels.length === 0 ? (
              <div className="cabinet-empty">
                {!loadedOnce ? (
                  '正在加载…'
                ) : (
                  <div className="cabinet-empty-inner">
                    <b>这个工作区还没有内阁会议</b>
                    <span>点右上角「组阁」，让多位阁员从不同视角讨论并产出方案。</span>
                    <button className="btn primary" onClick={() => setCreateOpen(true)}>
                      <Icon name="plus" size={14} />
                      发起第一场会议
                    </button>
                  </div>
                )}
              </div>
            ) : (
              orderedPanels.map((panel) => {
                const running = RUNNING.has(panel.status);
                const canStop = running || panel.status === 'pending';
                const displayTitle = panel.title || panel.idea;
                const phaseLabel = PANEL_PHASE[panel.phase];
                return (
                  <article
                    className={`cabinet-row${running ? ' is-running' : ''}`}
                    key={panel.id}
                    onClick={() => onOpenSession(panel.sessionId)}
                  >
                    <div className="cabinet-row-main">
                      <div className="cabinet-row-head">
                        <div className="cabinet-row-title" title={displayTitle}>
                          {displayTitle}
                        </div>
                        <span className="cabinet-row-time" title={exactTime(panel.updatedAt)}>
                          {formatMessageTime(panel.updatedAt)}
                        </span>
                      </div>
                      <div className="cabinet-row-meta">
                        <span className={`cabinet-chip ${panel.status}`}>
                          {PANEL_STATUS[panel.status]}
                        </span>
                        {panel.round > 0 && (
                          <span className="cabinet-meta-item">
                            第 {panel.round}/{panel.maxRounds} 轮
                            {running && phaseLabel ? ` · ${phaseLabel}` : ''}
                          </span>
                        )}
                        {panel.planDocId && (
                          <span className="cabinet-plan-badge">已产出方案</span>
                        )}
                      </div>
                      {panel.status === 'failed' && panel.error && (
                        <div className="cabinet-row-error-bar" title={panel.error}>
                          <Icon name="alert" size={13} />
                          <span>{friendlyPanelError(panel.error)}</span>
                        </div>
                      )}
                    </div>
                    <div
                      className="cabinet-row-actions"
                      onClick={(event) => event.stopPropagation()}
                    >
                      {panel.planDocId && (
                        <button
                          className="btn ghost"
                          onClick={() => {
                            setFocusPlanId(panel.planDocId);
                            setTab('plans');
                          }}
                        >
                          查看方案
                        </button>
                      )}
                      {canStop && (
                        <button className="btn ghost danger" onClick={() => void stopPanel(panel)}>
                          {running ? '停止' : '取消'}
                        </button>
                      )}
                      <button className="btn ghost" onClick={() => onOpenSession(panel.sessionId)}>
                        打开
                      </button>
                      <button
                        className="icon-btn agent-card-delete"
                        title="删除会议"
                        aria-label={`删除会议「${displayTitle}」`}
                        onClick={() => setPendingDelete(panel)}
                      >
                        <Icon name="trash" size={14} />
                      </button>
                    </div>
                  </article>
                );
              })
            )}
          </div>
        ) : tab === 'plans' ? (
          <PlanPane
            workspaceId={currentWorkspaceId!}
            plans={plans}
            focusPlanId={focusPlanId}
            onOpenSession={onOpenSession}
            onChanged={() => {
              void loadPlans();
              void loadPanels();
            }}
          />
        ) : null}

        {currentWorkspaceId && (
          <div className="cabinet-tab-panel" hidden={tab !== 'advisors'}>
            <AdvisorBench workspaceId={currentWorkspaceId} />
          </div>
        )}
      </div>

      {createOpen && currentWorkspaceId && (
        <CreatePanelDialog
          workspaceId={currentWorkspaceId}
          workspaceName={workspace?.name ?? null}
          onClose={() => setCreateOpen(false)}
          onCreated={(sessionId) => {
            setCreateOpen(false);
            onOpenSession(sessionId);
            void loadPanels();
          }}
        />
      )}

      {pendingDelete && (
        <div
          className="modal-scrim"
          onClick={() => {
            if (!deleting) setPendingDelete(null);
          }}
        >
          <div
            className="modal reset-context-modal"
            role="dialog"
            aria-modal="true"
            aria-label="删除内阁会议"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-head">
              <span>删除这场内阁会议？</span>
            </div>
            <p className="reset-context-desc">
              会永久删除「{pendingDelete.title || pendingDelete.idea}」的会议记录、临时阁员与对话消息；已产出的方案文档会保留在「方案」中。
            </p>
            {(RUNNING.has(pendingDelete.status) || pendingDelete.status === 'pending') && (
              <p className="reset-context-note">
                该会议仍在进行中，删除会立即中止当前讨论。
              </p>
            )}
            <div className="modal-actions">
              <button
                className="btn"
                disabled={deleting}
                onClick={() => setPendingDelete(null)}
              >
                取消
              </button>
              <button
                className="btn danger"
                disabled={deleting}
                onClick={() => void confirmDeletePanel()}
              >
                {deleting ? '删除中…' : '删除会议'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
