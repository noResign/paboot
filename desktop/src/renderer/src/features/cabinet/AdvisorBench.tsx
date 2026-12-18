import { useEffect, useState } from 'react';
import { api } from '../../ipc/client';
import { Icon } from '../../ui/Icon';
import { runtimeIdentity } from '../../../../shared/runtime-identity';
import type { AdvisorTemplateDto, AgentDto } from '../../../../shared/contract';

interface Props {
  workspaceId: string;
}

interface Draft {
  name: string;
  summary: string;
  instructions: string;
  model: string | null;
  runtime: string;
}

function draftFrom(template: AdvisorTemplateDto): Draft {
  return {
    name: template.name,
    summary: template.summary,
    instructions: template.instructions,
    model: template.model,
    runtime: template.runtime ?? 'builtin',
  };
}

function runtimeLabel(runtime: string | null): string {
  return runtime ? runtimeIdentity(runtime).displayName : '内置';
}

function errorMessage(data: unknown, status: number): string {
  if (data && typeof data === 'object') {
    const record = data as { error?: unknown; message?: unknown; code?: unknown };
    if (record.code === 'advisor_name_exists') return '这个名字已经被其他阁员使用';
    if (typeof record.error === 'string' && record.error) return record.error;
    if (typeof record.message === 'string' && record.message) return record.message;
  }
  return `请求失败（HTTP ${status}）`;
}

/** Workspace advisor bench: list on the left, editable definition on the right. */
export function AdvisorBench({ workspaceId }: Props) {
  const [templates, setTemplates] = useState<AdvisorTemplateDto[]>([]);
  const [runtimes, setRuntimes] = useState<AgentDto[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [creating, setCreating] = useState(false);
  /** Template to return to when the new-advisor draft is cancelled. */
  const [returnToId, setReturnToId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setLoading(true);
    void Promise.all([api.advisors(workspaceId), api.agents()]).then(
      ([advisorsRes, agentsRes]) => {
        if (!live) return;
        setLoading(false);
        if (!advisorsRes.ok) {
          setError(errorMessage(advisorsRes.data, advisorsRes.status));
          return;
        }
        setError(null);
        setTemplates(advisorsRes.data.advisors);
        if (agentsRes.ok) setRuntimes(agentsRes.data.agents);
        const first = advisorsRes.data.advisors[0] ?? null;
        setCreating(false);
        setDirty(false);
        setSelectedId(first?.id ?? null);
        setDraft(first ? draftFrom(first) : null);
      },
    );
    return () => {
      live = false;
    };
  }, [workspaceId]);

  const selected = templates.find((template) => template.id === selectedId) ?? null;
  const canDiscard = (): boolean =>
    !dirty || window.confirm('当前修改尚未保存，继续会丢弃，确定吗？');

  function select(template: AdvisorTemplateDto): void {
    if (!canDiscard()) return;
    setCreating(false);
    setSelectedId(template.id);
    setDraft(draftFrom(template));
    setDirty(false);
    setError(null);
  }

  function startNew(): void {
    if (!canDiscard()) return;
    setCreating(true);
    setReturnToId(selectedId);
    setSelectedId(null);
    setDraft({ name: '', summary: '', instructions: '', model: null, runtime: 'builtin' });
    setDirty(false);
    setError(null);
  }

  function cancelCreate(): void {
    if (dirty && !window.confirm('这张新阁员还没保存，取消会丢弃，确定吗？')) return;
    setCreating(false);
    const back = templates.find((template) => template.id === returnToId) ?? templates[0] ?? null;
    setSelectedId(back?.id ?? null);
    setDraft(back ? draftFrom(back) : null);
    setDirty(false);
    setError(null);
  }

  function update(patch: Partial<Draft>): void {
    setDraft((current) => (current ? { ...current, ...patch } : current));
    setDirty(true);
  }

  async function save(): Promise<void> {
    if (!draft) return;
    const name = draft.name.trim();
    const instructions = draft.instructions.trim();
    if (!name || !instructions) {
      setError('名字和系统提示词不能为空');
      return;
    }
    setSaving(true);
    setError(null);
    const body = {
      name,
      summary: draft.summary.trim(),
      instructions,
      model: draft.model,
      runtime: draft.runtime === 'builtin' ? null : draft.runtime,
    };
    const res =
      creating || !selectedId
        ? await api.saveAdvisor(workspaceId, body)
        : await api.updateAdvisor(workspaceId, selectedId, body);
    setSaving(false);
    if (!res.ok) {
      setError(errorMessage(res.data, res.status));
      return;
    }
    const advisor = res.data.advisor;
    if (!advisor) {
      setError('保存失败');
      return;
    }
    setTemplates((current) => [
      advisor,
      ...current.filter(
        (template) => template.id !== advisor.id && template.name !== advisor.name,
      ),
    ]);
    setCreating(false);
    setSelectedId(advisor.id);
    setDraft(draftFrom(advisor));
    setDirty(false);
  }

  async function remove(): Promise<void> {
    if (creating) {
      cancelCreate();
      return;
    }
    if (!selected) return;
    if (!window.confirm(`删除阁员「${selected.name}」的模板？历史会议不受影响。`)) return;
    setError(null);
    const res = await api.deleteAdvisor(workspaceId, selected.id);
    if (!res.ok) {
      setError(errorMessage(res.data, res.status));
      return;
    }
    const remaining = templates.filter((template) => template.id !== selected.id);
    const first = remaining[0] ?? null;
    setTemplates(remaining);
    setSelectedId(first?.id ?? null);
    setDraft(first ? draftFrom(first) : null);
    setDirty(false);
  }

  return (
    <div className="cabinet-bench">
      <aside className="cabinet-bench-list">
        <div className="cabinet-bench-head">
          <span>阁员模板</span>
          <button className="btn tiny soft" onClick={startNew}>
            <Icon name="plus" size={13} />
            新建
          </button>
        </div>
        {loading ? (
          <div className="cabinet-empty">正在加载…</div>
        ) : templates.length === 0 ? (
          <div className="cabinet-empty">还没有保存的阁员</div>
        ) : (
          templates.map((template) => (
            <button
              key={template.id}
              type="button"
              className={`cabinet-bench-item${template.id === selectedId ? ' active' : ''}`}
              onClick={() => select(template)}
            >
              <span className="cabinet-bench-item-name">{template.name}</span>
              <span className="cabinet-bench-item-meta">
                {template.summary || runtimeLabel(template.runtime)}
              </span>
            </button>
          ))
        )}
      </aside>

      <section className="cabinet-bench-detail">
        {draft ? (
          <>
            <div className="cabinet-bench-detail-head">
              <h2>{creating ? '新建阁员' : draft.name || '阁员详情'}</h2>
              <div className="cabinet-bench-actions">
                {creating ? (
                  <button className="btn ghost" onClick={cancelCreate}>
                    取消
                  </button>
                ) : (
                  <button className="btn ghost danger" onClick={() => void remove()}>
                    删除
                  </button>
                )}
                <button
                  className="btn primary"
                  disabled={saving || !draft.name.trim() || !draft.instructions.trim()}
                  onClick={() => void save()}
                >
                  {saving ? '保存中…' : creating ? '创建' : '保存修改'}
                </button>
              </div>
            </div>

            {error && <div className="cabinet-error">{error}</div>}

            <div className="cabinet-bench-fields">
              <label>
                名字
                <input
                  value={draft.name}
                  maxLength={40}
                  onChange={(event) => update({ name: event.target.value })}
                  placeholder="例如：架构"
                />
              </label>
              <label>
                一句话视角
                <input
                  value={draft.summary}
                  maxLength={40}
                  onChange={(event) => update({ summary: event.target.value })}
                  placeholder="例如：模块落点与跨端影响"
                />
              </label>
              <label>
                运行时
                <select
                  value={draft.runtime}
                  onChange={(event) => update({ runtime: event.target.value })}
                >
                  <option value="builtin">内置（builtin）</option>
                  {runtimes
                    .filter((runtime) => runtime.id !== 'builtin')
                    // Only installed runtimes, but never hide the current value.
                    .filter((runtime) => runtime.available || runtime.id === draft.runtime)
                    .map((runtime) => (
                      <option key={runtime.id} value={runtime.id} disabled={!runtime.available}>
                        {runtimeIdentity(runtime.id).displayName}
                        {runtime.available ? '' : '（不可用）'}
                      </option>
                    ))}
                </select>
              </label>
              <label className="wide">
                系统提示词
                <textarea
                  rows={12}
                  value={draft.instructions}
                  onChange={(event) => update({ instructions: event.target.value })}
                  placeholder="角色 / 关注面 / 必须回答的问题 / 输出契约 / 禁止事项"
                />
              </label>
            </div>

            {draft.runtime !== 'builtin' && (
              <div className="hint">外部 runtime 的只读是建议性的；会议中可能弹出审批卡。</div>
            )}
            {selected?.sourceAgentId && (
              <div className="hint">来源：工作区 Bot。改名不会断开关联。</div>
            )}
            {dirty && <div className="hint">有未保存的修改。</div>}
          </>
        ) : (
          <div className="cabinet-empty">
            选择左侧阁员查看/编辑，或者点「新建」添加一位。
          </div>
        )}
      </section>
    </div>
  );
}
