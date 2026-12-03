import { useEffect, useState } from 'react';
import { api } from '../../ipc/client';
import { Icon } from '../../ui/Icon';
import type { PlanSummaryDto } from '../../../../shared/contract';

interface Props {
  workspaceId: string;
  onPick(plan: PlanSummaryDto): void;
  onClose(): void;
}

const STATUS_LABEL: Record<string, string> = {
  draft: '草稿',
  implementing: '实现中',
  done: '已完成',
  abandoned: '已放弃',
};

function errorMessage(data: unknown, status: number): string {
  if (data && typeof data === 'object') {
    const record = data as { error?: unknown; message?: unknown };
    if (typeof record.error === 'string' && record.error) return record.error;
    if (typeof record.message === 'string' && record.message) return record.message;
  }
  return `请求失败（HTTP ${status}）`;
}

/**
 * Composer `/implement`: pick a workspace plan and attach it to the draft as a
 * reference. It never creates a session or sends anything — the user adds their
 * own words and sends the combined turn in the current conversation.
 */
export function PlanPickerDialog({ workspaceId, onPick, onClose }: Props) {
  const [plans, setPlans] = useState<PlanSummaryDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void api.plans(workspaceId).then((res) => {
      if (!live) return;
      setLoading(false);
      if (!res.ok) {
        setError(errorMessage(res.data, res.status));
        return;
      }
      setPlans(res.data.plans);
    });
    return () => {
      live = false;
    };
  }, [workspaceId]);

  return (
    <div className="modal-scrim" onClick={onClose}>
      <div
        className="modal plan-picker"
        role="dialog"
        aria-modal="true"
        aria-label="选择方案"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Escape') onClose();
        }}
      >
        <div className="modal-head">
          <span>引用方案</span>
          <button className="btn ghost plan-picker-close" title="关闭" onClick={onClose}>
            <Icon name="x" size={15} />
          </button>
        </div>
        {error && <div className="cabinet-error">{error}</div>}
        {loading ? (
          <div className="plan-picker-empty">正在加载方案…</div>
        ) : plans.length === 0 ? (
          <div className="plan-picker-empty">
            这个工作区还没有方案。先去「内阁」开一场会议，收敛后会生成方案。
          </div>
        ) : (
          <div className="plan-picker-list" role="listbox" aria-label="方案">
            {plans.map((plan) => (
              <button
                key={plan.id}
                type="button"
                role="option"
                aria-selected={false}
                className="plan-picker-item"
                onClick={() => onPick(plan)}
              >
                <span className="plan-picker-main">
                  <span className="plan-picker-title">{plan.title}</span>
                  <span className="plan-picker-summary">{plan.summary || '（无摘要）'}</span>
                </span>
                <span className="plan-picker-side">
                  <span className={`cabinet-chip plan-${plan.status}`}>
                    {STATUS_LABEL[plan.status] ?? plan.status}
                  </span>
                  <span className="plan-picker-side-meta">
                    {plan.authority === 'curated' ? '已核验' : '未核验'}
                    {plan.implementationSessionId ? ' · 已有实现会话' : ''}
                  </span>
                </span>
              </button>
            ))}
          </div>
        )}
        <div className="plan-picker-foot">
          <span className="hint">选择后会把方案引用到输入框，可以补充你的要求再发送。</span>
          <button className="btn ghost" onClick={onClose}>
            取消
          </button>
        </div>
      </div>
    </div>
  );
}
