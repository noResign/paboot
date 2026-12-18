import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../ipc/client';
import { Icon } from '../../ui/Icon';
import { formatPanelUsage } from '../../../../shared/format';
import type { PanelDto, PanelOpDto } from '../../../../shared/contract';

const RUNNING: ReadonlySet<PanelDto['status']> = new Set([
  'scouting',
  'debating',
  'synthesizing',
]);

/** Fallbacks for older daemons that omit `extendCap` / `maxTotalRounds`. */
const FALLBACK_MAX_USER_ROUNDS = 5;
const FALLBACK_MAX_TOTAL_ROUNDS = 20;

export function friendlyPanelError(raw: string | null | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (trimmed === 'the host finished without calling save_plan') {
    return '主持人结束时未调用 save_plan 保存方案';
  }
  if (trimmed === 'the host failed to survey the workspace') {
    return '主持人勘察工作区失败';
  }
  if (trimmed === 'the host failed to synthesize') {
    return '主持人收敛方案失败';
  }
  const roundMatch = /^no advisor completed round (\d+)$/.exec(trimmed);
  if (roundMatch) {
    return `第 ${roundMatch[1]} 轮所有阁员均未完成`;
  }
  return trimmed;
}

function statusLabel(panel: PanelDto): string {
  switch (panel.status) {
    case 'pending':
      return '待开始';
    case 'scouting':
      return '勘察中';
    case 'debating':
      if (panel.round > 0) return `第 ${panel.round}/${panel.maxRounds} 轮`;
      return panel.phase === 'diverge' ? '独立提案' : '互评中';
    case 'synthesizing':
      return '收敛中';
    case 'done':
      return '已完成';
    case 'failed':
      return '失败';
    case 'cancelled':
      return '已停止';
    case 'interrupted':
      return '已中断';
  }
}

function statusTone(status: PanelDto['status']): 'running' | 'done' | 'error' | 'muted' {
  if (RUNNING.has(status)) return 'running';
  if (status === 'done') return 'done';
  if (status === 'failed') return 'error';
  return 'muted';
}

function describeOp(op: PanelOpDto, names: Map<string, string>): string {
  switch (op.kind) {
    case 'note':
      return `${op.agentId ? `给 ${names.get(op.agentId) ?? '某阁员'}` : '给所有阁员'}：${op.text}`;
    case 'rerun':
      return `重跑：${names.get(op.agentId) ?? op.agentId}`;
    case 'converge':
      return '提前收敛（本轮结束后）';
    case 'extend':
      return '再议一轮';
  }
}

interface Props {
  panel: PanelDto;
  /** Increment to force an immediate ops refresh after queuing a note from Composer. */
  opsNonce?: number;
  /** Open the plan the meeting produced, without leaving the conversation. */
  onOpenPlan?(planId: string): void;
}

/**
 * Compact cabinet controls rendered directly inside `.chat-head-actions`,
 * replacing the generic `RunStatus` pill so the header stays a single 40px row.
 */
export function CabinetHeaderControls({ panel, opsNonce = 0, onOpenPlan }: Props) {
  const [ops, setOps] = useState<PanelOpDto[]>([]);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const running = RUNNING.has(panel.status);
  const canStop = running || panel.status === 'pending';
  const canNote = panel.status === 'scouting' || panel.status === 'debating';
  const canConverge = panel.status === 'debating';
  const extendCap =
    panel.extendCap ??
    Math.min(FALLBACK_MAX_TOTAL_ROUNDS, Math.max(FALLBACK_MAX_USER_ROUNDS, panel.round + 2));

  const names = useMemo(
    () => new Map(panel.participants.map((person) => [person.agentId, person.name])),
    [panel.participants],
  );
  const hasConverge = ops.some((op) => op.kind === 'converge');
  const pendingExtends = ops.filter((op) => op.kind === 'extend').length;
  const queuedRerunIds = new Set(
    ops.filter((op) => op.kind === 'rerun').map((op) => op.agentId),
  );
  const failures = panel.failures ?? [];
  const activeOps = canNote ? ops : [];
  const ideaText = panel.idea?.trim() ?? '';
  const hasDetails =
    Boolean(ideaText) ||
    Boolean(panel.usage) ||
    Boolean(panel.error) ||
    failures.length > 0 ||
    activeOps.length > 0 ||
    Boolean(actionError);

  const refreshOps = useCallback(async (): Promise<void> => {
    const res = await api.panelOps(panel.id);
    if (res.ok) setOps(res.data.ops);
  }, [panel.id]);

  useEffect(() => {
    void refreshOps();
  }, [refreshOps, panel.updatedAt, opsNonce]);

  useEffect(() => {
    setPopoverOpen(false);
    setEditing(null);
    setActionError(null);
    setActionNotice(null);
  }, [panel.id]);

  useEffect(() => {
    if (!popoverOpen) return;
    const onDown = (event: MouseEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setPopoverOpen(false);
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setPopoverOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [popoverOpen]);

  function flash(message: string): void {
    setActionNotice(message);
    window.setTimeout(() => setActionNotice(null), 2_200);
  }

  async function stop(): Promise<void> {
    setActionError(null);
    const res = await api.cancelPanel(panel.id);
    if (!res.ok) setActionError('停止失败');
  }

  async function converge(): Promise<void> {
    setActionError(null);
    const res = await api.convergePanel(panel.id);
    if (!res.ok) {
      setActionError('操作失败');
      return;
    }
    await refreshOps();
    flash('本轮后收敛');
  }

  async function extend(): Promise<void> {
    setActionError(null);
    const res = await api.extendPanel(panel.id);
    if (!res.ok) {
      setActionError(res.status === 409 ? '已达轮次上限' : '操作失败');
      return;
    }
    await refreshOps();
    flash('已加一轮');
  }

  async function rerun(agentId: string): Promise<void> {
    setActionError(null);
    const res = await api.rerunAdvisor(panel.id, agentId);
    if (!res.ok) {
      setActionError('重跑失败');
      return;
    }
    await refreshOps();
    flash('收敛前重跑');
  }

  async function saveEdit(): Promise<void> {
    if (!editing) return;
    const text = editing.text.trim();
    if (!text) return;
    setActionError(null);
    const res = await api.updatePanelOp(panel.id, editing.id, { text });
    if (!res.ok) {
      setActionError('保存失败');
      return;
    }
    setEditing(null);
    await refreshOps();
  }

  async function withdraw(opId: string): Promise<void> {
    setActionError(null);
    const res = await api.deletePanelOp(panel.id, opId);
    if (!res.ok) {
      setActionError('撤回失败');
      return;
    }
    if (editing?.id === opId) setEditing(null);
    await refreshOps();
  }

  const tone = statusTone(panel.status);
  const badgeCount = activeOps.length + failures.length;
  const pillTooltip = [
    ideaText || null,
    panel.usage ? formatPanelUsage(panel.usage) : null,
    panel.error ? friendlyPanelError(panel.error) : null,
    hasDetails ? '点击查看会议详情' : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div className="cabinet-head" ref={rootRef}>
      {actionNotice && <span className="cabinet-head-flash">{actionNotice}</span>}

      <button
        type="button"
        className={`cabinet-head-pill is-${tone}${popoverOpen ? ' is-open' : ''}`}
        title={pillTooltip || statusLabel(panel)}
        onClick={() => {
          if (hasDetails) setPopoverOpen((value) => !value);
        }}
      >
        {tone === 'running' ? (
          <span className="cabinet-head-dot" aria-hidden="true" />
        ) : (
          <Icon name="cabinet" size={12} />
        )}
        <span>{statusLabel(panel)}</span>
        {badgeCount > 0 && <span className="cabinet-head-count">{badgeCount}</span>}
      </button>

      {canConverge && (
        <button
          type="button"
          className="btn tiny ghost"
          disabled={hasConverge}
          title="当前轮跑完后直接进入收敛"
          onClick={() => void converge()}
        >
          {hasConverge ? '已安排收敛' : '提前收敛'}
        </button>
      )}
      {canNote && pendingExtends + panel.maxRounds < extendCap && (
        <button type="button" className="btn tiny ghost" onClick={() => void extend()}>
          再议一轮
        </button>
      )}
      {panel.status === 'done' && panel.planDocId && (
        <button
          type="button"
          className="btn tiny soft"
          onClick={() => onOpenPlan?.(panel.planDocId!)}
        >
          查看方案
        </button>
      )}
      {canStop && (
        <button type="button" className="btn tiny danger" onClick={() => void stop()}>
          {running ? '停止' : '取消'}
        </button>
      )}

      {popoverOpen && hasDetails && (
        <div className="cabinet-head-popover" role="dialog" aria-label="内阁会议详情">
          {ideaText && (
            <div className="cabinet-pop-idea" title={ideaText}>
              <span className="cabinet-pop-label">议题</span>
              <span className="cabinet-pop-idea-text">{ideaText}</span>
            </div>
          )}
          {panel.usage && (
            <div className="cabinet-pop-row">
              <span className="cabinet-pop-label">调用统计</span>
              <span className="cabinet-pop-value">{formatPanelUsage(panel.usage)}</span>
            </div>
          )}

          {panel.error && (
            <div className="cabinet-pop-error" title={panel.error}>
              {friendlyPanelError(panel.error)}
            </div>
          )}
          {actionError && <div className="cabinet-pop-error">{actionError}</div>}

          {failures.length > 0 && (
            <div className="cabinet-pop-section">
              <div className="cabinet-pop-section-title">阁员异常</div>
              {failures.map((failure) => (
                <div key={failure.taskId} className="cabinet-pop-item">
                  <span className="cabinet-pop-item-text is-error">
                    {failure.name}：{failure.error}
                  </span>
                  {panel.status === 'debating' && (
                    <button
                      type="button"
                      className="btn tiny ghost"
                      disabled={queuedRerunIds.has(failure.agentId)}
                      onClick={() => void rerun(failure.agentId)}
                    >
                      {queuedRerunIds.has(failure.agentId) ? '已排队' : '重跑'}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {activeOps.length > 0 && (
            <div className="cabinet-pop-section">
              <div className="cabinet-pop-section-title">待生效操作</div>
              {activeOps.map((op) => (
                <div key={op.id} className="cabinet-pop-item">
                  {editing?.id === op.id ? (
                    <div className="cabinet-pop-edit">
                      <input
                        value={editing.text}
                        onChange={(event) => setEditing({ ...editing, text: event.target.value })}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') void saveEdit();
                          if (event.key === 'Escape') setEditing(null);
                        }}
                        maxLength={2_000}
                        autoFocus
                      />
                      <button
                        type="button"
                        className="btn tiny soft"
                        disabled={!editing.text.trim()}
                        onClick={() => void saveEdit()}
                      >
                        保存
                      </button>
                      <button
                        type="button"
                        className="btn tiny ghost"
                        onClick={() => setEditing(null)}
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <>
                      <span className="cabinet-pop-item-text">{describeOp(op, names)}</span>
                      {op.kind === 'note' && (
                        <button
                          type="button"
                          className="btn tiny ghost"
                          onClick={() => setEditing({ id: op.id, text: op.text })}
                        >
                          编辑
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn tiny ghost"
                        onClick={() => void withdraw(op.id)}
                      >
                        撤回
                      </button>
                    </>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
