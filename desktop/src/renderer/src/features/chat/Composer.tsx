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
import type { ModelOptionDto, ModelParameterDto, QuickPromptDto } from '../../../../shared/contract';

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
  modelsError: string | null;
  /** False when the selected model cannot receive images. */
  imagesSupported: boolean;
  /** Dynamic knobs declared by the selected model (e.g. reasoning effort). */
  parameters: ModelParameterDto[];
  modelParameters: Record<string, string>;
  onModelChange(model: string | null): void;
  onParameterChange(parameterId: string, valueId: string | null): void;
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
  modelsError,
  imagesSupported,
  parameters,
  modelParameters,
  onModelChange,
  onParameterChange,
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
  const ref = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const imagesRef = useRef(images);
  imagesRef.current = images;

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
              <Icon name="plus" size={15} />
            </button>
          )}
          {showModel && (
            <select
              className="model-select"
              value={model ?? ''}
              title={modelsError ?? '切换后从下一轮开始生效；正在运行的任务不受影响'}
              onChange={(event) => onModelChange(event.target.value || null)}
            >
              <option value="">
                {modelsError ? '模型加载失败' : '默认模型'}
              </option>
              {models.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label || option.id}
                </option>
              ))}
            </select>
          )}
          {showModel &&
            parameters.map((parameter) => (
              <select
                key={parameter.id}
                className="model-select"
                value={modelParameters[parameter.id] ?? ''}
                title={`${parameterLabel(parameter)}：切换后从下一轮开始生效`}
                onChange={(event) => onParameterChange(parameter.id, event.target.value || null)}
              >
                <option value="">{parameterLabel(parameter)}：默认</option>
                {parameter.values.map((value) => (
                  <option key={value.id} value={value.id}>
                    {value.label || value.id}
                  </option>
                ))}
              </select>
            ))}
          <span className="hint">
            {uploading
              ? '正在上传图片…'
              : busy
                ? `${comboLabel('stop-run', IS_MAC)} 停止运行`
                : hintOverride
                  ? hintOverride
                  : canStop
                    ? 'Bot 回答中 · 可继续发言，或停止全部'
                    : hasMentions
                      ? images.length > 0
                        ? '将点名 Bot 回答 · 图片会一起发送'
                        : '将点名 Bot 回答'
                      : imagesSupported
                        ? 'Enter 发送 · Shift+Enter 换行 · 可粘贴/拖入图片'
                        : '当前模型不支持图片输入'}
          </span>
          {busy || canStop ? (
            <button
              className="btn primary send stop"
              onClick={onStop}
              title={`${canStop ? '停止全部回答' : '停止当前运行'} ${comboLabel('stop-run', IS_MAC)}`}
            >
              <Icon name="stop" size={13} />
              停止
            </button>
          ) : (
            <button
              className="btn primary send"
              disabled={
                disabled || uploading || (!text.trim() && images.length === 0 && !planRef)
              }
              onClick={submit}
            >
              {sendLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Known parameter ids get product copy; new ones fall back to the daemon label. */
function parameterLabel(parameter: ModelParameterDto): string {
  return parameter.id === 'reasoningEffort' ? '推理强度' : parameter.label || parameter.id;
}
