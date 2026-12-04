import { useEffect, useState } from 'react';
import { api } from '../../ipc/client';
import { Icon } from '../../ui/Icon';
import { Markdown } from '../chat/Markdown';
import { planStatusLabel } from './planStatus';
import type { KnowledgeDocDetailDto } from '../../../../shared/contract';

interface Props {
  workspaceId: string;
  planId: string;
  onClose(): void;
}

function errorMessage(data: unknown, status: number): string {
  if (data && typeof data === 'object') {
    const record = data as { error?: unknown; message?: unknown };
    if (typeof record.error === 'string' && record.error) return record.error;
    if (typeof record.message === 'string' && record.message) return record.message;
  }
  return `请求失败（HTTP ${status}）`;
}

/** Quick read of the plan a meeting produced, without leaving the conversation. */
export function PlanViewerDialog({ workspaceId, planId, onClose }: Props) {
  const [document, setDocument] = useState<KnowledgeDocDetailDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setLoading(true);
    void api.knowledgeDoc(workspaceId, planId).then((res) => {
      if (!live) return;
      setLoading(false);
      if (!res.ok) {
        setError(errorMessage(res.data, res.status));
        return;
      }
      setDocument(res.data.document);
    });
    return () => {
      live = false;
    };
  }, [workspaceId, planId]);

  return (
    <div className="modal-scrim" onClick={onClose}>
      <div
        className="modal plan-viewer"
        role="dialog"
        aria-modal="true"
        aria-label="方案预览"
        tabIndex={-1}
        autoFocus
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Escape') onClose();
        }}
      >
        <div className="modal-head">
          <span>{document?.title ?? '方案预览'}</span>
          <button className="btn ghost plan-picker-close" title="关闭" onClick={onClose}>
            <Icon name="x" size={15} />
          </button>
        </div>
        {error && <div className="cabinet-error">{error}</div>}
        <div className="plan-viewer-body">
          {loading ? (
            <div className="hint">正在加载方案…</div>
          ) : document ? (
            <Markdown text={document.body} />
          ) : (
            <div className="hint">没有找到方案正文。</div>
          )}
        </div>
        <div className="plan-viewer-foot">
          <span className="hint">
            {document?.planStatus
              ? `状态：${planStatusLabel(document.planStatus)}。完整管理与编辑在「内阁 → 方案」。`
              : '完整管理与编辑在「内阁 → 方案」。'}
          </span>
          <button className="btn ghost" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
