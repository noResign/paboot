import { useEffect, useState } from 'react';
import { api } from '../../ipc/client';
import { Icon } from '../../ui/Icon';
import { apiErrorOf, friendlyMessage } from '../../../../shared/errors';
import {
  clampPermissionMode,
  permissionModeOptions,
  PERMISSION_MODE_LABEL,
} from '../../../../shared/runtime-identity';
import type { ProductPermissionMode, ReplyStyleMode } from '../../../../shared/contract';

/** Order: the default first, then the two extremes, then custom. */
const REPLY_STYLE_OPTIONS: Array<{ mode: ReplyStyleMode; title: string; desc: string }> = [
  { mode: 'brief', title: '简洁', desc: '省措辞、不省信息，先结论后要点（推荐）' },
  { mode: 'detailed', title: '详细', desc: '讲全讲细，不刻意压缩' },
  { mode: 'custom', title: '自定义', desc: '用自己的风格提示词' },
  { mode: 'off', title: '关闭', desc: '不注入，用 agent 原生风格' },
];

/**
 * 默认偏好 (pages/settings.md §6.7): the daemon-side defaults a new session
 * inherits. Only the permission mode is configurable — "default agent" has no
 * daemon setting, so both clients just preselect the first *available* one
 * (`defaultAgentId`); there is nothing to store.
 */
export function PreferencesSection() {
  const [mode, setMode] = useState<ProductPermissionMode | null>(null);
  const [bypassAllowed, setBypassAllowed] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Platform-wide reply style (settings table). `replyCustom` is the saved text;
  // `customEditor` holds the open draft (null = the editor is closed).
  const [replyMode, setReplyMode] = useState<ReplyStyleMode>('brief');
  const [replyCustom, setReplyCustom] = useState('');
  const [customEditor, setCustomEditor] = useState<string | null>(null);
  const [replyBusy, setReplyBusy] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void api.config().then((res) => {
      if (!live) return;
      if (!res.ok) {
        setError(`加载失败（HTTP ${res.status}）`);
        return;
      }
      setBypassAllowed(res.data.bypassAllowed);
      setMode(clampPermissionMode(res.data.defaultPermissionMode, res.data.bypassAllowed));
      const style = res.data.replyStyle;
      setReplyMode(style?.mode ?? 'brief');
      setReplyCustom(style?.custom ?? '');
    });
    return () => {
      live = false;
    };
  }, []);

  async function choose(next: ProductPermissionMode): Promise<void> {
    if (next === mode || busy) return;
    const previous = mode;
    // Optimistic: the choice sticks now and rolls back only if the daemon refuses
    // — same shape as the Android settings screen (沿用).
    setMode(next);
    setError(null);
    setBusy(true);
    const res = await api.updateConfig({ defaultPermissionMode: next });
    setBusy(false);
    if (!res.ok) {
      setMode(previous);
      const { apiCode, message } = apiErrorOf(res.data);
      setError(friendlyMessage(apiCode, res.status, message, '保存默认权限模式失败'));
    }
  }

  function applyReplyStyle(config: {
    replyStyle?: { mode: ReplyStyleMode; custom: string | null };
  }): void {
    const style = config.replyStyle;
    if (!style) return;
    setReplyMode(style.mode);
    setReplyCustom(style.custom ?? '');
  }

  function openCustomEditor(): void {
    setReplyError(null);
    setCustomEditor(replyCustom);
  }

  async function chooseReplyMode(next: ReplyStyleMode): Promise<void> {
    if (next === replyMode || replyBusy) return;
    const previous = replyMode;
    setReplyMode(next);
    setReplyError(null);
    setReplyBusy(true);
    const res = await api.updateConfig({ replyStyle: { mode: next } });
    setReplyBusy(false);
    if (!res.ok) {
      setReplyMode(previous);
      const { apiCode, message } = apiErrorOf(res.data);
      setReplyError(friendlyMessage(apiCode, res.status, message, '保存回复风格失败'));
      return;
    }
    applyReplyStyle(res.data.config);
  }

  async function saveReplyCustom(): Promise<void> {
    if (replyBusy || customEditor === null) return;
    const text = customEditor.trim();
    if (text === '') return;
    setReplyError(null);
    setReplyBusy(true);
    const res = await api.updateConfig({ replyStyle: { mode: 'custom', custom: text } });
    setReplyBusy(false);
    if (!res.ok) {
      const { apiCode, message } = apiErrorOf(res.data);
      setReplyError(friendlyMessage(apiCode, res.status, message, '保存自定义回复风格失败'));
      return;
    }
    applyReplyStyle(res.data.config);
    setReplyMode('custom');
    setReplyCustom(text);
    setCustomEditor(null);
  }

  const effectiveMode = mode === null ? null : clampPermissionMode(mode, bypassAllowed);

  return (
    <section className="settings-section">
      <h3>默认偏好</h3>
      <div className="field">
        <label>新建会话的默认权限模式</label>
        <div className="mode-picker">
          {permissionModeOptions(null, bypassAllowed).map((option) => (
            <button
              key={option.mode}
              className={`mode-option${option.mode === effectiveMode ? ' active' : ''}`}
              disabled={busy || effectiveMode === null}
              onClick={() => void choose(option.mode)}
            >
              <b>{PERMISSION_MODE_LABEL[option.mode]}</b>
              <span>{option.description}</span>
            </button>
          ))}
        </div>
        <div className="hint">
          只决定新会话的初始值（默认 Auto：日常编辑、常规命令与联网自动放行，高危命令仍需审批）；会话建好后可随时在输入框切换，1:1 只读 Bot 始终锁定 Read-only。
        </div>
      </div>
      <div className="field">
        <label>回复风格（全局）</label>
        <div className="mode-picker">
          {REPLY_STYLE_OPTIONS.map((option) => (
            <button
              key={option.mode}
              className={`mode-option${option.mode === replyMode ? ' active' : ''}`}
              disabled={replyBusy}
              onClick={() =>
                option.mode === 'custom' ? openCustomEditor() : void chooseReplyMode(option.mode)
              }
            >
              <b>{option.title}</b>
              <span>{option.mode === 'custom' && replyCustom ? '已设置，点击编辑' : option.desc}</span>
            </button>
          ))}
        </div>
        <div className="hint">
          对所有 runtime 与会话生效（计划任务的命令任务除外）。它只约束 agent 怎么跟你说话，不影响执行。
        </div>
        {replyError && customEditor === null && <div className="error-text">{replyError}</div>}
      </div>

      {customEditor !== null && (
        <div className="modal-scrim" onClick={() => setCustomEditor(null)}>
          <div
            className="modal reply-style-modal"
            role="dialog"
            aria-modal="true"
            aria-label="自定义回复风格"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-head">
              <span>自定义回复风格</span>
              <button
                className="btn ghost"
                title="关闭"
                disabled={replyBusy}
                onClick={() => setCustomEditor(null)}
              >
                <Icon name="x" size={15} />
              </button>
            </div>
            <div className="field">
              <label>风格提示词</label>
              <textarea
                rows={5}
                maxLength={2000}
                autoFocus
                style={{ width: '100%', resize: 'vertical' }}
                placeholder="例如：先说结论再给要点，用大白话，少用术语"
                value={customEditor}
                disabled={replyBusy}
                onChange={(event) => setCustomEditor(event.target.value)}
              />
              <div className="hint">最多 2000 字；保存后对所有 runtime 与 agent 生效。</div>
            </div>
            {replyError && <div className="error-text">{replyError}</div>}
            <div className="modal-actions">
              <button className="btn" disabled={replyBusy} onClick={() => setCustomEditor(null)}>
                取消
              </button>
              <button
                className="btn primary"
                disabled={replyBusy || customEditor.trim() === ''}
                onClick={() => void saveReplyCustom()}
              >
                {replyBusy ? '保存中…' : '保存'}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="field">
        <label>默认 Agent</label>
        <div className="hint" style={{ marginTop: 0 }}>
          新建会话自动选中第一个<b>已安装</b>的 Agent，无需配置。
        </div>
      </div>
      {error && <div className="error-text">{error}</div>}
    </section>
  );
}
