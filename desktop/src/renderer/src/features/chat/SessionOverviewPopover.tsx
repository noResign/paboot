import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../ipc/client';
import { Icon } from '../../ui/Icon';
import { subscribeOverviewUpdated } from '../../store/sessionBus';
import { apiErrorOf, friendlyMessage } from '../../../../shared/errors';
import type { DaemonResponse } from '../../../../shared/ipc';
import type { SessionOverviewItemDto } from '../../../../shared/contract';

const MAX_ITEM_CHARS = 160;
const CHAR_WARN_THRESHOLD = 120;

function formatFailure(res: DaemonResponse<unknown>, fallback: string): string {
  if (res.ok) return fallback;
  const err = apiErrorOf(res.data);
  return friendlyMessage(err.apiCode, res.status, err.message, fallback);
}

interface Props {
  sessionId: string;
  /** True for read-only guest watch views where editing is disabled. */
  readOnlyView?: boolean;
  /** True when the session permission mode is `readOnly` or it's a cabinet meeting. */
  aiOrganizeDisabled?: boolean;
  /** True while the session has active runs in flight. */
  busy?: boolean;
  /** Called after launching an organize turn so the room stream attaches immediately. */
  onOrganized?: () => void;
  onNotify?: (message: string) => void;
}

export function SessionOverviewPopover({
  sessionId,
  readOnlyView = false,
  aiOrganizeDisabled = false,
  busy = false,
  onOrganized,
  onNotify,
}: Props) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<SessionOverviewItemDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [organizing, setOrganizing] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const editTextareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = editTextareaRef.current;
    if (!editingId || !el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [editingId, editingText]);

  useEffect(() => {
    const el = editTextareaRef.current;
    if (!editingId || !el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [editingId]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.sessionOverview(sessionId);
      if (res.ok) {
        setItems(res.data.items);
        setError(null);
      } else if (open) {
        setError(formatFailure(res, '加载会话概览失败'));
      }
    } finally {
      setLoading(false);
    }
  }, [sessionId, open]);

  useEffect(() => {
    setItems([]);
    setEditingId(null);
    setDraft('');
    setError(null);
    let cancelled = false;
    void api.sessionOverview(sessionId).then((res) => {
      if (!cancelled && res.ok) setItems(res.data.items);
    });
    const unsubscribe = subscribeOverviewUpdated((sid, nextItems) => {
      if (sid === sessionId) setItems(nextItems);
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [sessionId]);

  useEffect(() => {
    if (!open) return;
    void load();
  }, [open, load]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent): void => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
        setEditingId(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        if (editingId) {
          setEditingId(null);
        } else {
          setOpen(false);
        }
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, editingId]);

  async function handleAdd(): Promise<void> {
    const content = draft.trim();
    if (!content || saving) return;
    setSaving(true);
    setError(null);
    try {
      const res = await api.addSessionOverviewItem(sessionId, content);
      if (res.ok) {
        setItems(res.data.items);
        setDraft('');
      } else {
        setError(formatFailure(res, '添加概览条目失败'));
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveEdit(itemId: string): Promise<void> {
    const content = editingText.trim();
    if (!content || saving) {
      setEditingId(null);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await api.updateSessionOverviewItem(sessionId, itemId, content);
      if (res.ok) {
        setItems(res.data.items);
        setEditingId(null);
      } else {
        setError(formatFailure(res, '保存修改失败'));
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(itemId: string): Promise<void> {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const res = await api.deleteSessionOverviewItem(sessionId, itemId);
      if (res.ok) {
        setItems(res.data.items);
        if (editingId === itemId) setEditingId(null);
      } else {
        setError(formatFailure(res, '删除条目失败'));
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleOrganize(): Promise<void> {
    if (organizing || busy || aiOrganizeDisabled) return;
    setOrganizing(true);
    setError(null);
    try {
      const res = await api.organizeSessionOverview(sessionId);
      if (res.ok) {
        onOrganized?.();
        onNotify?.('已让当前会话 Bot 整理概览');
      } else {
        setError(formatFailure(res, '触发一键整理失败'));
      }
    } finally {
      setOrganizing(false);
    }
  }

  const organizeDisabledReason = busy
    ? '当前会话正在回复中，请稍后再整理'
    : aiOrganizeDisabled
      ? '只读或内阁会话不支持由 AI 自动整理'
      : '让当前会话 Bot 合并与精简概览';
  const canSubmitDraft = !saving && draft.trim().length > 0;

  return (
    <div className="overview-popover-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`overview-trigger${open ? ' is-open' : ''}`}
        title="会话概览：记录本会话的关键进展与结论"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((prev) => !prev)}
      >
        <Icon name="layers" size={14} />
        <span>概览</span>
      </button>

      {open && (
        <div className="overview-popover" role="dialog" aria-label="会话概览">
          <div className="overview-popover-head">
            <div className="overview-popover-title">
              <span>会话概览</span>
            </div>
            {!readOnlyView && (
              <button
                type="button"
                className="overview-organize-btn"
                disabled={organizing || busy || aiOrganizeDisabled}
                title={organizeDisabledReason}
                onClick={() => void handleOrganize()}
              >
                <Icon name="zap" size={12} />
                <span>{organizing ? '整理中…' : '一键整理'}</span>
              </button>
            )}
          </div>

          {error && (
            <div className="overview-popover-error">
              <span>{error}</span>
              <button
                type="button"
                className="overview-icon-btn"
                aria-label="关闭错误"
                onClick={() => setError(null)}
              >
                <Icon name="x" size={12} />
              </button>
            </div>
          )}

          <div className="overview-popover-body">
            {loading && items.length === 0 ? (
              <div className="overview-empty">
                <p className="overview-empty-sub">正在加载概览…</p>
              </div>
            ) : items.length === 0 ? (
              <div className="overview-empty">
                <span className="overview-empty-icon" aria-hidden="true">
                  <Icon name="layers" size={16} />
                </span>
                <p className="overview-empty-title">暂无会话概览</p>
                <p className="overview-empty-sub">
                  AI 会在关键进展时自动提炼，你也可以在下方随时记一笔
                </p>
              </div>
            ) : (
              <ul className="overview-list">
                {items.map((item) => {
                  const isEditing = editingId === item.id;
                  const isUser = item.source === 'user';
                  return (
                    <li key={item.id} className={`overview-item${isEditing ? ' is-editing' : ''}`}>
                      <span
                        className={`overview-source-dot ${isUser ? 'is-user' : 'is-ai'}`}
                        title={isUser ? '手动添加（AI 不会修改或删除）' : 'AI 提炼'}
                      />
                      {isEditing ? (
                        <div className="overview-edit-wrap">
                          <textarea
                            ref={editTextareaRef}
                            className="overview-edit-textarea"
                            rows={2}
                            maxLength={MAX_ITEM_CHARS}
                            value={editingText}
                            disabled={saving}
                            onChange={(e) => setEditingText(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && !e.shiftKey) {
                                e.preventDefault();
                                void handleSaveEdit(item.id);
                              }
                              if (e.key === 'Escape') {
                                e.preventDefault();
                                setEditingId(null);
                              }
                            }}
                          />
                          <div className="overview-edit-bar">
                            <span className="overview-edit-hint">
                              Enter 保存 · Esc 取消
                            </span>
                            <div className="overview-edit-btns">
                              <button
                                type="button"
                                className="overview-edit-action"
                                disabled={saving}
                                onClick={() => setEditingId(null)}
                              >
                                取消
                              </button>
                              <button
                                type="button"
                                className="overview-edit-action primary"
                                disabled={saving || !editingText.trim()}
                                onClick={() => void handleSaveEdit(item.id)}
                              >
                                保存
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <span
                          className="overview-item-text"
                          onDoubleClick={() => {
                            if (readOnlyView) return;
                            setEditingId(item.id);
                            setEditingText(item.content);
                          }}
                        >
                          {item.content}
                        </span>
                      )}
                      {!readOnlyView && !isEditing && (
                        <div className="overview-item-actions">
                          <button
                            type="button"
                            className="overview-icon-btn"
                            title="编辑"
                            aria-label="编辑条目"
                            onClick={() => {
                              setEditingId(item.id);
                              setEditingText(item.content);
                            }}
                          >
                            <Icon name="pencil" size={12} />
                          </button>
                          <button
                            type="button"
                            className="overview-icon-btn danger"
                            title="删除"
                            aria-label="删除条目"
                            onClick={() => void handleDelete(item.id)}
                          >
                            <Icon name="trash" size={12} />
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {!readOnlyView && (
            <form
              className="overview-popover-foot"
              onSubmit={(e) => {
                e.preventDefault();
                void handleAdd();
              }}
            >
              <div className="overview-composer">
                <input
                  className="overview-add-input"
                  type="text"
                  maxLength={MAX_ITEM_CHARS}
                  placeholder="补充一句话概览，回车添加…"
                  value={draft}
                  disabled={saving}
                  onChange={(e) => setDraft(e.target.value)}
                />
                {draft.length >= CHAR_WARN_THRESHOLD && (
                  <span className="overview-char-count">
                    {draft.length}/{MAX_ITEM_CHARS}
                  </span>
                )}
                <button
                  type="submit"
                  className={`overview-add-btn${canSubmitDraft ? ' is-ready' : ''}`}
                  disabled={!canSubmitDraft}
                  title="添加条目 (Enter)"
                  aria-label="添加条目"
                >
                  <Icon name="arrow-up" size={13} />
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
