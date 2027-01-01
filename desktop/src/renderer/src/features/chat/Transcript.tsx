import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { questionInteractive } from './conversationSegments';
import { splitSummonLines } from './summonLines';
import { splitAssistantContent } from './traceTree';
import { RunTrace } from './RunTrace';
import { Markdown } from './Markdown';
import { QuestionBlock } from './QuestionBlock';
import { Icon } from '../../ui/Icon';
import { ContextMenu, useContextMenu } from '../../ui/ContextMenu';
import { formatMessageTime, formatPanelUsage } from '../../../../shared/format';
import type { PanelRoundDto, RunDto } from '../../../../shared/contract';
import type { ChatMessage, PendingAnswer } from '../../store/chat/types';
import { AttachmentThumbs } from './AttachmentThumbs';
import { roundDividerTitle } from './roundDivider';

const VISIBLE = 80;
const PAGE = 40;
/** Distance from the top that triggers loading the previous page. */
const REVEAL_AT_PX = 48;

/**
 * The message list.
 *
 * Only the most recent window stays mounted (docs/local/pages/chat.md §6.3:
 * "虚拟化历史、保留最近 N 条始终挂载"). Scrolling to the top pulls in more,
 * which is what makes scrolling back through a long session feel continuous
 * without a measurement-based virtualizer.
 *
 * Windowing the loaded head would need dynamic height measurement, and with the
 * transcript anchored at the bottom that is exactly the combination that makes
 * the scrollbar jump per frame — the risk the spec calls out. Capping what is
 * mounted gets the memory/layout win without that failure mode.
 */
export function Transcript({
  messages,
  scrollRef,
  runs,
  agentNames,
  showSpeakerName = true,
  leaderAgentId = null,
  onQuote,
  onForward,
  onResend,
  resendDisabled = false,
  interactive = true,
  rounds,
  pendingAnswers = [],
  displayQueue = [],
  dispatchedTasks = [],
  turnSending = false,
  hasSession = true,
  onCancelTask,
  jumpTarget = null,
  hasMoreHistory = false,
  loadingMoreHistory = false,
  loadMoreError = null,
  prependNonce = 0,
  onLoadMoreHistory,
}: {
  messages: ChatMessage[];
  scrollRef: React.RefObject<HTMLDivElement | null>;
  /** Cabinet rounds; dividers anchor on the run that opened each round. */
  rounds?: PanelRoundDto[];
  /** The session's runs, so a question can be matched to the run that answered it. */
  runs: RunDto[];
  /** agentId → name, used for labels, avatars and summon parsing. */
  agentNames?: Map<string, string>;
  /** Hide the speaker name in a single-assistant session. */
  showSpeakerName?: boolean;
  /** Only the leader's line-start @lines become summon bubbles. */
  leaderAgentId?: string | null;
  /** Put a message into the composer as a quote. */
  onQuote?(author: string | null, text: string): void;
  /** Forward an assistant conclusion to another session with an optional user note. */
  onForward?(author: string | null, text: string): void;
  /** Re-run a user message through the same send path. */
  onResend?(text: string, attachmentIds?: string[]): void;
  /** A send is already in flight; the menu's "重发" would be a silent no-op. */
  resendDisabled?: boolean;
  /** False when the viewer may watch but not answer (peer read-only session). */
  interactive?: boolean;
  /** Live room answers rendered inline at the bottom while in flight. */
  pendingAnswers?: readonly PendingAnswer[];
  /** Just-finished room answers awaiting their commit slot into `messages`. */
  displayQueue?: readonly PendingAnswer[];
  /** Queued room tasks acknowledged by `/turns` before their first frame lands. */
  dispatchedTasks?: readonly { taskId: string; agentId: string }[];
  /** True while the turn POST / room stream open is in flight. */
  turnSending?: boolean;
  /** False before the session's first message creates it on the daemon. */
  hasSession?: boolean;
  /** Stop one queued or running room task without cancelling siblings. */
  onCancelTask?(taskId: string): void;
  /** Scroll to a specific navigation anchor (user message or cabinet round), expanding history first if needed. */
  jumpTarget?: { navId: string; messageId: string; nonce: number } | null;
  /** True when the daemon has older committed pages before `messages[0]`. */
  hasMoreHistory?: boolean;
  /** True while an older page is being fetched from the daemon. */
  loadingMoreHistory?: boolean;
  /** Transient error while loading older history; shows a retry affordance. */
  loadMoreError?: string | null;
  /** Increments on each daemon prepend so newly loaded history is immediately visible and anchored. */
  prependNonce?: number;
  /** Trigger fetching the previous server history page. */
  onLoadMoreHistory?(): void;
}) {
  const [limit, setLimit] = useState(VISIBLE);
  const lastPrependNonceRef = useRef(prependNonce);
  const effectiveLimit =
    prependNonce !== lastPrependNonceRef.current ? Math.max(limit, messages.length) : limit;
  const shown =
    messages.length > effectiveLimit
      ? messages.slice(messages.length - effectiveLimit)
      : messages;
  const hidden = messages.length - shown.length;

  // Reveal more as the user reaches the top. Prepending shifts everything
  // down, so the row the reader is looking at has to be pinned back to where it
  // was — otherwise loading history yanks the text out from under them.
  const anchor = useRef<{ id: string; top: number; kind: 'local' | 'server' } | null>(null);
  const handledJumpNonceRef = useRef<number>(0);

  const captureTopAnchor = (kind: 'local' | 'server'): void => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const base = scroller.getBoundingClientRect().top;
    for (const row of scroller.querySelectorAll<HTMLElement>('[data-msg-id]')) {
      const top = row.getBoundingClientRect().top - base;
      if (top >= 0) {
        anchor.current = { id: row.dataset['msgId'] ?? '', top, kind };
        return;
      }
    }
    const first = scroller.querySelector<HTMLElement>('[data-msg-id]');
    if (first) {
      anchor.current = {
        id: first.dataset['msgId'] ?? '',
        top: first.getBoundingClientRect().top - base,
        kind,
      };
    }
  };

  useLayoutEffect(() => {
    const didServerPrepend = prependNonce !== lastPrependNonceRef.current;
    if (didServerPrepend) {
      lastPrependNonceRef.current = prependNonce;
      setLimit((value) => Math.max(value, messages.length));
    }
    const scroller = scrollRef.current;
    if (!scroller) return;

    if (jumpTarget && jumpTarget.nonce !== handledJumpNonceRef.current) {
      const row = scroller.querySelector<HTMLElement>(
        `[data-nav-id="${CSS.escape(jumpTarget.navId)}"]`,
      );
      if (row) {
        handledJumpNonceRef.current = jumpTarget.nonce;
        anchor.current = null;
        const offset = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
        scroller.scrollTo({
          top: Math.max(0, scroller.scrollTop + offset - 16),
          behavior: 'smooth',
        });
        return;
      }
      const idx = messages.findIndex((msg) => msg.id === jumpTarget.messageId);
      if (idx >= 0) {
        const needed = messages.length - idx;
        if (needed > limit) {
          anchor.current = null;
          setLimit(needed);
          return;
        }
      }
      handledJumpNonceRef.current = jumpTarget.nonce;
    }

    const pinned = anchor.current;
    if (!pinned) return;
    if (pinned.kind === 'server') {
      if (!didServerPrepend) {
        if (!loadingMoreHistory) anchor.current = null;
        return;
      }
    }
    anchor.current = null;
    const row = scroller.querySelector<HTMLElement>(`[data-msg-id="${CSS.escape(pinned.id)}"]`);
    if (!row) return;
    const offset = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    scroller.scrollTop += offset - pinned.top;
  }, [limit, jumpTarget, messages, prependNonce, loadingMoreHistory, scrollRef]);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const onScroll = (): void => {
      if (loadingMoreHistory && anchor.current?.kind === 'server') {
        captureTopAnchor('server');
      }
      if (scroller.scrollTop > REVEAL_AT_PX) return;
      if (hidden > 0) {
        captureTopAnchor('local');
        setLimit((value) => value + PAGE);
        return;
      }
      if (hasMoreHistory && !loadingMoreHistory && !loadMoreError && onLoadMoreHistory) {
        captureTopAnchor('server');
        onLoadMoreHistory();
      }
    };
    scroller.addEventListener('scroll', onScroll);
    return () => scroller.removeEventListener('scroll', onScroll);
  }, [scrollRef, hidden, hasMoreHistory, loadingMoreHistory, loadMoreError, onLoadMoreHistory]);

  // A question card is answerable only while it answers the latest user turn.
  const { lastUserIndex, lastUserTurnId } = useMemo(() => {
    let idx = -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]?.kind === 'user') {
        idx = i;
        break;
      }
    }
    const last = idx >= 0 ? messages[idx] : undefined;
    return {
      lastUserIndex: idx,
      lastUserTurnId: last?.kind === 'user' ? (last.turnId ?? null) : null,
    };
  }, [messages]);
  const offset = messages.length - shown.length;

  const runById = useMemo(() => {
    const map = new Map<string, RunDto>();
    for (const run of runs) map.set(run.id, run);
    return map;
  }, [runs]);

  const { roundByRun, summaryRuns } = useMemo(() => {
    const byRun = new Map<string, PanelRoundDto>();
    const summaries = new Set<string>();
    for (const round of rounds ?? []) {
      if (round.firstRunId) byRun.set(round.firstRunId, round);
      if (round.summaryRunId) summaries.add(round.summaryRunId);
    }
    return { roundByRun: byRun, summaryRuns: summaries };
  }, [rounds]);

  // Dedupe live/queued items against committed messages so a run transitioning
  // into `messages` never paints twice for a frame.
  const committedRunIds = useMemo(() => {
    const ids = new Set<string>();
    for (const message of messages) {
      if (message.kind === 'assistant' && message.runId) ids.add(message.runId);
    }
    return ids;
  }, [messages]);
  const queuedReady = displayQueue.filter((answer) => !committedRunIds.has(answer.runId));
  const queuedReadyIds = new Set(queuedReady.map((answer) => answer.runId));
  const livePending = pendingAnswers.filter(
    (answer) => !committedRunIds.has(answer.runId) && !queuedReadyIds.has(answer.runId),
  );
  const liveItemCount = livePending.length + dispatchedTasks.length;
  const lastCommittedKind =
    queuedReady.length > 0
      ? 'assistant'
      : shown.length > 0
        ? shown[shown.length - 1]!.kind
        : null;
  // Separate the live-running zone whenever multiple agents are in flight or a
  // sibling already committed above a still-running answer, so commit-order
  // placement cannot look like the live agent is replying to a newer message.
  const showLiveDivider =
    liveItemCount > 0 && (liveItemCount > 1 || lastCommittedKind === 'assistant');

  return (
    <div className="transcript">
      {hidden > 0 ? (
        <button
          className="btn ghost load-earlier"
          onClick={() => {
            captureTopAnchor('local');
            setLimit((value) => value + PAGE);
          }}
        >
          显示更早的 {hidden} 条
        </button>
      ) : loadingMoreHistory ? (
        <div className="btn ghost load-earlier" aria-live="polite">
          正在加载更早消息…
        </div>
      ) : loadMoreError && onLoadMoreHistory ? (
        <button
          className="btn ghost load-earlier"
          onClick={() => {
            captureTopAnchor('server');
            onLoadMoreHistory();
          }}
        >
          {loadMoreError}，点击重试
        </button>
      ) : hasMoreHistory && onLoadMoreHistory ? (
        <button
          className="btn ghost load-earlier"
          onClick={() => {
            captureTopAnchor('server');
            onLoadMoreHistory();
          }}
        >
          加载更早消息
        </button>
      ) : null}
      {shown.map((message, index) => {
        const runId = message.kind === 'assistant' ? (message.runId ?? null) : null;
        const run = runId ? runById.get(runId) : undefined;
        const round = runId ? roundByRun.get(runId) : undefined;
        // The digest is rendered inside the divider, not as a second bubble.
        const hideSummary = runId ? summaryRuns.has(runId) : false;
        return (
          <Fragment key={message.id}>
            {round && <RoundDivider round={round} />}
            {!hideSummary &&
              (message.kind === 'divider' ? (
                <div className="transcript-context-divider" role="separator">
                  <span>{message.label}</span>
                  {message.at !== undefined && (
                    <time>{formatMessageTime(message.at)}</time>
                  )}
                </div>
              ) : message.kind === 'user' ? (
                <UserRow
                  id={message.id}
                  text={message.text}
                  attachmentIds={message.attachmentIds}
                  at={message.at}
                  onQuote={onQuote}
                  onResend={onResend}
                  resendDisabled={resendDisabled}
                />
              ) : (
                <AssistantRow
                  message={message}
                  run={run}
                  agentNames={agentNames}
                  showSpeakerName={showSpeakerName}
                  leaderAgentId={leaderAgentId}
                  interactive={
                    interactive &&
                    questionInteractive({
                      index: offset + index,
                      lastUserIndex,
                      runTurnId: run?.turnId ?? null,
                      lastUserTurnId,
                    })
                  }
                  onQuote={onQuote}
                  onForward={onForward}
                />
              ))}
          </Fragment>
        );
      })}

      {/* Just-finished room answers waiting their short display slot. */}
      {queuedReady.map((answer) => (
        <AssistantRow
          key={`queue-${answer.runId}`}
          message={answer.message}
          run={runById.get(answer.runId)}
          agentNames={agentNames}
          showSpeakerName={showSpeakerName}
          leaderAgentId={leaderAgentId}
          interactive={interactive}
          onQuote={onQuote}
          onForward={onForward}
        />
      ))}

      {showLiveDivider && (
        <div className="transcript-live-divider" role="separator">
          <span>{liveItemCount > 1 ? `进行中 · ${liveItemCount} 个 Bot` : '进行中'}</span>
        </div>
      )}

      {/* Active room answers: rendered inline with collapsed live traces. */}
      {livePending.map((answer) => (
        <AssistantRow
          key={`live-${answer.runId}`}
          message={answer.message}
          run={runById.get(answer.runId)}
          agentNames={agentNames}
          showSpeakerName={showSpeakerName}
          leaderAgentId={leaderAgentId}
          interactive={interactive}
          taskId={answer.taskId ?? null}
          onCancelTask={interactive ? onCancelTask : undefined}
        />
      ))}

      {/* Queued tasks acknowledged by the daemon before their first frame arrives. */}
      {dispatchedTasks.map((task) => {
        const speaker = agentNames?.get(task.agentId) ?? 'Bot';
        const avatarText = speaker.trim().slice(0, 1).toUpperCase() || 'AI';
        const avatarColor = agentColor(task.agentId || speaker);
        const alreadyLive =
          livePending.some((answer) => answer.agentId === task.agentId) ||
          messages.some(
            (message) =>
              message.kind === 'assistant' && message.agentId === task.agentId && !message.done,
          );
        return (
          <div className="msg assistant chat-message live-placeholder" key={`task-${task.taskId}`}>
            {showSpeakerName && (
              <div className="msg-avatar" style={{ background: avatarColor }} aria-hidden="true">
                {avatarText}
              </div>
            )}
            <div className="assistant-body">
              <div className="assistant-head-row">
                {showSpeakerName && (
                  <div className="msg-speaker">
                    <span className="msg-speaker-dot" style={{ background: avatarColor }} />
                    {speaker}
                  </div>
                )}
                {interactive && onCancelTask && (
                  <button
                    type="button"
                    className="btn ghost tiny trace-stop-btn"
                    title="只取消这个排队中的任务，其他 Bot 继续"
                    onClick={() => onCancelTask(task.taskId)}
                  >
                    停止
                  </button>
                )}
              </div>
              <div className="trace-root-static">
                <span className="pending-answer-dot trace-live-dot" aria-hidden="true" />
                <span className="trace-root-primary">
                  {alreadyLive ? '排队中，等待当前回答结束…' : '已收到任务，准备回答…'}
                </span>
              </div>
            </div>
          </div>
        );
      })}

      {turnSending && (
        <div className="transcript-sending">
          <span className="pending-answer-dot trace-live-dot" aria-hidden="true" />
          <span>{hasSession ? '正在发送…' : '正在创建会话…'}</span>
        </div>
      )}
    </div>
  );
}

/** Round separator in a cabinet meeting; the digest lives here, not in a bubble. */
const RoundDivider = memo(function RoundDivider({ round }: { round: PanelRoundDto }) {
  const title = roundDividerTitle(round);
  return (
    <div className="cabinet-round-divider" data-round={round.round} data-nav-id={`round:${round.round}`}>
      <span className="cabinet-round-divider-title">{title}</span>
      <span className="cabinet-round-divider-meta">
        {round.done}/{round.total} 完成
        {round.failed > 0 ? ` · ${round.failed} 人失败` : ''}
      </span>
      {round.usage && (
        <span className="cabinet-round-divider-usage">{formatPanelUsage(round.usage)}</span>
      )}
      {round.summary && <div className="cabinet-round-summary">{round.summary}</div>}
    </div>
  );
});

/** Hover-revealed copy affordance, in place of the mobile long-press. */
function CopyButton({ text, className = '' }: { text: string; className?: string }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <button
      className={`icon-btn copy ${className}`}
      title="复制"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => setCopied(true));
      }}
    >
      <Icon name={copied ? 'check' : 'copy'} size={14} />
    </button>
  );
}

const UserRow = memo(function UserRow({
  id,
  text,
  attachmentIds,
  at,
  onQuote,
  onResend,
  resendDisabled = false,
}: {
  id: string;
  text: string;
  attachmentIds?: string[];
  at: number | undefined;
  onQuote?(author: string | null, text: string): void;
  onResend?(text: string, attachmentIds?: string[]): void;
  resendDisabled?: boolean;
}) {
  const { menu, open, close } = useContextMenu();
  const sentAt =
    at === undefined || !Number.isFinite(at) || at <= 0
      ? null
      : { label: formatMessageTime(at), iso: new Date(at).toISOString() };
  return (
    <div className="msg user" data-msg-id={id} data-nav-id={id}>
      <div className="user-stack">
        {attachmentIds && attachmentIds.length > 0 && (
          <AttachmentThumbs ids={attachmentIds} />
        )}
        <div className="bubble">{text}</div>
        {sentAt && (
          <time className="msg-time" dateTime={sentAt.iso}>
            {sentAt.label}
          </time>
        )}
      </div>
      <div className="msg-actions">
        <CopyButton text={text} />
        {(onQuote || onResend) && (
          <button
            className="icon-btn"
            title="更多操作"
            aria-label="更多操作"
            onClick={(event) =>
              open(event, [
                ...(onQuote ? [{ id: 'quote', label: '引用', run: () => onQuote('我', text) }] : []),
                ...(onResend
                  ? [
                      {
                        id: 'resend',
                        label: '重发',
                        disabled: resendDisabled,
                        run: () => onResend(text, attachmentIds),
                      },
                    ]
                  : []),
              ])
            }
          >
            <Icon name="more" size={14} />
          </button>
        )}
      </div>
      <ContextMenu menu={menu} onClose={close} />
    </div>
  );
});

export const AssistantRow = memo(function AssistantRow({
  message,
  run,
  agentNames,
  showSpeakerName = true,
  leaderAgentId = null,
  interactive = true,
  taskId = null,
  onCancelTask,
  onQuote,
  onForward,
}: {
  message: Extract<ChatMessage, { kind: 'assistant' }>;
  run?: RunDto;
  agentNames?: Map<string, string>;
  showSpeakerName?: boolean;
  leaderAgentId?: string | null;
  /** False for a historical/read-only view where answering is not possible. */
  interactive?: boolean;
  /** Room task id while live, used for an inline per-agent stop button. */
  taskId?: string | null;
  onCancelTask?(taskId: string): void;
  /** Put this answer into the composer as a quote. */
  onQuote?(author: string | null, text: string): void;
  /** Forward this answer to another session. */
  onForward?(author: string | null, text: string): void;
}) {
  const { menu, open, close } = useContextMenu();
  const id = message.id;
  const live = !message.done;
  const { traceBlocks, outsideItems, hasTrace } = splitAssistantContent(message.blocks);

  const speaker =
    message.agentName ?? (message.agentId ? agentNames?.get(message.agentId) : undefined);
  const memberNames = agentNames ? [...agentNames.values()] : [];
  // Any member in a room may hand off with a line-start @ (leader → member,
  // member → member at depth 2); in a 1:1 the single speaker keeps the old rule.
  const summonsAllowed = message.agentId === leaderAgentId || memberNames.length > 1;

  // Prose keeps its chronological place around the question cards, so summon
  // lines are stripped per segment rather than from one joined string.
  const summons: string[] = [];
  const bubbleItems = outsideItems.flatMap((item) => {
    if (item.kind !== 'text' || !summonsAllowed) return [item];
    const { body, summons: found } = splitSummonLines(item.text, memberNames);
    summons.push(...found);
    return body.trim() === '' ? [] : [{ ...item, text: body }];
  });
  const copyBody = bubbleItems
    .filter((item): item is Extract<typeof item, { kind: 'text' }> => item.kind === 'text')
    .map((item) => item.text)
    .join('\n\n');

  const hasBubbleContent =
    bubbleItems.length > 0 || Boolean(message.error);
  const hasAnyTrace = hasTrace || (message.todos?.length ?? 0) > 0;
  const showTrace = hasAnyTrace || live;
  const showEmptyFallback = !live && !hasAnyTrace && !hasBubbleContent && summons.length === 0;
  const showMainRow = showTrace || hasBubbleContent || showEmptyFallback;

  /**
   * An ask is inert once the daemon settled it (`answerStatus`) or once a
   * blocking ask's run ended (the permission id is dead). A headless-runtime
   * ask has no permission id: its answer is a continuation turn, so it stays
   * open for the turn it belongs to.
   */
  const questionClosed = (block: {
    permissionId?: string | null;
    answered: boolean;
    answerStatus?: 'allowed' | 'denied' | 'timed_out' | null;
  }): boolean =>
    Boolean(block.answerStatus) ||
    (Boolean(block.permissionId) && message.done && !block.answered);

  const avatarText = (speaker ?? 'AI').trim().slice(0, 1).toUpperCase() || 'AI';
  const avatarColor = agentColor(message.agentId ?? speaker ?? 'AI');
  const startedAt = message.startedAt ?? run?.startedAt ?? null;
  const endedAt = message.endedAt ?? run?.endedAt ?? null;
  const traceKey = message.runId ?? id;

  return (
    <>
      {showMainRow && (
        <div
          className={`msg assistant chat-message${live ? ' live' : ''}`}
          data-msg-id={id}
        >
          {/* Shown for a single agent too: the same layout as a room, and an
              answer with no avatar there reads to the user as a bug. */}
          {showSpeakerName && (
            <div className="msg-avatar" style={{ background: avatarColor }} aria-hidden="true">
              {avatarText}
            </div>
          )}
          <div className="assistant-body">
            {(showSpeakerName && speaker) || (live && taskId && onCancelTask) ? (
              <div className="assistant-head-row">
                {showSpeakerName && speaker && (
                  <div className="msg-speaker">
                    <span className="msg-speaker-dot" style={{ background: avatarColor }} />
                    {speaker}
                  </div>
                )}
                {live && taskId && onCancelTask && (
                  <button
                    type="button"
                    className="btn ghost tiny trace-stop-btn"
                    title="只停止这个 Bot 的回答，其他任务继续"
                    onClick={() => onCancelTask(taskId)}
                  >
                    停止
                  </button>
                )}
              </div>
            ) : null}

            {showTrace && (
              <RunTrace
                traceKey={traceKey}
                traceBlocks={traceBlocks}
                allBlocks={message.blocks}
                todos={message.todos}
                live={live}
                startedAt={startedAt}
                endedAt={endedAt}
              />
            )}

            {(hasBubbleContent || showEmptyFallback) && (
              <div className="assistant-bubble">
                {bubbleItems.map((item) => {
                  switch (item.kind) {
                    case 'text':
                      return <Markdown key={item.key} text={item.text} />;
                    case 'question':
                      return (
                        <QuestionBlock
                          key={item.key}
                          toolUseId={item.block.toolUseId}
                          questions={item.block.questions}
                          answered={item.block.answered}
                          answerStatus={item.block.answerStatus ?? null}
                          answers={item.block.answers ?? null}
                          answerText={item.block.answerText ?? null}
                          permissionId={item.block.permissionId}
                          interactive={interactive}
                          closed={questionClosed(item.block)}
                        />
                      );
                    case 'notice':
                      return (
                        <div key={item.key} className="chat-notice">
                          {item.block.text}
                        </div>
                      );
                  }
                })}
                {message.error && <div className="msg-error">{message.error}</div>}
                {showEmptyFallback && <div className="hint">这次回答没有可见输出。</div>}
              </div>
            )}

            {!live && copyBody && (
              <div className="msg-actions assistant-actions">
                <CopyButton text={copyBody} />
                {onForward && (
                  <button
                    className="icon-btn"
                    title="发送到其他会话"
                    aria-label="发送到其他会话"
                    onClick={() => onForward(speaker ?? 'Bot', copyBody)}
                  >
                    <Icon name="send" size={14} />
                  </button>
                )}
                {onQuote && (
                  <button
                    className="icon-btn"
                    title="更多操作"
                    aria-label="更多操作"
                    onClick={(event) =>
                      open(event, [
                        {
                          id: 'quote',
                          label: '引用',
                          run: () => onQuote(speaker ?? 'Bot', copyBody),
                        },
                      ])
                    }
                  >
                    <Icon name="more" size={14} />
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      <ContextMenu menu={menu} onClose={close} />

      {summons.map((line, index) => (
        <div className="msg assistant chat-message summon-message" key={`${id}-summon-${index}`}>
          {showSpeakerName && (
            <div className="msg-avatar" style={{ background: avatarColor }} aria-hidden="true">
              {avatarText}
            </div>
          )}
          <div className="assistant-body">
            {showSpeakerName && speaker && (
              <div className="msg-speaker">
                <span className="msg-speaker-dot" style={{ background: avatarColor }} />
                {speaker}
              </div>
            )}
            <div className="assistant-bubble summon-bubble">
              <Markdown text={line} />
            </div>
          </div>
        </div>
      ))}
    </>
  );
});

/**
 * 稳定散布色：同一个助手在任何界面都是同一个颜色。
 *
 * 按 id 散列而不是名字 —— 改名不该换颜色，否则用户会以为是另一个人。
 * 与 Android / iOS 用同一套调色板与算法，三端颜色一致。
 */
const AGENT_PALETTE = ['#5B8DEF', '#14B8A6', '#F59E0B', '#EC4899', '#8B5CF6', '#10B981'];

function agentColor(id: string): string {
  let hash = 0;
  for (const ch of id) hash = (hash * 31 + ch.codePointAt(0)!) & 0x7fffffff;
  return AGENT_PALETTE[hash % AGENT_PALETTE.length]!;
}
