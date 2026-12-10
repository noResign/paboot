import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../../ipc/client';
import { Icon } from '../../ui/Icon';
import { formatPanelUsage } from '../../../../shared/format';
import type { PanelDto, PanelOpDto } from '../../../../shared/contract';

const RUNNING: ReadonlySet<PanelDto['status']> = new Set([
  'scouting',
  'debating',
  'synthesizing',
]);

/** Mirrors the daemon's user-triggered round cap. */
const MAX_USER_ROUNDS = 5;

function statusLabel(panel: PanelDto): string {
  switch (panel.status) {
    case 'pending':
      return '待开始';
    case 'scouting':
      return '勘察中';
    case 'debating':
      return panel.phase === 'diverge' ? '第 1 轮 · 独立提案' : `第 ${panel.round} 轮 · 互评`;
    case 'synthesizing':
      return '首辅收敛中';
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
  /** Open the plan the meeting produced, without leaving the conversation. */
  onOpenPlan?(planId: string): void;
}

/** Thin meeting bar shown above the normal conversation composer. */
export function CabinetStatusStrip({ panel, onOpenPlan }: Props) {
  const [ops, setOps] = useState<PanelOpDto[]>([]);
  const [note, setNote] = useState('');
  const [noteTarget, setNoteTarget] = useState('');
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = RUNNING.has(panel.status);
  const canStop = running || panel.status === 'pending';
  // Synthesis is the last phase; notes queued now would never be read.
  const canNote = panel.status === 'scouting' || panel.status === 'debating';
  const canConverge = panel.status === 'debating';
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

  const refreshOps = useCallback(async (): Promise<void> => {
    const res = await api.panelOps(panel.id);
    if (res.ok) setOps(res.data.ops);
  }, [panel.id]);

  useEffect(() => {
    void refreshOps();
  }, [refreshOps, panel.updatedAt]);

  function flash(message: string): void {
    setNotice(message);
    window.setTimeout(() => setNotice(null), 2_000);
  }

  async function stop(): Promise<void> {
    setError(null);
    const res = await api.cancelPanel(panel.id);
    if (!res.ok) setError('停止失败');
  }

  async function sendNote(): Promise<void> {
    const text = note.trim();
    if (!text) return;
    setError(null);
    const res = await api.panelNotes(panel.id, text, noteTarget || null);
    if (!res.ok) {
      setError('补充失败');
      return;
    }
    setNote('');
    setNoteTarget('');
    await refreshOps();
    flash('已加入下一轮');
  }

  async function saveEdit(): Promise<void> {
    if (!editing) return;
    const text = editing.text.trim();
    if (!text) return;
    setError(null);
    const res = await api.updatePanelOp(panel.id, editing.id, { text });
    if (!res.ok) {
      setError('保存失败');
      return;
    }
    setEditing(null);
    await refreshOps();
  }

  async function withdraw(opId: string): Promise<void> {
    setError(null);
    const res = await api.deletePanelOp(panel.id, opId);
    if (!res.ok) {
      setError('撤回失败');
      return;
    }
    if (editing?.id === opId) setEditing(null);
    await refreshOps();
  }

  async function converge(): Promise<void> {
    setError(null);
    const res = await api.convergePanel(panel.id);
    if (!res.ok) {
      setError('操作失败');
      return;
    }
    await refreshOps();
    flash('本轮结束后进入收敛');
  }

  async function extend(): Promise<void> {
    setError(null);
    const res = await api.extendPanel(panel.id);
    if (!res.ok) {
      setError(res.status === 409 ? '已达到轮次上限' : '操作失败');
      return;
    }
    await refreshOps();
    flash('已安排再议一轮');
  }

  async function rerun(agentId: string): Promise<void> {
    setError(null);
    const res = await api.rerunAdvisor(panel.id, agentId);
    if (!res.ok) {
      setError('操作失败');
      return;
    }
    await refreshOps();
    flash('将在收敛前重跑');
  }

  return (
    <div className={`cabinet-strip ${panel.status}`}>
      <div className="cabinet-strip-main">
        <span className="cabinet-strip-icon">
          <Icon name="cabinet" size={14} />
        </span>
        <span className="cabinet-strip-title" title={panel.title}>
          {panel.title || '内阁会议'}
        </span>
        <span className="cabinet-strip-status">{statusLabel(panel)}</span>
        {panel.round > 0 && (panel.status === 'debating' || panel.status === 'synthesizing') && (
          <span className="cabinet-strip-round">
            第 {panel.round}/{panel.maxRounds} 轮
          </span>
        )}
        {panel.usage && (
          <span className="cabinet-strip-usage" title="本次会议的模型调用统计">
            {formatPanelUsage(panel.usage)}
          </span>
        )}
        {panel.status === 'pending' && (
          <span className="cabinet-strip-plan">
            在输入框发送第一条消息开始会议，内容会作为补充要求
          </span>
        )}
        {canConverge && (
          <button
            className="btn tiny soft"
            disabled={hasConverge}
            title="当前轮跑完后直接进入收敛"
            onClick={() => void converge()}
          >
            {hasConverge ? '已安排收敛' : '提前收敛'}
          </button>
        )}
        {canNote && pendingExtends + panel.maxRounds < MAX_USER_ROUNDS && (
          <button className="btn tiny soft" onClick={() => void extend()}>
            再议一轮
          </button>
        )}
        {canStop && (
          <button className="btn tiny danger" onClick={() => void stop()}>
            {running ? '停止' : '取消'}
          </button>
        )}
        {panel.status === 'done' && (
          <span className="cabinet-strip-plan">
            {panel.planDocId ? (
              <button
                type="button"
                className="btn tiny soft"
                onClick={() => onOpenPlan?.(panel.planDocId!)}
              >
                查看方案
              </button>
            ) : (
              '未生成方案'
            )}
          </span>
        )}
        {panel.status === 'failed' && panel.error && (
          <span className="cabinet-strip-error">{panel.error}</span>
        )}
        {notice && <span className="cabinet-strip-notice">{notice}</span>}
        {error && <span className="cabinet-strip-error">{error}</span>}
      </div>

      {failures.length > 0 && (
        <div className="cabinet-strip-failures">
          {failures.map((failure) => (
            <span key={failure.taskId} className="cabinet-strip-failure">
              {failure.name}：{failure.error}
              {panel.status === 'debating' && (
                <button
                  className="btn tiny ghost"
                  disabled={queuedRerunIds.has(failure.agentId)}
                  onClick={() => void rerun(failure.agentId)}
                >
                  {queuedRerunIds.has(failure.agentId) ? '已排队重跑' : '重跑'}
                </button>
              )}
            </span>
          ))}
        </div>
      )}

      {canNote && ops.length > 0 && (
        <div className="cabinet-strip-ops">
          {ops.map((op) => (
            <div key={op.id} className="cabinet-strip-op">
              <span className="cabinet-strip-op-text">{describeOp(op, names)}</span>
              {op.kind === 'note' && (
                <button
                  className="btn tiny ghost"
                  onClick={() => setEditing({ id: op.id, text: op.text })}
                >
                  编辑
                </button>
              )}
              <button className="btn tiny ghost" onClick={() => void withdraw(op.id)}>
                撤回
              </button>
            </div>
          ))}
        </div>
      )}

      {canNote && editing && (
        <div className="cabinet-strip-note">
          <input
            value={editing.text}
            onChange={(event) => setEditing({ ...editing, text: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void saveEdit();
              if (event.key === 'Escape') setEditing(null);
            }}
            maxLength={2_000}
          />
          <button className="btn tiny soft" disabled={!editing.text.trim()} onClick={() => void saveEdit()}>
            保存
          </button>
          <button className="btn tiny ghost" onClick={() => setEditing(null)}>
            取消
          </button>
        </div>
      )}

      {canNote && !editing && (
        <div className="cabinet-strip-note">
          <select
            className="cabinet-strip-target"
            value={noteTarget}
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
          <input
            value={note}
            onChange={(event) => setNote(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void sendNote();
            }}
            placeholder="给下一轮补充一句（可选，不会打断当前轮）"
            maxLength={2_000}
          />
          <button className="btn tiny soft" disabled={!note.trim()} onClick={() => void sendNote()}>
            补充
          </button>
        </div>
      )}
    </div>
  );
}
