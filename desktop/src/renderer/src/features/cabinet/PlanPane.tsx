import { useEffect, useMemo, useState } from 'react';
import { api } from '../../ipc/client';
import { runtimeIdentity, sortRuntimes } from '../../../../shared/runtime-identity';
import { Markdown } from '../chat/Markdown';
import { parsePlanTasks } from './planTasks';
import { PLAN_STATUS_LABELS } from './planStatus';
import type {
  AgentDto,
  KnowledgeDocDetailDto,
  KnowledgePlanStatus,
  PlanDiffDto,
  PlanSummaryDto,
  PlanVersionDto,
} from '../../../../shared/contract';

interface Props {
  workspaceId: string;
  plans: PlanSummaryDto[];
  /** A meeting's "查看方案" jumps straight to the plan it produced. */
  focusPlanId?: string | null;
  onOpenSession(sessionId: string): void;
  onChanged(): void;
}

const PLAN_STATUS = PLAN_STATUS_LABELS;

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
  const [showHistory, setShowHistory] = useState(false);
  const [versions, setVersions] = useState<PlanVersionDto[]>([]);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [previewVersion, setPreviewVersion] = useState<{
    version: PlanVersionDto;
    body: string;
  } | null>(null);
  const [diff, setDiff] = useState<PlanDiffDto | null>(null);
  const [confirm, setConfirm] = useState<{
    message: string;
    resolve(ok: boolean): void;
  } | null>(null);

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
    setShowHistory(false);
    setVersions([]);
    setPreviewVersion(null);
    setDiff(null);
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
  const stages = useMemo(() => (detail ? parsePlanTasks(detail.body) : []), [detail]);

  /** Promise-based confirmation so handoff flows can await a modal answer. */
  function askConfirm(message: string): Promise<boolean> {
    return new Promise((resolve) => {
      setConfirm({
        message,
        resolve: (ok) => {
          setConfirm(null);
          resolve(ok);
        },
      });
    });
  }

  async function refreshDetail(): Promise<void> {
    if (!selectedId) return;
    const res = await api.knowledgeDoc(workspaceId, selectedId);
    if (res.ok) setDetail(res.data.document);
  }

  async function toggleStage(index: number, done: boolean): Promise<void> {
    if (!selected) return;
    setBusy(true);
    setError(null);
    const res = await api.updatePlanTask(workspaceId, selected.id, index, done);
    setBusy(false);
    if (!res.ok) {
      setError(errorMessage(res.data, res.status));
      return;
    }
    await refreshDetail();
    if (showHistory) await loadVersions();
    onChanged();
  }

  async function loadVersions(): Promise<void> {
    if (!selected) return;
    setHistoryBusy(true);
    setError(null);
    const res = await api.planVersions(workspaceId, selected.id);
    setHistoryBusy(false);
    if (!res.ok) {
      setError(errorMessage(res.data, res.status));
      return;
    }
    setVersions(res.data.versions);
  }

  async function toggleHistory(): Promise<void> {
    const next = !showHistory;
    setShowHistory(next);
    if (next) await loadVersions();
  }

  async function viewVersion(version: PlanVersionDto): Promise<void> {
    if (!selected) return;
    setDiff(null);
    const res = await api.planVersion(workspaceId, selected.id, version.id);
    if (!res.ok) {
      setError(errorMessage(res.data, res.status));
      return;
    }
    setPreviewVersion({ version: res.data.version, body: res.data.body });
  }

  async function compareVersion(version: PlanVersionDto): Promise<void> {
    if (!selected) return;
    setPreviewVersion(null);
    const res = await api.planDiff(workspaceId, selected.id, version.id, null);
    if (!res.ok) {
      setError(errorMessage(res.data, res.status));
      return;
    }
    setDiff(res.data);
  }

  async function revertVersion(version: PlanVersionDto): Promise<void> {
    if (!selected) return;
    const ok = await askConfirm(
      `回退到版本 ${version.version}？当前内容会保留为一个新版本，历史不会被删除。`,
    );
    if (!ok) return;
    setBusy(true);
    setError(null);
    const res = await api.revertPlan(workspaceId, selected.id, version.id);
    setBusy(false);
    if (!res.ok) {
      setError(errorMessage(res.data, res.status));
      return;
    }
    setDiff(null);
    setPreviewVersion(null);
    await refreshDetail();
    await loadVersions();
    onChanged();
  }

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
    if (showHistory) await loadVersions();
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
    const ok = await askConfirm(
      `永久删除方案「${selected.title}」？文件会从知识库移除，已开始的实现会话不受影响。`,
    );
    if (!ok) return;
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
      const label = reasons.includes('closed')
        ? '这份方案已关闭'
        : reasons.includes('stale')
          ? '方案写入后代码已经变化'
          : '这份方案尚未核验';
      const ok = await askConfirm(`${label}，仍要开始实现吗？`);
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
    <>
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
                {plan.progress && (
                  <span>
                    {plan.progress.done}/{plan.progress.total} 阶段
                  </span>
                )}
                {plan.stale && <span className="cabinet-chip plan-stale">可能过时</span>}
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
                  {selected.stale && (
                    <span className="cabinet-chip plan-stale" title="方案写入后代码已变化">
                      可能过时
                    </span>
                  )}
                  {selected.progress && (
                    <span>
                      阶段 {selected.progress.done}/{selected.progress.total}
                    </span>
                  )}
                  {selected.sourceSessionId && (
                    <button
                      type="button"
                      className="btn tiny ghost"
                      onClick={() => onOpenSession(selected.sourceSessionId!)}
                    >
                      来自会议
                    </button>
                  )}
                  {selected.readyToClose && (
                    <button
                      type="button"
                      className="btn tiny soft"
                      disabled={busy}
                      onClick={() => void changeStatus('done')}
                    >
                      可标记完成
                    </button>
                  )}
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
                        {sortRuntimes(
                          runtimes
                            // Only installed runtimes, but never hide the current value.
                            .filter((item) => item.available || item.id === runtime),
                        ).map((item) => (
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
                      className="btn ghost"
                      disabled={busy || !detail}
                      onClick={() => void toggleHistory()}
                    >
                      {showHistory ? '收起历史' : '历史'}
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

            {!editing && stages.length > 0 && (
              <div className="cabinet-plan-progress">
                <div className="cabinet-plan-progress-head">
                  阶段进度 {stages.filter((stage) => stage.done).length}/{stages.length}
                  {selected.readyToClose && (
                    <span className="cabinet-plan-progress-hint">全部阶段已完成，可标记完成</span>
                  )}
                </div>
                {stages.map((stage) => (
                  <label
                    key={stage.index}
                    className={`cabinet-plan-stage${stage.done ? ' done' : ''}`}
                  >
                    <input
                      type="checkbox"
                      checked={stage.done}
                      disabled={busy}
                      onChange={() => void toggleStage(stage.index, !stage.done)}
                    />
                    <span>{stage.text}</span>
                  </label>
                ))}
              </div>
            )}

            {!editing && showHistory && (
              <div className="cabinet-plan-history">
                <div className="cabinet-plan-history-head">
                  <span>版本历史</span>
                  <button className="btn tiny ghost" onClick={() => setShowHistory(false)}>
                    关闭
                  </button>
                </div>
                {historyBusy && <div className="hint">正在加载版本…</div>}
                {!historyBusy && versions.length === 0 && (
                  <div className="hint">还没有历史版本。</div>
                )}
                {versions.map((version) => (
                  <div
                    key={version.id}
                    className={`cabinet-plan-version${
                      previewVersion?.version.id === version.id ? ' active' : ''
                    }`}
                  >
                    <span className="cabinet-plan-version-no">v{version.version}</span>
                    <span>{version.author === 'agent' ? 'AI' : '我'}</span>
                    <span>{when(version.at)}</span>
                    <span>{Math.max(1, Math.round(version.bytes / 1024))} KB</span>
                    {version.pinned && <span className="cabinet-chip">已固定</span>}
                    <span className="cabinet-plan-version-actions">
                      <button className="btn tiny ghost" onClick={() => void viewVersion(version)}>
                        查看
                      </button>
                      <button
                        className="btn tiny ghost"
                        onClick={() => void compareVersion(version)}
                      >
                        对比当前
                      </button>
                      <button
                        className="btn tiny ghost danger"
                        disabled={busy}
                        onClick={() => void revertVersion(version)}
                      >
                        回退
                      </button>
                    </span>
                  </div>
                ))}
                {previewVersion && (
                  <pre className="cabinet-plan-version-body">{previewVersion.body}</pre>
                )}
                {diff && <PlanDiffView diff={diff} />}
              </div>
            )}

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
    {confirm && (
      <div className="modal-scrim" onClick={() => confirm.resolve(false)}>
        <div
          className="modal plan-confirm-modal"
          role="dialog"
          aria-modal="true"
          onClick={(event) => event.stopPropagation()}
        >
          <p>{confirm.message}</p>
          <div className="modal-actions">
            <button className="btn ghost" onClick={() => confirm.resolve(false)}>
              取消
            </button>
            <button className="btn primary" onClick={() => confirm.resolve(true)}>
              确定
            </button>
          </div>
        </div>
      </div>
    )}
    </>
  );
}

/** Unified-diff renderer; each line carries its own prefix from the daemon. */
function PlanDiffView({ diff }: { diff: PlanDiffDto }) {
  if (diff.hunks.length === 0) return <div className="hint">与当前版本一致。</div>;
  return (
    <div className="cabinet-plan-diff">
      <div className="cabinet-plan-diff-head">
        对比当前版本 · +{diff.additions} / -{diff.deletions}
      </div>
      {diff.hunks.map((hunk, hunkIndex) => (
        <div key={hunkIndex} className="cabinet-plan-diff-hunk">
          <div className="cabinet-plan-diff-range">
            @@ -{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines} @@
          </div>
          {hunk.lines.map((line, lineIndex) => (
            <div
              key={lineIndex}
              className={
                line.startsWith('+')
                  ? 'cabinet-plan-diff-line add'
                  : line.startsWith('-')
                    ? 'cabinet-plan-diff-line del'
                    : 'cabinet-plan-diff-line'
              }
            >
              {line || ' '}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
