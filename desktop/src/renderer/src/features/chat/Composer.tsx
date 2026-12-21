import { useEffect, useRef, useState, type ReactNode } from 'react';
import { comboLabel } from '../../shortcuts/shortcuts';
import { IS_MAC } from '../../ui/platform';
import { Icon } from '../../ui/Icon';
import { uploadAttachment } from '../../ipc/client';
import {
  IMAGE_TYPES,
  MAX_IMAGES,
  isImageFile,
  prepareImage,
} from './imageDraft';
import { mentionOptions, mentionTokenAt, mentionedAgentIds, type MentionAgent } from './mentions';
import { quoteBlock, type Quote } from './quoteDraft';
import { quickPromptTitle } from './quickPromptDraft';
import {
  PERMISSION_MODE_LABEL,
  permissionModeLabel,
  type PermissionModeOption,
} from '../../../../shared/runtime-identity';
import { ComposerModelPicker } from './ComposerModelPicker';
import type {
  ModelOptionDto,
  ProductPermissionMode,
  QuickPromptDto,
  RuntimeQuotaDto,
} from '../../../../shared/contract';

export interface SlashCommand {
  id: string;
  label: string;
  description: string;
}

interface Props {
  disabled: boolean;
  busy: boolean;
  placeholder: string;
  /** Bottom-left model picker; also shown on a not-yet-created session. */
  showModel: boolean;
  model: string | null;
  models: ModelOptionDto[];
  modelsLoading?: boolean;
  modelsError: string | null;
  /** Subscription quota of the active runtime, shown in the model picker header. */
  quota?: RuntimeQuotaDto | null;
  /** False when the selected model cannot receive images. */
  imagesSupported: boolean;
  /** Active per-model knobs (e.g. reasoning effort). */
  modelParameters: Record<string, string>;
  onModelSelectionChange(model: string | null, parameters: Record<string, string>): void;
  onRefreshModels?(): void;
  onModelPickerOpen?(): void;
  onSend(
    text: string,
    attachmentIds?: string[],
    mentionIds?: string[],
    planId?: string | null,
  ): void;
  /** A room may have work running without a single blocking run stream. */
  canStop?: boolean;
  onStop(): void;
  /** Roster for the `@` picker; absent on a single-agent session. */
  mentionAgents?: MentionAgent[];
  /** A message being replied to; prepended to the prompt as a quote on send. */
  quote?: Quote | null;
  onClearQuote?(): void;
  /** A knowledge plan referenced by this draft; sent as `planId` with the turn. */
  planRef?: { id: string; title: string } | null;
  onClearPlanRef?(): void;
  /** Leading `/…` commands; only active while the draft is a single slash token. */
  slashCommands?: readonly SlashCommand[];
  onSlashCommand?(id: string): void;
  /** Clear one member's context from its `@` row; never selects the mention. */
  onClearAgentContext?(agent: MentionAgent): void;
  /** Optional compact bar embedded at the top of the composer card (e.g. cabinet mode switch). */
  headerSlot?: ReactNode;
  /** False hides the image attach button and skips drag/paste image uploads. */
  allowAttachments?: boolean;
  /** Custom primary button label (defaults to `发送`). */
  sendLabel?: string;
  /** Custom footer hint replacing the default Enter/image hint. */
  hintOverride?: string | null;
  /** Reusable quick prompts for the active Bot or session; click fills the input. */
  quickPrompts?: QuickPromptDto[];
  /** Whether to show the quick-prompts bar above the composer box. */
  showQuickPromptsBar?: boolean;
  /** Open the quick-prompts editor for the active Bot or session. */
  onManageQuickPrompts?(): void;
  /** Hide the quick-prompts bar for this Bot or session. */
  onCloseQuickPromptsBar?(): void;
  /** Active permission mode shown inline in the composer footer. */
  permissionMode?: ProductPermissionMode | null;
  /** Selectable permission mode options for the current runtime & security policy. */
  permissionOptions?: PermissionModeOption[];
  /** Update permission mode directly from the inline composer picker. */
  onPermissionModeChange?(mode: ProductPermissionMode): void;
  /** Open the full permission/grants modal when a session already exists. */
  onManagePermissions?(): void;
  /** Disable inline model/effort switching (e.g. read-only remote monitor view). */
  modelDisabled?: boolean;
  /** Disable inline permission switching (e.g. read-only shared view or in-flight save). */
  permissionDisabled?: boolean;
  /** When non-null (e.g. 1:1 direct chat with a read-only Bot), locks mode to Read-only with an explanation. */
  permissionLockedReason?: string | null;
}

interface DraftImage {
  id: string;
  mediaType: string;
  previewUrl: string;
  name: string;
}

const MAX_ROWS = 8;
/** Must track `.composer textarea`'s computed line-height (13.5px × 1.6). */
const LINE_HEIGHT = 22;

export function Composer({
  disabled,
  busy,
  placeholder,
  showModel,
  model,
  models,
  modelsLoading = false,
  modelsError,
  quota = null,
  imagesSupported,
  modelParameters,
  onModelSelectionChange,
  onRefreshModels,
  onModelPickerOpen,
  onSend,
  canStop = false,
  onStop,
  mentionAgents,
  quote = null,
  onClearQuote,
  planRef = null,
  onClearPlanRef,
  slashCommands,
  onSlashCommand,
  onClearAgentContext,
  headerSlot,
  allowAttachments = true,
  sendLabel = '发送',
  hintOverride = null,
  quickPrompts,
  showQuickPromptsBar = false,
  onManageQuickPrompts,
  onCloseQuickPromptsBar,
  permissionMode = null,
  permissionOptions,
  onPermissionModeChange,
  onManagePermissions,
  permissionDisabled = false,
  modelDisabled = false,
  permissionLockedReason = null,
}: Props) {
  const [text, setText] = useState('');
  const [mention, setMention] = useState<{ start: number; query: string; index: number } | null>(
    null,
  );
  const mentionList = mention ? mentionOptions(mentionAgents ?? [], mention.query) : [];
  const [slashIndex, setSlashIndex] = useState(0);
  /** A lone `/…` token is a command draft, not a message. */
  const slashQuery = /^\/[^\s]*$/.test(text) ? text.slice(1).toLowerCase() : null;
  const slashMatches =
    slashQuery !== null && slashCommands
      ? slashCommands.filter(
          (command) =>
            command.id.toLowerCase().startsWith(slashQuery) ||
            command.label.toLowerCase().includes(slashQuery),
        )
      : [];
  const activeSlashIndex = Math.min(slashIndex, Math.max(0, slashMatches.length - 1));
  /** Mentions derived from the draft; sent alongside any attachments. */
  const mentionedIds = mentionedAgentIds(text, mentionAgents ?? []);
  const hasMentions = mentionedIds.length > 0;
  const [images, setImages] = useState<DraftImage[]>([]);
  const [previewImage, setPreviewImage] = useState<DraftImage | null>(null);
  const [uploading, setUploading] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [permMenuOpen, setPermMenuOpen] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const permMenuRef = useRef<HTMLDivElement>(null);
  const imagesRef = useRef(images);
  imagesRef.current = images;

  useEffect(() => {
    if (!permMenuOpen) return;
    const onPointerDown = (event: MouseEvent): void => {
      if (permMenuRef.current && !permMenuRef.current.contains(event.target as Node)) {
        setPermMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setPermMenuOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [permMenuOpen]);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, MAX_ROWS * LINE_HEIGHT)}px`;
  }, [text]);

  useEffect(
    () => () => {
      for (const image of imagesRef.current) URL.revokeObjectURL(image.previewUrl);
    },
    [],
  );

  function removeImage(id: string): void {
    setImages((current) => {
      const target = current.find((image) => image.id === id);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return current.filter((image) => image.id !== id);
    });
    setPreviewImage((current) => (current?.id === id ? null : current));
  }

  function fillQuickPrompt(content: string): void {
    const trimmed = content.trim();
    if (!trimmed) return;
    setMention(null);
    setSlashIndex(0);
    const next = text.trim() ? `${text}\n${trimmed}` : trimmed;
    setText(next);
    window.setTimeout(() => {
      const el = ref.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(next.length, next.length);
    }, 0);
  }

  /** Open/refresh the `@` picker from the caret's current token. */
  function syncMention(value: string, caret: number | null): void {
    // `undefined` = this surface has no @ support at all (e.g. a new session
    // before its workspace is known). An empty list still opens the picker so
    // the user learns where assistants are created instead of getting silence.
    if (!mentionAgents) {
      setMention(null);
      return;
    }
    const token = mentionTokenAt(value, caret ?? value.length);
    if (!token) {
      setMention(null);
      return;
    }
    setMention({ start: token.start, query: token.query, index: 0 });
  }

  function insertMention(agent: MentionAgent): void {
    if (!mention) return;
    const caret = ref.current?.selectionStart ?? text.length;
    const next = `${text.slice(0, mention.start)}@${agent.name} ${text.slice(caret)}`;
    const position = mention.start + agent.name.length + 2;
    setText(next);
    setMention(null);
    requestAnimationFrame(() => {
      const element = ref.current;
      if (!element) return;
      element.focus();
      element.setSelectionRange(position, position);
    });
  }

  function runSlash(command: SlashCommand): void {
    setText('');
    setMention(null);
    setSlashIndex(0);
    onSlashCommand?.(command.id);
  }

  async function addFiles(files: readonly File[]): Promise<void> {
    const list = files.filter(isImageFile);
    if (list.length === 0) return;
    const room = MAX_IMAGES - images.length;
    if (room <= 0) {
      setAttachError(`最多添加 ${MAX_IMAGES} 张图片`);
      return;
    }
    const chosen = list.slice(0, room);
    if (list.length > room) setAttachError(`最多添加 ${MAX_IMAGES} 张图片，已忽略多余图片`);
    setUploading(true);
    setAttachError(null);
    const added: DraftImage[] = [];
    for (const file of chosen) {
      try {
        const prepared = await prepareImage(file);
        const bytes = new Uint8Array(await prepared.blob.arrayBuffer());
        const res = await uploadAttachment(bytes, prepared.mediaType);
        if (!res.ok) {
          URL.revokeObjectURL(prepared.previewUrl);
          const data = res.data as { error?: unknown; message?: unknown } | null;
          throw new Error(
            (typeof data?.message === 'string' && data.message) ||
              (typeof data?.error === 'string' && data.error) ||
              `上传失败（HTTP ${res.status}）`,
          );
        }
        const data = res.data as { id?: unknown };
        if (typeof data?.id !== 'string') throw new Error('daemon 未返回附件 id');
        added.push({
          id: data.id,
          mediaType: prepared.mediaType,
          previewUrl: prepared.previewUrl,
          name: prepared.name,
        });
      } catch (err) {
        setAttachError(err instanceof Error ? err.message : String(err));
      }
    }
    setUploading(false);
    if (added.length > 0) setImages((current) => [...current, ...added]);
  }

  function submit(): void {
    // A bare plan reference still needs a prompt the agent can answer.
    const value =
      text.trim() || (planRef ? `请按方案「${planRef.title}」执行。` : '');
    if (disabled || uploading) return;
    if (!value && images.length === 0) return;
    const ids = images.map((image) => image.id);
    for (const image of images) URL.revokeObjectURL(image.previewUrl);
    setText('');
    setMention(null);
    setImages([]);
    setPreviewImage(null);
    setAttachError(null);
    // A visible marker in the stored message: history, mobile and the room
    // stream all render the same text, so the reference survives a reload.
    const planMarker = planRef
      ? `> **引用方案**：${planRef.title.replace(/\s+/g, ' ')}\n\n`
      : '';
    const body = quote ? `${quoteBlock(quote)}\n\n${value}` : value;
    onSend(
      `${planMarker}${body}`,
      ids.length > 0 ? ids : undefined,
      hasMentions ? mentionedIds : undefined,
      planRef?.id ?? null,
    );
    onClearQuote?.();
    onClearPlanRef?.();
  }

  return (
    <div
      className="composer"
      title={
        busy
          ? '该会话正在运行，输入暂时禁用 —— 运行中的任务在 daemon 上执行，切换会话不受影响。'
          : undefined
      }
    >
      {/*
        The run state already has two honest homes — the header pill and this
        disabled input. The old notice line above the box said it a third time,
        every time, in a full sentence; the explanation now lives in the tooltip.
      */}
      {planRef && (
        <div className="quote-banner plan-ref-banner">
          <span className="quote-label">方案</span>
          <span className="quote-snippet">{planRef.title}</span>
          <button
            className="icon-btn"
            title="取消引用方案"
            aria-label="取消引用方案"
            onClick={() => onClearPlanRef?.()}
          >
            <Icon name="x" size={12} />
          </button>
        </div>
      )}
      {quote && (
        <div className="quote-banner">
          <span className="quote-label">引用{quote.author ? ` ${quote.author}` : ''}</span>
          <span className="quote-snippet">{quote.text.replace(/\s+/g, ' ').trim().slice(0, 120)}</span>
          <button
            className="icon-btn"
            title="取消引用"
            aria-label="取消引用"
            onClick={() => onClearQuote?.()}
          >
            <Icon name="x" size={12} />
          </button>
        </div>
      )}
      {showQuickPromptsBar && (
        <div className="composer-quick-wrap">
          <div
            className="composer-quick-bar"
            onWheel={(event) => {
              const el = event.currentTarget;
              if (el.scrollWidth <= el.clientWidth) return;
              if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
                el.scrollLeft += event.deltaY;
              }
            }}
          >
            {(quickPrompts ?? []).map((item) => (
              <button
                key={item.id}
                type="button"
                className="composer-quick-chip"
                disabled={disabled}
                title={item.content}
                onClick={() => fillQuickPrompt(item.content)}
              >
                <Icon name="zap" size={11} />
                <span>{quickPromptTitle(item)}</span>
              </button>
            ))}
            {onManageQuickPrompts && (
              <button
                type="button"
                className="composer-quick-chip is-manage"
                title="管理快捷输入"
                aria-label="管理快捷输入"
                onClick={onManageQuickPrompts}
              >
                <Icon name="plus" size={11} />
                {(!quickPrompts || quickPrompts.length === 0) && <span>快捷输入</span>}
              </button>
            )}
          </div>
          {onCloseQuickPromptsBar && (
            <button
              type="button"
              className="icon-btn composer-quick-close"
              title="隐藏快捷输入栏（可在右上角「···」重新开启）"
              aria-label="隐藏快捷输入栏"
              onClick={onCloseQuickPromptsBar}
            >
              <Icon name="x" size={13} />
            </button>
          )}
        </div>
      )}
      <div
        className="box"
        onDragOver={(event) => {
          if (allowAttachments && event.dataTransfer.types.includes('Files')) event.preventDefault();
        }}
        onDrop={(event) => {
          if (!allowAttachments || event.dataTransfer.files.length === 0) return;
          event.preventDefault();
          void addFiles([...event.dataTransfer.files]);
        }}
      >
        {headerSlot}
        <input
          ref={fileRef}
          type="file"
          accept={IMAGE_TYPES.join(',')}
          multiple
          hidden
          onChange={(event) => {
            if (event.target.files) void addFiles([...event.target.files]);
            event.target.value = '';
          }}
        />
        {images.length > 0 && (
          <div className="composer-attachments">
            {images.map((image) => (
              <div className="composer-attachment" key={image.id}>
                <button
                  type="button"
                  className="composer-attachment-open"
                  title="查看大图"
                  onClick={() => setPreviewImage(image)}
                >
                  <img src={image.previewUrl} alt={image.name} />
                </button>
                <button
                  type="button"
                  className="composer-attachment-remove"
                  title="移除"
                  onClick={() => removeImage(image.id)}
                >
                  <Icon name="x" size={11} />
                </button>
              </div>
            ))}
          </div>
        )}
        {previewImage && (
          <div
            className="image-lightbox"
            role="dialog"
            aria-modal="true"
            onClick={() => setPreviewImage(null)}
          >
            <img src={previewImage.previewUrl} alt={previewImage.name} />
          </div>
        )}
        {attachError && <p className="composer-attach-error">{attachError}</p>}
        {slashQuery !== null && slashMatches.length > 0 && (
          <div className="composer-mentions" role="listbox" aria-label="命令">
            {slashMatches.map((command, index) => (
              <button
                key={command.id}
                type="button"
                role="option"
                aria-selected={index === activeSlashIndex}
                className={`composer-mention${index === activeSlashIndex ? ' active' : ''}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => runSlash(command)}
              >
                <span className="composer-mention-name">{command.label}</span>
                <span className="composer-mention-summary">{command.description}</span>
              </button>
            ))}
          </div>
        )}
        {/*
          With a query and no matches the picker would just float over the text
          saying "没有匹配的助手"; drop it and let the draft read normally.
        */}
        {mention && (mentionList.length > 0 || !mention.query) && (
          <div className="composer-mentions" role="listbox" aria-label="提及 Bot">
            {mentionList.length === 0 && (
              <div className="composer-mention-empty">
                {mention.query
                  ? '没有匹配的 Bot'
                  : '没有可 @ 的 Bot；在 设置 → Bots 里创建'}
              </div>
            )}
            {mentionList.map((agent, index) => (
              <div
                key={agent.id}
                role="presentation"
                className={`composer-mention-row${index === mention.index ? ' active' : ''}`}
              >
                <button
                  type="button"
                  role="option"
                  aria-selected={index === mention.index}
                  className="composer-mention"
                  disabled={agent.available === false}
                  // Prevent the textarea from losing focus before the click lands.
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => insertMention(agent)}
                >
                  <span className="composer-mention-name">{agent.name}</span>
                  <span className="composer-mention-summary">
                    {agent.available === false
                      ? '当前不可用'
                      : agent.member === false
                        ? `未加入 · ${agent.summary || ''}`
                        : agent.summary || ''}
                  </span>
                </button>
                {onClearAgentContext && agent.member && (
                  <button
                    type="button"
                    className="composer-mention-clear"
                    disabled={!agent.hasContext || agent.busy}
                    title={
                      agent.busy
                        ? '正在回答，结束后再清空'
                        : agent.hasContext
                          ? `清空「${agent.name}」的上下文`
                          : `「${agent.name}」还没有上下文`
                    }
                    aria-label={`清空「${agent.name}」的上下文`}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={(event) => {
                      event.stopPropagation();
                      if (agent.hasContext && !agent.busy) onClearAgentContext(agent);
                    }}
                  >
                    <Icon name="refresh" size={11} />
                    <span>清空</span>
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
        <textarea
          ref={ref}
          rows={2}
          value={text}
          disabled={disabled}
          placeholder={placeholder}
          onChange={(event) => {
            setText(event.target.value);
            setSlashIndex(0);
            syncMention(event.target.value, event.target.selectionStart);
          }}
          onPaste={(event) => {
            if (!allowAttachments) return;
            const files = [...event.clipboardData.files].filter(isImageFile);
            if (files.length === 0) return;
            event.preventDefault();
            void addFiles(files);
          }}
          onKeyDown={(event) => {
            // Enter that confirms an IME candidate (Chinese/Japanese input) is
            // not a send; without this, composing a word can submit the draft.
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (slashQuery !== null && slashMatches.length > 0) {
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const delta = event.key === 'ArrowDown' ? 1 : -1;
                setSlashIndex((activeSlashIndex + delta + slashMatches.length) % slashMatches.length);
                return;
              }
              if (event.key === 'Enter' || event.key === 'Tab') {
                event.preventDefault();
                const command = slashMatches[activeSlashIndex] ?? slashMatches[0];
                if (command) runSlash(command);
                return;
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                setText('');
                setSlashIndex(0);
                return;
              }
            }
            if (mention && mentionList.length > 0) {
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const delta = event.key === 'ArrowDown' ? 1 : -1;
                setMention({
                  ...mention,
                  index: (mention.index + delta + mentionList.length) % mentionList.length,
                });
                return;
              }
              if (event.key === 'Enter' || event.key === 'Tab') {
                event.preventDefault();
                const agent = mentionList[mention.index] ?? mentionList[0];
                if (agent) insertMention(agent);
                return;
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                setMention(null);
                return;
              }
            }
            // Enter sends, Shift+Enter breaks the line — the desktop convention.
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              submit();
            }
          }}
        />
        <div className="composer-foot">
          <div className="composer-foot-left">
            {allowAttachments && (
              <button
                type="button"
                className="icon-btn composer-attach"
                title={
                  imagesSupported ? '添加图片（也可以直接粘贴或拖入）' : '当前模型不支持图片输入'
                }
                disabled={disabled || uploading || !imagesSupported || images.length >= MAX_IMAGES}
                onClick={() => fileRef.current?.click()}
              >
                <Icon name="plus" size={16} />
              </button>
            )}
            {showModel && (
              <ComposerModelPicker
                model={model}
                models={models}
                modelsLoading={modelsLoading}
                modelsError={modelsError}
                quota={quota}
                modelParameters={modelParameters}
                disabled={modelDisabled}
                onSelect={onModelSelectionChange}
                onRefresh={modelDisabled ? undefined : onRefreshModels}
                onOpen={modelDisabled ? undefined : onModelPickerOpen}
              />
            )}
          </div>
          {(() => {
            const statusHint = uploading
              ? '正在上传图片…'
              : busy
                ? `${comboLabel('stop-run', IS_MAC)} 停止运行`
                : hintOverride
                  ? hintOverride
                  : canStop
                    ? 'Bot 回答中 · 可继续发言或停止'
                    : hasMentions
                      ? images.length > 0
                        ? '将点名 Bot 回答 · 附带图片'
                        : '将点名 Bot 回答'
                      : !imagesSupported
                        ? '当前模型不支持图片输入'
                        : null;
            return <span className="hint">{statusHint ?? ''}</span>;
          })()}
          <div className="composer-foot-right">
            {permissionMode && permissionOptions && permissionOptions.length > 0 && onPermissionModeChange && (
              <div className="composer-perm-wrap" ref={permMenuRef}>
                <button
                  type="button"
                  className={`composer-perm-btn${permissionMode === 'bypass' ? ' is-bypass' : ''}${permissionLockedReason ? ' is-locked' : ''}${permMenuOpen ? ' is-open' : ''}`}
                  disabled={permissionDisabled}
                  aria-haspopup="menu"
                  aria-expanded={permMenuOpen}
                  title={permissionLockedReason ?? `权限模式：${permissionModeLabel(permissionMode)}`}
                  onClick={() => setPermMenuOpen((open) => !open)}
                >
                  <Icon name="shield" size={14} />
                  <span>{permissionModeLabel(permissionMode)}</span>
                  {!permissionLockedReason && (
                    <Icon name="chevron-down" size={12} className="composer-perm-caret" />
                  )}
                </button>
                {permMenuOpen && (
                  <div className="composer-perm-popover" role="menu" aria-label="权限模式">
                    {permissionLockedReason ? (
                      <div className="composer-perm-locked-note">
                        <span className="composer-perm-item-title">Read-only（已锁定）</span>
                        <span className="composer-perm-item-desc">{permissionLockedReason}</span>
                      </div>
                    ) : (
                      permissionOptions.map((option) => {
                        const active = option.mode === permissionMode;
                        return (
                          <button
                            key={option.mode}
                            type="button"
                            role="menuitemradio"
                            aria-checked={active}
                            className={`composer-perm-item${active ? ' is-active' : ''}${option.mode === 'bypass' ? ' is-danger' : ''}`}
                            onClick={() => {
                              setPermMenuOpen(false);
                              if (option.mode !== permissionMode) onPermissionModeChange(option.mode);
                            }}
                          >
                            <div className="composer-perm-item-main">
                              <span className="composer-perm-item-title">
                                {PERMISSION_MODE_LABEL[option.mode]}
                              </span>
                              <span className="composer-perm-item-desc">{option.description}</span>
                            </div>
                            {active && <Icon name="check" size={14} className="composer-perm-check" />}
                          </button>
                        );
                      })
                    )}
                    {onManagePermissions && (
                      <>
                        <div className="composer-perm-divider" />
                        <button
                          type="button"
                          role="menuitem"
                          className="composer-perm-manage"
                          onClick={() => {
                            setPermMenuOpen(false);
                            onManagePermissions();
                          }}
                        >
                          管理已保存授权…
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
            {busy || canStop ? (
              <button
                type="button"
                className="btn primary send stop"
                onClick={onStop}
                aria-label={canStop ? '停止全部回答' : '停止当前运行'}
                title={`${canStop ? '停止全部回答' : '停止当前运行'} ${comboLabel('stop-run', IS_MAC)}`}
              >
                <Icon name="stop" size={13} />
              </button>
            ) : (
              <button
                type="button"
                className={`btn primary send${sendLabel !== '发送' ? ' is-pill' : ''}`}
                disabled={
                  disabled || uploading || (!text.trim() && images.length === 0 && !planRef)
                }
                aria-label={sendLabel}
                title={sendLabel === '发送' ? 'Enter 发送 · Shift+Enter 换行' : sendLabel}
                onClick={submit}
              >
                {sendLabel === '发送' ? <Icon name="arrow-up" size={16} /> : sendLabel}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
