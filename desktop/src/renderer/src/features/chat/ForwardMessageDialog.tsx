import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../ipc/client';
import { Icon } from '../../ui/Icon';
import { RuntimeIcon } from '../../ui/RuntimeIcon';
import { IS_MAC } from '../../ui/platform';
import { apiErrorOf, friendlyMessage } from '../../../../shared/errors';
import { runtimeIdentity } from '../../../../shared/runtime-identity';
import { composeForwardPrompt, forwardTargetCandidates } from './forwardDraft';
import type { SessionDto } from '../../../../shared/contract';

const LAST_TARGET_PREFIX = 'paboot.lastForwardTarget.';

function readLastTarget(workspaceId: string | null): string | null {
  if (!workspaceId) return null;
  try {
    return window.localStorage.getItem(`${LAST_TARGET_PREFIX}${workspaceId}`);
  } catch {
    return null;
  }
}

function writeLastTarget(workspaceId: string | null, sessionId: string): void {
  if (!workspaceId) return;
  try {
    window.localStorage.setItem(`${LAST_TARGET_PREFIX}${workspaceId}`, sessionId);
  } catch {
    // Ignore storage quota / privacy-mode failures.
  }
}

interface Props {
  connectionId: string;
  workspaceId: string | null;
  currentSessionId: string | null;
  sessions: SessionDto[];
  sourceAuthor: string;
  sourceText: string;
  onClose(): void;
  onSent(targetSessionId: string, targetTitle: string, jump: boolean): void;
}

/**
 * Hand off a Bot's conclusion to another session in the same workspace with an
 * optional user lead-in (e.g. "是否存在这些问题：").
 */
export function ForwardMessageDialog({
  connectionId,
  workspaceId,
  currentSessionId,
  sessions,
  sourceAuthor,
  sourceText,
  onClose,
  onSent,
}: Props) {
  const candidates = useMemo(
    () => forwardTargetCandidates(sessions, currentSessionId),
    [sessions, currentSessionId],
  );
  const [query, setQuery] = useState('');
  const [targetId, setTargetId] = useState<string>(() => {
    const remembered = readLastTarget(workspaceId);
    if (remembered && candidates.some((session) => session.id === remembered)) {
      return remembered;
    }
    return candidates[0]?.id ?? '';
  });
  const [note, setNote] = useState('');
  const [body, setBody] = useState(sourceText);
  const [editingBody, setEditingBody] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  const visibleCandidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return candidates;
    return candidates.filter((session) => {
      const title = (session.title ?? '未命名会话').toLowerCase();
      const agent = (
        session.directAgentName ?? runtimeIdentity(session.runtime).displayName
      ).toLowerCase();
      return title.includes(q) || agent.includes(q);
    });
  }, [candidates, query]);

  useEffect(() => {
    if (!targetId || !candidates.some((session) => session.id === targetId)) {
      setTargetId(candidates[0]?.id ?? '');
    }
  }, [candidates, targetId]);

  useEffect(() => {
    noteRef.current?.focus();
  }, []);

  useEffect(() => {
    if (editingBody) bodyRef.current?.focus();
  }, [editingBody]);

  const selectedSession = candidates.find((session) => session.id === targetId) ?? null;
  const prompt = composeForwardPrompt(note, body);
  const canSend = Boolean(selectedSession && prompt && !sending);

  async function submit(jump: boolean): Promise<void> {
    if (!selectedSession || !prompt || inFlightRef.current) return;
    inFlightRef.current = true;
    setSending(true);
    setError(null);
    const commandId =
      globalThis.crypto?.randomUUID?.() ?? `fwd-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
    try {
      const res = await api.sendTurn(
        selectedSession.id,
        prompt,
        [],
        commandId,
        [],
        null,
        connectionId,
        { parseMentions: false },
      );
      if (!res.ok) {
        const { apiCode, message } = apiErrorOf(res.data);
        setError(friendlyMessage(apiCode, res.status, message, '发送失败'));
        return;
      }
      writeLastTarget(workspaceId, selectedSession.id);
      onSent(selectedSession.id, selectedSession.title?.trim() || '未命名会话', jump);
    } finally {
      inFlightRef.current = false;
      setSending(false);
    }
  }

  const keyHandlerRef = useRef<(event: KeyboardEvent) => void>(() => {});
  keyHandlerRef.current = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && !inFlightRef.current) onClose();
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void submit(true);
    }
  };

  useEffect(() => {
    const listener = (event: KeyboardEvent): void => keyHandlerRef.current(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  return (
    <div className="modal-scrim" onClick={() => !sending && onClose()}>
      <div
        className="modal forward-modal"
        role="dialog"
        aria-modal="true"
        aria-label="发送到其他会话"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="forward-head">
          <div className="forward-head-title">
            <span>发送到其他会话</span>
            <span className="forward-source-tag">来自「{sourceAuthor}」</span>
          </div>
          <button className="icon-btn" title="关闭" aria-label="关闭" disabled={sending} onClick={onClose}>
            <Icon name="x" size={15} />
          </button>
        </div>

        <div className="forward-content">
          <section className="forward-section">
            <div className="forward-section-head">
              <label>目标会话</label>
              {candidates.length > 0 && <span>{candidates.length} 个可选</span>}
            </div>
            {candidates.length === 0 ? (
              <div className="forward-empty">当前工作区没有其他会话，请先新建一个会话再发送。</div>
            ) : (
              <div className="forward-picker">
                {candidates.length > 5 && (
                  <div className="forward-search-row">
                    <Icon name="search" size={13} />
                    <input
                      className="forward-search-input"
                      type="text"
                      placeholder="搜索会话标题或 Bot…"
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                    />
                    {query && (
                      <button
                        type="button"
                        className="icon-btn forward-search-clear"
                        aria-label="清空搜索"
                        onClick={() => setQuery('')}
                      >
                        <Icon name="x" size={12} />
                      </button>
                    )}
                  </div>
                )}
                <div className="forward-target-list" role="radiogroup" aria-label="选择目标会话">
                  {visibleCandidates.length === 0 ? (
                    <div className="forward-empty">没有匹配的会话</div>
                  ) : (
                    visibleCandidates.map((session) => {
                      const identity = runtimeIdentity(session.runtime);
                      const active = session.id === targetId;
                      const label = session.directAgentName ?? identity.displayName;
                      const displayTitle = session.directAgentId
                        ? (session.directAgentName ?? 'Bot')
                        : session.title?.trim() || '未命名会话';
                      return (
                        <button
                          key={session.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          className={`forward-target-row${active ? ' active' : ''}`}
                          onClick={() => setTargetId(session.id)}
                        >
                          <span className="forward-target-check" aria-hidden="true">
                            {active && <Icon name="check" size={13} />}
                          </span>
                          <span className="forward-target-title">{displayTitle}</span>
                          {session.running && (
                            <span className="forward-running-pill" title="正在运行">
                              运行中
                            </span>
                          )}
                          <span className="forward-target-meta">
                            <span className="agent" style={{ color: identity.color }}>
                              <RuntimeIcon id={session.runtime} size={11} />
                              {label}
                            </span>
                            {session.purpose === 'cabinet' && <span className="badge">内阁</span>}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            )}
            {selectedSession?.running && (
              <div className="forward-inline-hint">目标会话正在运行，发送后会按房间队列处理。</div>
            )}
          </section>

          <section className="forward-section">
            <div className="forward-section-head">
              <label htmlFor="forward-note-input">消息内容</label>
              <span>补充说明会接在结论之前</span>
            </div>
            <div className="forward-composer">
              <textarea
                id="forward-note-input"
                ref={noteRef}
                className="forward-note-input"
                rows={2}
                placeholder="补充一句话（可选），例如：是否存在这些问题："
                value={note}
                disabled={sending}
                onChange={(event) => setNote(event.target.value)}
              />
              <div className="forward-quote">
                <div className="forward-quote-head">
                  <span className="forward-quote-meta">
                    引用「{sourceAuthor}」的结论 · {body.trim().length} 字
                  </span>
                  <button
                    type="button"
                    className="forward-quote-toggle"
                    disabled={sending}
                    onClick={() => setEditingBody((open) => !open)}
                  >
                    {editingBody ? '完成' : '编辑内容'}
                  </button>
                </div>
                {editingBody ? (
                  <textarea
                    ref={bodyRef}
                    className="forward-quote-editor"
                    rows={6}
                    value={body}
                    disabled={sending}
                    onChange={(event) => setBody(event.target.value)}
                  />
                ) : (
                  <div
                    className="forward-quote-preview"
                    title="双击可编辑"
                    onDoubleClick={() => !sending && setEditingBody(true)}
                  >
                    {body.trim() || '（内容已清空）'}
                  </div>
                )}
              </div>
            </div>
          </section>

          {error && <div className="error-text">{error}</div>}
        </div>

        <div className="forward-foot">
          <span className="forward-shortcut">
            <kbd>{IS_MAC ? '⌘' : 'Ctrl'}</kbd>
            <kbd>↵</kbd>
            <span>发送并跳转</span>
          </span>
          <div className="forward-foot-actions">
            <button className="btn ghost" disabled={sending} onClick={onClose}>
              取消
            </button>
            <button className="btn" disabled={!canSend} onClick={() => void submit(false)}>
              {sending ? '发送中…' : '发送'}
            </button>
            <button className="btn primary" disabled={!canSend} onClick={() => void submit(true)}>
              {sending ? '发送中…' : '发送并跳转'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
