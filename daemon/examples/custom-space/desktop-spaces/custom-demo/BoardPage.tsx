import { useCallback, useEffect, useState } from 'react';
import { api } from '../../ipc/client';
import type { ShellModuleContext } from '../../features/shell/moduleRegistry';
import {
  createBoardItem,
  listBoardItems,
  updateBoardItem,
  type CustomBoardItem,
} from './api';

const STATUS_LABEL: Record<CustomBoardItem['status'], string> = {
  open: '待开始',
  in_progress: '进行中',
  done: '已完成',
};

const NEXT_STATUS: Record<CustomBoardItem['status'], CustomBoardItem['status']> = {
  open: 'in_progress',
  in_progress: 'done',
  done: 'open',
};

export function BoardPage({ ctx }: { ctx: ShellModuleContext }) {
  const workspaceId = ctx.currentWorkspaceId;
  const [items, setItems] = useState<CustomBoardItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!workspaceId) return;
    setLoading(true);
    setError(null);
    const res = await listBoardItems(workspaceId, ctx.connectionId);
    setLoading(false);
    if (!res.ok) {
      setError('未能加载示例接口（请确认已将 custom-demo 目录放入 ~/.paboot/custom-spaces/ 并重启 daemon）');
      return;
    }
    setItems(res.data.items);
  }, [workspaceId, ctx.connectionId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleCreate(): Promise<void> {
    if (!workspaceId || !title.trim() || busy) return;
    setBusy(true);
    setError(null);
    const res = await createBoardItem(
      workspaceId,
      { title: title.trim(), summary: summary.trim() },
      ctx.connectionId,
    );
    setBusy(false);
    if (!res.ok) {
      setError('新建条目失败');
      return;
    }
    setTitle('');
    setSummary('');
    await load();
  }

  async function handleCycleStatus(item: CustomBoardItem): Promise<void> {
    if (!workspaceId || busy) return;
    setBusy(true);
    const res = await updateBoardItem(
      workspaceId,
      item.id,
      { status: NEXT_STATUS[item.status] },
      ctx.connectionId,
    );
    setBusy(false);
    if (res.ok) await load();
  }

  async function handleAnalyzeWithBot(item: CustomBoardItem): Promise<void> {
    if (!workspaceId) return;
    let agentId: string | undefined;
    const agentsRes = await api.workspaceAgents(workspaceId);
    if (agentsRes.ok) {
      agentId = agentsRes.data.agents.find(
        (agent) =>
          agent.enabled &&
          (agent.templateBotKey === 'custom-demo:planner' || agent.templateBotKey === 'planner'),
      )?.id;
    }
    await ctx.startSession({
      ...(agentId ? { agentId } : {}),
      title: `${item.id} ${item.title}`,
      prompt: `请先调用 custom_board 读取条目 ${item.id}「${item.title}」，再结合工作区内容给出拆解方案与执行清单。`,
    });
  }

  return (
    <div className="settings-page">
      <div className="settings-content">
        <section className="settings-section">
          <div className="section-head">
            <h3>自定义空间看板（示例页面）</h3>
            <span className="hint" style={{ margin: 0 }}>
              {ctx.currentWorkspace?.name ?? ''}
            </span>
          </div>

          <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
            <input
              style={{ flex: 1 }}
              value={title}
              placeholder="输入新条目标题…"
              disabled={busy}
              onChange={(event) => setTitle(event.target.value)}
            />
            <input
              style={{ flex: 1.5 }}
              value={summary}
              placeholder="一句话说明（可选）"
              disabled={busy}
              onChange={(event) => setSummary(event.target.value)}
            />
            <button
              type="button"
              className="btn primary"
              disabled={busy || !title.trim()}
              onClick={() => void handleCreate()}
            >
              新建条目
            </button>
          </div>

          {error && <div className="error-text">{error}</div>}
          {loading ? (
            <div className="hint">加载中…</div>
          ) : (
            <div className="provider-list">
              {items.map((item) => (
                <div className="provider-card" key={item.id}>
                  <div className="provider-head">
                    <div className="provider-title">
                      <span className="badge subtle mono">{item.id}</span>
                      <b>{item.title}</b>
                      <span className="badge subtle">{item.tag}</span>
                      <span className="badge subtle">{STATUS_LABEL[item.status]}</span>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="btn tiny ghost"
                        disabled={busy}
                        onClick={() => void handleCycleStatus(item)}
                      >
                        切换状态
                      </button>
                      <button
                        type="button"
                        className="btn tiny primary"
                        disabled={busy}
                        onClick={() => void handleAnalyzeWithBot(item)}
                      >
                        交给 AI 处理
                      </button>
                    </div>
                  </div>
                  {item.summary && <div className="provider-meta">{item.summary}</div>}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
