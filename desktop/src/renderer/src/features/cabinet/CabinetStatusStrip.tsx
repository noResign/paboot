import { useState } from 'react';
import { api } from '../../ipc/client';
import { Icon } from '../../ui/Icon';
import type { PanelDto } from '../../../../shared/contract';

const RUNNING: ReadonlySet<PanelDto['status']> = new Set([
  'scouting',
  'debating',
  'synthesizing',
]);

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

interface Props {
  panel: PanelDto;
  /** Open the plan the meeting produced, without leaving the conversation. */
  onOpenPlan?(planId: string): void;
}

/** Thin meeting bar shown above the normal conversation composer. */
export function CabinetStatusStrip({ panel, onOpenPlan }: Props) {
  const [note, setNote] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = RUNNING.has(panel.status);
  const canStop = running || panel.status === 'pending';
  // Synthesis is the last phase; a note queued now would never be read.
  const canNote = panel.status === 'scouting' || panel.status === 'debating';

  async function stop(): Promise<void> {
    setError(null);
    const res = await api.cancelPanel(panel.id);
    if (!res.ok) setError('停止失败');
  }

  async function sendNote(): Promise<void> {
    const text = note.trim();
    if (!text) return;
    setError(null);
    const res = await api.panelNotes(panel.id, text);
    if (!res.ok) {
      setError('补充失败');
      return;
    }
    setNote('');
    setNotice('已加入下一轮');
    window.setTimeout(() => setNotice(null), 2_000);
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
        {panel.status === 'pending' && (
          <span className="cabinet-strip-plan">
            在输入框发送第一条消息开始会议，内容会作为补充要求
          </span>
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
      {canNote && (
        <div className="cabinet-strip-note">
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
