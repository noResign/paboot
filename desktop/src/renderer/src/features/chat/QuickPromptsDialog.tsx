import { useEffect, useRef, useState } from 'react';
import { api } from '../../ipc/client';
import { Icon } from '../../ui/Icon';
import { apiErrorOf, friendlyMessage } from '../../../../shared/errors';
import { quickPromptTitle } from './quickPromptDraft';
import type { QuickPromptDto, QuickPromptScopeType } from '../../../../shared/contract';

interface Props {
  scopeType: QuickPromptScopeType;
  scopeId: string;
  scopeName: string;
  prompts: QuickPromptDto[];
  barVisible: boolean;
  onBarVisibleChange(visible: boolean): void;
  onChanged(next: QuickPromptDto[]): void;
  onClose(): void;
}

/**
 * Manage reusable quick prompts scoped to either one Bot (survives clearing
 * context/history) or one ordinary session.
 */
export function QuickPromptsDialog({
  scopeType,
  scopeId,
  scopeName,
  prompts,
  barVisible,
  onBarVisibleChange,
  onChanged,
  onClose,
}: Props) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const [content, setContent] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const contentRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const handler = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [busy, onClose]);

  function startEdit(prompt: QuickPromptDto): void {
    setEditingId(prompt.id);
    setLabel(prompt.label);
    setContent(prompt.content);
    setError(null);
    window.setTimeout(() => contentRef.current?.focus(), 0);
  }

  function resetDraft(): void {
    setEditingId(null);
    setLabel('');
    setContent('');
    setError(null);
  }

  async function save(): Promise<void> {
    const trimmedContent = content.trim();
    if (!trimmedContent || busy) return;
    setBusy(true);
    setError(null);
    if (editingId) {
      const res = await api.updateQuickPrompt(editingId, {
        label: label.trim(),
        content: trimmedContent,
      });
      setBusy(false);
      if (!res.ok) {
        const { apiCode, message } = apiErrorOf(res.data);
        setError(friendlyMessage(apiCode, res.status, message, '更新失败'));
        return;
      }
      onChanged(prompts.map((item) => (item.id === editingId ? res.data.prompt : item)));
      resetDraft();
      return;
    }

    const res = await api.createQuickPrompt({
      scopeType,
      scopeId,
      label: label.trim(),
      content: trimmedContent,
    });
    setBusy(false);
    if (!res.ok) {
      const { apiCode, message } = apiErrorOf(res.data);
      setError(friendlyMessage(apiCode, res.status, message, '添加失败'));
      return;
    }
    onChanged([...prompts, res.data.prompt]);
    resetDraft();
  }

  async function remove(id: string): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(null);
    const res = await api.deleteQuickPrompt(id);
    setBusy(false);
    if (!res.ok) {
      const { apiCode, message } = apiErrorOf(res.data);
      setError(friendlyMessage(apiCode, res.status, message, '删除失败'));
      return;
    }
    onChanged(prompts.filter((item) => item.id !== id));
    if (editingId === id) resetDraft();
  }

  const scopeHint =
    scopeType === 'agent'
      ? `归属于 Bot「${scopeName}」，清空上下文或聊天记录后依然保留`
      : '归属于当前会话，删除会话时会一并清理';

  return (
    <div className="modal-scrim" onClick={() => !busy && onClose()}>
      <div
        className="modal forward-modal quick-prompts-modal"
        role="dialog"
        aria-modal="true"
        aria-label="管理快捷输入"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="forward-head">
          <div className="forward-head-title">
            <span>快捷输入</span>
            <span className="forward-source-tag">{scopeName}</span>
          </div>
          <button
            className="icon-btn"
            title="关闭"
            aria-label="关闭"
            disabled={busy}
            onClick={onClose}
          >
            <Icon name="x" size={15} />
          </button>
        </div>

        <div className="forward-content">
          <section className="forward-section">
            <div className="forward-section-head">
              <label>{editingId ? '编辑快捷输入' : '添加快捷输入'}</label>
              <span>点击胶囊将填入输入框</span>
            </div>
            <div className="forward-composer">
              <input
                className="qp-label-input"
                type="text"
                maxLength={40}
                placeholder="短标题（可选），例如：审阅未提交改动"
                value={label}
                disabled={busy}
                onChange={(event) => setLabel(event.target.value)}
              />
              <textarea
                ref={contentRef}
                className="forward-note-input qp-content-input"
                rows={3}
                maxLength={4000}
                placeholder="输入要复用的提示内容，例如：审阅当前工作区的未提交改动，重点排查 bug、边界问题与遗漏测试。"
                value={content}
                disabled={busy}
                onChange={(event) => setContent(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    void save();
                  }
                }}
              />
              <div className="qp-editor-bar">
                <span className="forward-quote-meta">{scopeHint}</span>
                <div className="qp-editor-actions">
                  {editingId && (
                    <button
                      type="button"
                      className="btn tiny ghost"
                      disabled={busy}
                      onClick={resetDraft}
                    >
                      取消编辑
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn tiny primary"
                    disabled={busy || !content.trim()}
                    onClick={() => void save()}
                  >
                    {editingId ? '保存修改' : '添加'}
                  </button>
                </div>
              </div>
            </div>
          </section>

          {error && <div className="error-text">{error}</div>}

          <section className="forward-section">
            <div className="forward-section-head">
              <label>已保存</label>
              <span>{prompts.length} / 20</span>
            </div>
            {prompts.length === 0 ? (
              <div className="forward-picker">
                <div className="forward-empty">还没有快捷输入，在上方添加一条常用指令吧。</div>
              </div>
            ) : (
              <div className="forward-picker">
                <div className="qp-list">
                  {prompts.map((item) => (
                    <div
                      key={item.id}
                      className={`qp-row${editingId === item.id ? ' is-editing' : ''}`}
                    >
                      <div className="qp-row-main">
                        <div className="qp-row-title">{quickPromptTitle(item)}</div>
                        <div className="qp-row-snippet">{item.content}</div>
                      </div>
                      <div className="qp-row-actions">
                        <button
                          type="button"
                          className="icon-btn"
                          title="编辑"
                          aria-label="编辑"
                          disabled={busy}
                          onClick={() => startEdit(item)}
                        >
                          <Icon name="pencil" size={13} />
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          title="删除"
                          aria-label="删除"
                          disabled={busy}
                          onClick={() => void remove(item.id)}
                        >
                          <Icon name="trash" size={13} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        </div>

        <div className="forward-foot">
          <label className="qp-bar-toggle">
            <input
              type="checkbox"
              checked={barVisible}
              disabled={busy}
              onChange={(event) => onBarVisibleChange(event.target.checked)}
            />
            <span>在输入框上方显示快捷输入栏</span>
          </label>
          <div className="forward-foot-actions">
            <button className="btn" disabled={busy} onClick={onClose}>
              完成
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
