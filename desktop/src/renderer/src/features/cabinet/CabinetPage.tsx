import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../../ipc/client';
import { Icon } from '../../ui/Icon';
import type {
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
  workspaces: WorkspaceDto[];
  onSwitchWorkspace(id: string): void;
  onOpenSession(sessionId: string): void;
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

function errorMessage(data: unknown, status: number): string {
  if (data && typeof data === 'object') {
    const record = data as { error?: unknown; message?: unknown; code?: unknown };
    if (typeof record.error === 'string' && record.error) return record.error;
    if (typeof record.message === 'string' && record.message) return record.message;
  }
  return `请求失败（HTTP ${status}）`;
}

function when(value: number): string {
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
}: Props) {
  const [tab, setTab] = useState<Tab>('meetings');
  const [panels, setPanels] = useState<PanelSummaryDto[]>([]);
  const [plans, setPlans] = useState<PlanSummaryDto[]>([]);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [focusPlanId, setFocusPlanId] = useState<string | null>(null);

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
  }, [currentWorkspaceId]);

  useEffect(() => {
    if (!currentWorkspaceId) {
      setPanels([]);
      setPlans([]);
      setLoadedOnce(false);
      return undefined;
    }
    setLoadedOnce(false);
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

  return (
    <div className="cabinet-page">
      <header className="cabinet-head">
        <div className="cabinet-title">
          <h1>内阁</h1>
          <p>当前工作区的会议、方案与阁员。</p>
        </div>
        <div className="cabinet-head-actions">
          <select
            className="ws-select"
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
            className="btn"
            disabled={!currentWorkspaceId}
            onClick={() => setCreateOpen(true)}
          >
            <Icon name="plus" size={15} />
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
          会议{runningCount > 0 ? ` · ${runningCount} 进行中` : ''}
        </button>
        <button
          role="tab"
          aria-selected={tab === 'plans'}
          className={tab === 'plans' ? 'active' : ''}
          onClick={() => setTab('plans')}
        >
          方案
        </button>
        <button
          role="tab"
          aria-selected={tab === 'advisors'}
          className={tab === 'advisors' ? 'active' : ''}
          onClick={() => setTab('advisors')}
        >
          阁员
        </button>
      </div>

      {error && <div className="cabinet-error">{error}</div>}

      {!currentWorkspaceId ? (
        <div className="cabinet-empty">先选择一个工作区。</div>
      ) : tab === 'meetings' ? (
        <div className="cabinet-list">
          {orderedPanels.length === 0 ? (
            <div className="cabinet-empty">
              {!loadedOnce ? '正在加载…' : '这个工作区还没有内阁会议。点「组阁」提一个想法。'}
            </div>
          ) : (
            orderedPanels.map((panel) => {
              const running = RUNNING.has(panel.status);
              const canStop = running || panel.status === 'pending';
              return (
                <div className="cabinet-row" key={panel.id}>
                  <div className="cabinet-row-main">
                    <div className="cabinet-row-title">{panel.title || panel.idea}</div>
                    <div className="cabinet-row-meta">
                      <span className={`cabinet-chip ${panel.status}`}>
                        {PANEL_STATUS[panel.status]}
                      </span>
                      {panel.round > 0 && <span>第 {panel.round}/{panel.maxRounds} 轮</span>}
                      {panel.planDocId && <span>已产出方案</span>}
                      {panel.status === 'failed' && panel.error && (
                        <span className="cabinet-row-error" title={panel.error}>
                          {panel.error}
                        </span>
                      )}
                      <span>{when(panel.updatedAt)}</span>
                    </div>
                  </div>
                  <div className="cabinet-row-actions">
                    <button className="btn soft" onClick={() => onOpenSession(panel.sessionId)}>
                      打开
                    </button>
                    {canStop && (
                      <button className="btn ghost danger" onClick={() => void stopPanel(panel)}>
                        {running ? '停止' : '取消'}
                      </button>
                    )}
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
                  </div>
                </div>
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
    </div>
  );
}
