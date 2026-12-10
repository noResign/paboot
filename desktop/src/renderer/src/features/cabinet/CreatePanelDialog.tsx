import { useEffect, useState } from 'react';
import { api } from '../../ipc/client';
import { Icon } from '../../ui/Icon';
import { runtimeIdentity } from '../../../../shared/runtime-identity';
import type {
  AdvisorDraftDto,
  AdvisorTemplateDto,
  AgentDto,
} from '../../../../shared/contract';

interface Props {
  workspaceId: string;
  workspaceName: string | null;
  /** `/cabinet` pre-fills the idea from the current conversation. */
  initialIdea?: string;
  /** Origin chat; its recent turns seed the host's scout brief. */
  sourceSessionId?: string | null;
  onClose(): void;
  onCreated(sessionId: string): void;
}

type Preset = 'quick' | 'standard' | 'deep';

const PRESETS: Record<
  Preset,
  { name: string; meta: string; count: number; rounds: number; digest: boolean }
> = {
  quick: { name: '快速', meta: '2 位阁员 · 1 轮 · 不含摘要', count: 2, rounds: 1, digest: false },
  standard: { name: '标准', meta: '3 位阁员 · 2 轮', count: 3, rounds: 2, digest: true },
  deep: { name: '深度', meta: '4 位阁员 · 3 轮', count: 4, rounds: 3, digest: true },
};

function errorMessage(data: unknown, status: number): string {
  if (data && typeof data === 'object') {
    const record = data as { error?: unknown; message?: unknown; code?: unknown };
    if (typeof record.error === 'string' && record.error) return record.error;
    if (typeof record.message === 'string' && record.message) return record.message;
  }
  return `请求失败（HTTP ${status}）`;
}

/** Idea → generated/editable cabinet → start the meeting. */
export function CreatePanelDialog({
  workspaceId,
  workspaceName,
  initialIdea,
  sourceSessionId = null,
  onClose,
  onCreated,
}: Props) {
  const [idea, setIdea] = useState(initialIdea ?? '');
  const [preset, setPreset] = useState<Preset>('standard');
  /** Create the room + roster now, but wait for the first user message. */
  const [manualStart, setManualStart] = useState(false);
  const [advisors, setAdvisors] = useState<AdvisorDraftDto[]>([]);
  const [drafting, setDrafting] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [templates, setTemplates] = useState<AdvisorTemplateDto[]>([]);
  const [runtimes, setRuntimes] = useState<AgentDto[]>([]);
  const [savingName, setSavingName] = useState<string | null>(null);
  const [savedName, setSavedName] = useState<string | null>(null);

  const config = PRESETS[preset];
  const homogeneousRuntime =
    advisors.length >= 2 &&
    new Set(advisors.map((advisor) => advisor.runtime ?? 'builtin')).size === 1;

  useEffect(() => {
    let live = true;
    void Promise.all([api.advisors(workspaceId), api.agents()]).then(
      ([advisorsRes, agentsRes]) => {
        if (!live) return;
        if (advisorsRes.ok) setTemplates(advisorsRes.data.advisors);
        if (agentsRes.ok) setRuntimes(agentsRes.data.agents);
      },
    );
    return () => {
      live = false;
    };
  }, [workspaceId]);

  function addTemplate(template: AdvisorTemplateDto): void {
    setAdvisors((current) => {
      if (current.length >= 5 || current.some((advisor) => advisor.name === template.name)) {
        return current;
      }
      return [
        ...current,
        {
          name: template.name,
          summary: template.summary,
          instructions: template.instructions,
          model: template.model,
          runtime: template.runtime,
        },
      ];
    });
  }

  async function saveAdvisor(index: number): Promise<void> {
    const advisor = advisors[index];
    if (!advisor || !advisor.name.trim() || !advisor.instructions.trim()) return;
    setError(null);
    setSavingName(advisor.name);
    const res = await api.saveAdvisor(workspaceId, {
      name: advisor.name.trim(),
      summary: advisor.summary.trim(),
      instructions: advisor.instructions.trim(),
      model: advisor.model ?? null,
      runtime: advisor.runtime ?? null,
    });
    setSavingName(null);
    if (!res.ok) {
      setError(errorMessage(res.data, res.status));
      return;
    }
    setTemplates((current) => [
      res.data.advisor,
      ...current.filter((item) => item.name !== res.data.advisor.name),
    ]);
    setSavedName(res.data.advisor.name);
    window.setTimeout(() => setSavedName(null), 2_000);
  }

  function updateAdvisor(index: number, patch: Partial<AdvisorDraftDto>): void {
    setAdvisors((current) =>
      current.map((advisor, i) => (i === index ? { ...advisor, ...patch } : advisor)),
    );
  }

  async function generate(): Promise<void> {
    if (!idea.trim()) {
      setError('先写一句想法');
      return;
    }
    if (
      advisors.length > 0 &&
      !window.confirm('重新生成会用新名单覆盖当前班子（包括手动添加和修改），继续？')
    ) {
      return;
    }
    setError(null);
    setDrafting(true);
    const res = await api.draftPanel(workspaceId, {
      idea: idea.trim(),
      count: config.count,
      includeWorkspace: true,
    });
    setDrafting(false);
    if (!res.ok) {
      setError(errorMessage(res.data, res.status));
      return;
    }
    const generated = res.data.advisors.map((advisor) => ({ ...advisor, runtime: 'builtin' }));
    setAdvisors(generated);
    if (generated.length < 2) {
      setError('模型只生成了不到 2 位阁员，请重试或手动添加一位。');
    }
  }

  function addAdvisor(): void {
    if (advisors.length >= 5) return;
    setAdvisors((current) => [
      ...current,
      { name: '', summary: '', instructions: '' },
    ]);
  }

  async function start(): Promise<void> {
    if (!idea.trim()) {
      setError('先写一句想法');
      return;
    }
    if (advisors.length < 2) {
      setError('至少需要 2 位阁员');
      return;
    }
    if (advisors.some((advisor) => !advisor.name.trim() || !advisor.instructions.trim())) {
      setError('每位阁员都需要名字和系统提示词');
      return;
    }
    setError(null);
    setStarting(true);
    const res = await api.createPanel(workspaceId, {
      idea: idea.trim(),
      advisors: advisors.map((advisor) => ({
        name: advisor.name.trim(),
        summary: advisor.summary.trim(),
        instructions: advisor.instructions.trim(),
        model: advisor.model ?? null,
        runtime: advisor.runtime ?? null,
      })),
      maxRounds: config.rounds,
      digest: config.digest,
      autoStart: !manualStart,
      ...(sourceSessionId ? { sourceSessionId } : {}),
    });
    setStarting(false);
    if (!res.ok) {
      setError(errorMessage(res.data, res.status));
      return;
    }
    onCreated(res.data.sessionId);
    onClose();
  }

  return (
    <div className="modal-scrim" onClick={onClose}>
      <div
        className="modal cabinet-create-modal"
        role="dialog"
        aria-modal="true"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          // The shell's global shortcuts listen on window; a dialog is modal.
          event.stopPropagation();
          if (event.key === 'Escape') onClose();
        }}
      >
        <div className="modal-head">
          <span>组阁 · {workspaceName ?? '当前工作区'}</span>
          <button className="btn ghost" title="关闭" onClick={onClose}>
            <Icon name="x" size={15} />
          </button>
        </div>

        <div className="cabinet-create-body">
          <div className="field">
            <label>想法</label>
            <textarea
              rows={4}
              value={idea}
              onChange={(event) => setIdea(event.target.value)}
              placeholder="想解决什么问题？例如：给会话输入框加一个计划选择器……"
            />
            <div className="hint">
              阁员会先勘察这个工作区，再按各自的视角提案、互评，最后由首辅收敛成方案。
            </div>
          </div>

          <div className="field">
            <label>会议规模</label>
            <div className="cabinet-presets" role="radiogroup" aria-label="会议规模">
              {(Object.keys(PRESETS) as Preset[]).map((id) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={preset === id}
                  className={`cabinet-preset${preset === id ? ' active' : ''}`}
                  onClick={() => setPreset(id)}
                >
                  <span className="cabinet-preset-name">{PRESETS[id].name}</span>
                  <span className="cabinet-preset-meta">{PRESETS[id].meta}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <label>开始方式</label>
            <div className="cabinet-start-modes" role="radiogroup" aria-label="开始方式">
              <button
                type="button"
                role="radio"
                aria-checked={!manualStart}
                className={`cabinet-start-mode${!manualStart ? ' active' : ''}`}
                onClick={() => setManualStart(false)}
              >
                <span className="cabinet-start-name">立即开始</span>
                <span className="cabinet-start-meta">创建后马上勘察、提案</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={manualStart}
                className={`cabinet-start-mode${manualStart ? ' active' : ''}`}
                onClick={() => setManualStart(true)}
              >
                <span className="cabinet-start-name">仅生成班子</span>
                <span className="cabinet-start-meta">等你发第一条消息再开始</span>
              </button>
            </div>
            <div className="hint">
              {manualStart
                ? '创建后只建会议群聊与阁员；进入会话发送第一条消息才开始，内容会作为首轮补充要求。'
                : '创建后立即开始：勘察 → 提案 → 互评 → 首辅收敛出方案。'}
            </div>
            <div className="cabinet-create-summary">
              预计：首辅 1 + 阁员 {advisors.length > 0 ? advisors.length : config.count} 位 ·{' '}
              {config.rounds} 轮 · {manualStart ? '等你输入' : '立即开始'}
            </div>
          </div>

          {templates.length > 0 && (
            <div className="cabinet-bench-picker">
              <span className="cabinet-bench-label">从已存班子添加</span>
              <div className="cabinet-bench-chips">
                {templates.map((template) => (
                  <button
                    key={template.id}
                    type="button"
                    className="btn tiny soft"
                    disabled={
                      advisors.length >= 5 ||
                      advisors.some((advisor) => advisor.name === template.name)
                    }
                    onClick={() => addTemplate(template)}
                  >
                    + {template.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="cabinet-create-actions">
            <button
              className="btn primary"
              disabled={drafting || !idea.trim()}
              title={
                advisors.length > 0
                  ? '用 AI 重新生成整份名单，会覆盖当前编辑'
                  : '让 AI 按想法生成整份名单'
              }
              onClick={() => void generate()}
            >
              {drafting ? '正在组阁…' : advisors.length > 0 ? '重新生成（覆盖）' : '生成班子'}
            </button>
            {advisors.length < 5 && (
              <button
                className="btn ghost"
                title="在当前名单末尾加一张空白卡，自己写名字和系统提示词；不会调用模型"
                onClick={addAdvisor}
              >
                <Icon name="plus" size={14} />
                手动添加阁员
              </button>
            )}
          </div>
          <div className="cabinet-create-hint">
            生成 = AI 出整份名单；手动添加 = 在末尾补一张空白卡。生成后请审阅并修改系统提示词。
          </div>

          {advisors.length > 0 && (
            <>
              <div className="cabinet-section-title">班子 · {advisors.length} 位阁员</div>
              {homogeneousRuntime && (
                <div className="hint">
                  阁员目前都使用同一个 runtime，容易趋同；建议至少一位换成不同 runtime（例如
                  builtin + Claude）。
                </div>
              )}
            </>
          )}

          {advisors.length > 0 && (
            <div className="cabinet-advisors">
              {advisors.map((advisor, index) => (
                <div className="cabinet-advisor-card" key={index}>
                  <div className="cabinet-advisor-head">
                    <input
                      value={advisor.name}
                      onChange={(event) => updateAdvisor(index, { name: event.target.value })}
                      placeholder="阁员名字"
                      maxLength={40}
                    />
                    <input
                      value={advisor.summary}
                      onChange={(event) => updateAdvisor(index, { summary: event.target.value })}
                      placeholder="一句话视角"
                      maxLength={40}
                    />
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label="移除阁员"
                      title={
                        advisors.length <= 2
                          ? '移除后会少于 2 位，需要再添加一位才能召开'
                          : '移除这位阁员'
                      }
                      onClick={(event) => {
                        event.stopPropagation();
                        setAdvisors((current) => current.filter((_, i) => i !== index));
                      }}
                    >
                      <Icon name="trash" size={14} />
                    </button>
                  </div>
                  <div className="cabinet-advisor-runtime">
                    <label>运行时</label>
                    <select
                      value={advisor.runtime ?? 'builtin'}
                      onChange={(event) => updateAdvisor(index, { runtime: event.target.value })}
                    >
                      <option value="builtin">内置（builtin）</option>
                      {runtimes
                        .filter((runtime) => runtime.id !== 'builtin')
                        // Only installed runtimes, but never hide the current value.
                        .filter((runtime) => runtime.available || runtime.id === advisor.runtime)
                        .map((runtime) => (
                          <option key={runtime.id} value={runtime.id} disabled={!runtime.available}>
                            {runtimeIdentity(runtime.id).displayName}
                            {runtime.available ? '' : '（不可用）'}
                          </option>
                        ))}
                    </select>
                    {advisor.runtime && advisor.runtime !== 'builtin' && (
                      <span className="hint">
                        外部 runtime 的只读是建议性的；会议中可能弹出审批卡。
                      </span>
                    )}
                  </div>
                  <textarea
                    rows={4}
                    value={advisor.instructions}
                    onChange={(event) => updateAdvisor(index, { instructions: event.target.value })}
                    placeholder="系统提示词：角色 / 关注面 / 必须回答的问题 / 输出契约 / 禁止事项"
                  />
                  <div className="cabinet-advisor-actions">
                    <button
                      type="button"
                      className="btn tiny soft"
                      disabled={
                        savingName === advisor.name ||
                        !advisor.name.trim() ||
                        !advisor.instructions.trim()
                      }
                      onClick={() => void saveAdvisor(index)}
                    >
                      {savingName === advisor.name
                        ? '保存中…'
                        : savedName === advisor.name
                          ? '已保存'
                          : '存为班子'}
                    </button>
                    <span className="hint">保存后可在下次组阁时直接添加。</span>
                  </div>
                </div>
              ))}
            </div>
          )}
          {advisors.length === 1 && (
            <div className="cabinet-create-summary">至少需要 2 位阁员才能召开。</div>
          )}
        </div>

        {error && <div className="cabinet-create-error">{error}</div>}

        <div className="modal-actions">
          <button className="btn ghost" onClick={onClose}>
            取消
          </button>
          <button
            className="btn primary"
            disabled={starting || advisors.length < 2}
            onClick={() => void start()}
          >
            {starting ? '正在召开…' : '召开内阁会议'}
          </button>
        </div>
      </div>
    </div>
  );
}
