import { useEffect, useState } from 'react';
import { api } from '../../ipc/client';
import { runtimeIdentity } from '../../../../shared/runtime-identity';
import { Markdown } from '../chat/Markdown';
import type {
  AgentDto,
  KnowledgeDocDetailDto,
  KnowledgePlanStatus,
  PlanSummaryDto,
} from '../../../../shared/contract';

interface Props {
  workspaceId: string;
  plans: PlanSummaryDto[];
  /** A meeting's "查看方案" jumps straight to the plan it produced. */
  focusPlanId?: string | null;
  onOpenSession(sessionId: string): void;
  onChanged(): void;
}

const PLAN_STATUS: Record<PlanSummaryDto['status'], string> = {
  draft: '草稿',
  implementing: '实现中',
  done: '已完成',
  abandoned: '已放弃',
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

/** Workspace plan list + read-only detail with the implementation handoff. */
export function PlanPane({
  workspaceId,
  plans,
  focusPlanId = null,
  onOpenSession,
  onChanged,
}: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<KnowledgeDocDetailDto | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editBody, setEditBody] = useState('');
  const [runtimes, setRuntimes] = useState<AgentDto[]>([]);
  /** Empty = the workspace's default runtime. */
  const [runtime, setRuntime] = useState('');

  useEffect(() => {
    let live = true;
    void api.agents().then((res) => {
      if (live && res.ok) setRuntimes(res.data.agents);
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    setSelectedId((current) => {
      if (current && plans.some((plan) => plan.id === current)) return current;
      return plans[0]?.id ?? null;
    });
  }, [plans]);

  useEffect(() => {
    if (focusPlanId && plans.some((plan) => plan.id === focusPlanId)) {
      setSelectedId(focusPlanId);
    }
  }, [focusPlanId, plans]);

  useEffect(() => {
    // A runtime picked for one plan must not silently apply to the next one.
    setRuntime('');
  }, [selectedId]);

  useEffect(() => {
    let live = true;
    setEditing(false);
    if (!selectedId) {
      setDetail(null);
      return undefined;
    }
    setLoadingDetail(true);
    setError(null);
    void api.knowledgeDoc(workspaceId, selectedId).then((res) => {
      if (!live) return;
      setLoadingDetail(false);
      if (!res.ok) {
        setError(errorMessage(res.data, res.status));
        return;
      }
      setDetail(res.data.document);
    });
    return () => {
      live = false;
    };
  }, [selectedId, workspaceId]);

  const selected = plans.find((plan) => plan.id === selectedId) ?? null;

  function startEdit(): void {
    if (!selected || !detail) return;
    setEditTitle(selected.title);
    setEditBody(detail.body);
    setError(null);
    setEditing(true);
  }

  async function saveEdit(): Promise<void> {
    if (!selected) return;
    const title = editTitle.trim();
    if (!title || !editBody.trim()) {
      setError('标题和正文不能为空');
      return;
    }
    setBusy(true);
    setError(null);
    const res = await api.updateKnowledgeDoc(workspaceId, selected.id, {
      title,
      body: editBody,
    });
    setBusy(false);
    if (!res.ok) {
      setError(errorMessage(res.data, res.status));
      return;
    }
    setDetail(res.data.document);
    setEditing(false);
    onChanged();
  }

  async function toggleVerified(): Promise<void> {
    if (!selected) return;
    setBusy(true);
    setError(null);
    const res = await api.verifyKnowledgeDoc(
      workspaceId,
      selected.id,
      selected.authority !== 'curated',
    );
    setBusy(false);
    if (!res.ok) {
      setError(errorMessage(res.data, res.status));
      return;
    }
    onChanged();
  }

  async function removePlan(): Promise<void> {
    if (!selected) return;
    if (
      !window.confirm(
        `永久删除方案「${selected.title}」？文件会从知识库移除，已开始的实现会话不受影响。`,
      )
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    const res = await api.deleteKnowledgeDoc(workspaceId, selected.id);
    setBusy(false);
    if (!res.ok) {
      setError(errorMessage(res.data, res.status));
      return;
    }
    setDetail(null);
    setSelectedId(null);
    onChanged();
  }

  async function changeStatus(status: KnowledgePlanStatus): Promise<void> {
    if (!selected) return;
    setBusy(true);
    setError(null);
    const res = await api.setPlanStatus(workspaceId, selected.id, status);
    setBusy(false);
    if (!res.ok) {
      setError(errorMessage(res.data, res.status));
      return;
    }
    onChanged();
  }

  async function implement(plan: PlanSummaryDto): Promise<void> {
    if (plan.implementationSessionId) {
      onOpenSession(plan.implementationSessionId);
      return;
    }
    setBusy(true);
    setError(null);
    let res = await api.implementPlan(workspaceId, plan.id, false, runtime || null);
    if (
      !res.ok &&
      res.status === 409 &&
      (res.data as { code?: string } | null)?.code === 'plan_needs_confirmation'
    ) {
      const reasons = (res.data as { reasons?: string[] } | null)?.reasons ?? [];
      const label = reasons.includes('closed') ? '这份方案已关闭' : '这份方案尚未核验';
      const ok = window.confirm(`${label}，仍要开始实现吗？`);
      if (!ok) {
        setBusy(false);
        return;
      }
      res = await api.implementPlan(workspaceId, plan.id, true, runtime || null);
    }
    setBusy(false);
    if (!res.ok) {
      setError(errorMessage(res.data, res.status));
      return;
    }
    onOpenSession(res.data.sessionId);
    onChanged();
  }

  return (
    <div className="cabinet-bench">
      <aside className="cabinet-bench-list">
        <div className="cabinet-bench-head">
          <span>方案</span>
        </div>
        {plans.length === 0 ? (
          <div className="cabinet-empty">还没有方案。会议收敛后会出现在这里。</div>
        ) : (
          plans.map((plan) => (
            <button
              key={plan.id}
              type="button"
              className={`cabinet-bench-item${plan.id === selectedId ? ' active' : ''}`}
              disabled={editing}
              onClick={() => setSelectedId(plan.id)}
            >
              <span className="cabinet-bench-item-name">{plan.title}</span>
              <span className="cabinet-bench-item-meta">
                <span className={`cabinet-chip plan-${plan.status}`}>
                  {PLAN_STATUS[plan.status]}
                </span>
                <span>{when(plan.updatedAt)}</span>
              </span>
            </button>
          ))
        )}
      </aside>

      <section className="cabinet-bench-detail cabinet-plan-detail">
        {selected ? (
          <>
            <div className="cabinet-bench-detail-head">
              <div className="cabinet-plan-heading">
                {editing ? (
                  <input
                    className="cabinet-plan-title-input"
                    value={editTitle}
                    maxLength={200}
                    placeholder="方案标题"
                    onChange={(event) => setEditTitle(event.target.value)}
                  />
                ) : (
                  <h2>{selected.title}</h2>
                )}
                <div className="cabinet-plan-meta">
                  <span className={`cabinet-chip plan-${selected.status}`}>
                    {PLAN_STATUS[selected.status]}
                  </span>
                  <span>{selected.authority === 'curated' ? '已核验' : '未核验'}</span>
                  <span>{when(selected.updatedAt)}</span>
                </div>
              </div>
              <div className="cabinet-bench-actions">
                {editing ? (
                  <>
                    <button className="btn ghost" onClick={() => setEditing(false)}>
                      取消
                    </button>
                    <button
                      className="btn primary"
                      disabled={busy}
                      onClick={() => void saveEdit()}
                    >
                      {busy ? '保存中…' : '保存'}
                    </button>
                  </>
                ) : (
                  <>
                    <select
                      className="plan-status-select"
                      aria-label="方案状态"
                      value={selected.status}
                      disabled={busy}
                      onChange={(event) =>
                        void changeStatus(event.target.value as KnowledgePlanStatus)
                      }
                    >
                      {(Object.keys(PLAN_STATUS) as KnowledgePlanStatus[]).map((status) => (
                        <option key={status} value={status}>
                          {PLAN_STATUS[status]}
                        </option>
                      ))}
                    </select>
                    {!selected.implementationSessionId && (
                      <select
                        className="plan-status-select"
                        aria-label="实现 runtime"
                        title="实现会话使用的 runtime；默认跟随工作区设置"
                        value={runtime}
                        disabled={busy}
                        onChange={(event) => setRuntime(event.target.value)}
                      >
                        <option value="">默认 runtime</option>
                        {runtimes.map((item) => (
                          <option key={item.id} value={item.id} disabled={!item.available}>
                            {runtimeIdentity(item.id).displayName}
                            {item.available ? '' : '（不可用）'}
                          </option>
                        ))}
                      </select>
                    )}
                    <button
                      className="btn ghost"
                      disabled={busy}
                      onClick={() => void toggleVerified()}
                    >
                      {selected.authority === 'curated' ? '取消核验' : '核验'}
                    </button>
                    <button
                      className="btn ghost"
                      disabled={busy || !detail}
                      onClick={startEdit}
                    >
                      编辑
                    </button>
                    <button
                      className="btn ghost danger"
                      disabled={busy}
                      onClick={() => void removePlan()}
                    >
                      删除
                    </button>
                    <button
                      className="btn primary"
                      disabled={busy}
                      onClick={() => void implement(selected)}
                    >
                      {busy
                        ? '处理中…'
                        : selected.implementationSessionId
                          ? '打开实现会话'
                          : '实现'}
                    </button>
                  </>
                )}
              </div>
            </div>

            {error && <div className="cabinet-error">{error}</div>}
            {selected.summary && <div className="cabinet-plan-summary">{selected.summary}</div>}
            <div className="cabinet-plan-body">
              {editing ? (
                <textarea
                  className="cabinet-plan-editor"
                  value={editBody}
                  placeholder="方案正文（Markdown）"
                  onChange={(event) => setEditBody(event.target.value)}
                />
              ) : loadingDetail ? (
                <div className="hint">正在加载方案…</div>
              ) : detail ? (
                <Markdown text={detail.body} />
              ) : (
                <div className="hint">没有找到方案正文。</div>
              )}
            </div>
          </>
        ) : (
          <div className="cabinet-empty">选择左侧方案查看。</div>
        )}
      </section>
    </div>
  );
}
