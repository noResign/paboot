import type { ContextUsage } from '../../../../shared/format';
import type { PermissionStatus, QuestionAnswers, QuestionDto, RunDto } from '../../../../shared/contract';

/** One ordered piece of an assistant turn, in the order the runtime produced it. */
export type ContentBlock =
  | { kind: 'text'; text: string }
  /** Thinking card: content is never sent, so it only carries its live state. */
  | { kind: 'thinking'; active: boolean }
  | {
      kind: 'tool';
      id: string;
      name: string;
      input: unknown;
      result: string | null;
      isError: boolean;
      /** The run ended with the tool in flight — distinct from "failed". */
      interrupted: boolean;
      running: boolean;
    }
  | {
      kind: 'question';
      toolUseId: string;
      questions: QuestionDto[];
      /** The user sent an answer from this client. */
      answered: boolean;
      /** Replay: how the daemon settled the question; any value makes it inert. */
      answerStatus?: 'allowed' | 'denied' | 'timed_out' | null;
      /**
       * Replay: what the user picked, keyed by `QuestionDto.id`. Without it a
       * settled card can only say "answered", so the user has to re-read the
       * transcript to see their own choice.
       */
      answers?: QuestionAnswers | null;
      /** Replay: the free-text answer, when one was typed instead of picking. */
      answerText?: string | null;
      /** Builtin blocking question: answer through the permission endpoint. */
      permissionId?: string | null;
    }
  /** System notice (auto-compaction); not model output. */
  | { kind: 'notice'; text: string };

export interface UsageInfo {
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
}

export type ChatMessage =
  /** `at` is the send time (epoch ms); absent on pre-timestamp histories. */
  | {
      kind: 'user';
      id: string;
      text: string;
      runId?: string;
      /** The room turn this question started; several runs answer it. */
      turnId?: string | null;
      /** Client idempotency key, used to reconcile the optimistic bubble with the room frame. */
      commandId?: string | null;
      /** Durable daemon message id; absent only on a local optimistic bubble. */
      serverMessageId?: number;
      at?: number;
      attachmentIds?: string[];
    }
  | {
      kind: 'assistant';
      id: string;
      blocks: ContentBlock[];
      usage: UsageInfo | null;
      error: string | null;
      done: boolean;
      /** Which run produced this answer; room frames route by it. */
      runId?: string | null;
      /** Room task behind this run; preserved across displayQueue drain for turn reconciliation. */
      taskId?: string | null;
      /**
       * 谁说的。null / undefined = 未知（老 daemon 历史，或单聊里唯一的那个）。
       *
       * 群聊里靠它区分发言人 —— 一条时间线，不分栏也不分标签页：切开会打断
       * 「A 说完 B 接话」的因果。
       */
      agentId?: string | null;
      /** 显示名；由成员名册解析，避免每条消息各带一份。 */
      agentName?: string | null;
      /** Run timestamps (epoch ms) for elapsed duration in the inline trace header. */
      startedAt?: number | null;
      endedAt?: number | null;
      /** Per-run task checklist captured from `TodoWrite` / plan updates. */
      todos?: TodoItem[];
    }
  | {
      kind: 'divider';
      id: string;
      label: string;
      at?: number;
    };

/** A room answer that has not committed yet — shown above the composer. */
export interface PendingAnswer {
  runId: string;
  agentId: string | null;
  /** Room task behind this run; known once a frame names it, used for a lone stop. */
  taskId?: string | null;
  message: Extract<ChatMessage, { kind: 'assistant' }>;
}

export interface TodoItem {
  content: string;
  status: string;
}

/**
 * A pending approval, as it arrives in the run's frame stream. Deliberately not
 * `PermissionDto`: the frame carries only these fields, and `runId` is the one
 * the client needs to answer on.
 */
export interface PendingPermission {
  permissionId: string;
  runId: string;
  toolName: string;
  toolInput: unknown;
  status: PermissionStatus;
}

export interface PermissionState {
  active: PendingPermission | null;
  queue: PendingPermission[];
  /** Ids ever seen for this stream — how we dedupe replays after a reconnect. */
  seenIds: string[];
  submitting: boolean;
  /** `bad_response` belongs to the current popup and must not follow the next. */
  inputError: string | null;
}

export type ChatPhase = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'settled' | 'gaveup';

export interface ChatSessionState {
  key: string;
  /** Which daemon this chat belongs to — half of the state key. */
  connectionId: string;
  sessionId: string | null;
  /** The workspace the session belongs to; `@` candidates come from here. */
  workspaceId: string | null;
  title: string | null;
  /** Server-side recency, used to notice runs finished while disconnected. */
  lastActiveAt: number | null;
  cwd: string | null;
  runtime: string | null;
  permissionMode: string | null;
  /** `'peer'` = a hidden shared run; the exposing side watches it read-only. */
  purpose?: string | null;
  /** Non-null when this session is locked to a 1:1 direct chat with one Bot. */
  directAgentId?: string | null;
  /** Display name of `directAgentId`, carried on the session DTO. */
  directAgentName?: string | null;
  /** Memory capture/injection mode; null = older daemon / unknown. */
  memoryMode?: 'normal' | 'no_injection' | 'off' | null;
  /** Explicit model for subsequent runs; null = the machine's CLI default. */
  model: string | null;
  /** Generic model knobs (e.g. reasoningEffort); empty = defaults. */
  modelParameters: Record<string, string>;
  messages: ChatMessage[];
  /**
   * Who answers as the room's main speaker.
   *
   * The leader's run streams straight into the transcript; every other agent's
   * answer waits in the pending area above the composer until it commits.
   */
  leaderAgentId: string | null;
  /**
   * Answers still being produced by a room run.
   *
   * They are deliberately **not** in `messages`: the timeline is commit-order
   * only. A card moves in when its run reaches a terminal state, so it can
   * never be reshuffled by a slower sibling. Key = run id.
   */
  /** A turn POST is in flight, or the room stream is being opened for it. */
  turnSending: boolean;
  /** Tasks acknowledged by `/turns` that have not emitted their first frame. */
  dispatchedTasks: { taskId: string; agentId: string }[];
  pendingAnswers: PendingAnswer[];
  /**
   * Completed agent messages waiting for a presentation slot.
   *
   * Display is decoupled from execution: an answer another agent is still
   * streaming in the assistant tab does not hold this queue. It waits only for
   * an answer the transcript itself is still writing, then reveals queued
   * messages one at a time (commit order). User messages bypass it entirely.
   */
  displayQueue: PendingAnswer[];
  /** The session's runs, newest last. */
  runs: RunDto[];
  runId: string | null;
  /** The open run stream, if this chat is attached to one. */
  streamId: string | null;
  /** The session watch (`/api/sessions/:id/events`), independent of any run. */
  sessionStreamId: string | null;
  /** The room stream (`/api/sessions/:id/stream`) for a multi-agent session. */
  roomStreamId: string | null;
  /** Last room position applied; a re-opened room resumes after it. */
  roomCursor: number | null;
  phase: ChatPhase;
  error: string | null;
  historyLoading: boolean;
  /** True when the daemon holds older messages before the currently loaded slice. */
  hasMoreHistory: boolean;
  /** `committed_seq` cursor for loading the next older page. */
  nextBeforeSeq: number | null;
  /** True while an older history page is being fetched. */
  loadingMoreHistory: boolean;
  /** Transient error shown in the top history-load bar; cleared on retry. */
  loadMoreError: string | null;
  /** Increments on each successful prepend so the scroll container can keep its anchor. */
  prependNonce: number;
  /** True once the user has loaded at least one older history page in this session. */
  loadedOlderPages: boolean;
  /** Session-level occupancy; reset on session switch, never on reconnect. */
  contextUsage: ContextUsage | null;
  todos: TodoItem[];
  permissions: PermissionState;
  /** Non-null while this is a new session that `POST /api/chat` has yet to create. */
  pendingNew: {
    runtime: string | null;
    workspaceId: string | null;
    permissionMode: string;
    /** Direct chat: the Bot locked to this 1:1 session. */
    agentId?: string | null;
    agentName?: string | null;
  } | null;
}

export function emptyPermissions(): PermissionState {
  return { active: null, queue: [], seenIds: [], submitting: false, inputError: null };
}

export function emptyChat(key: string, connectionId: string): ChatSessionState {
  return {
    key,
    connectionId,
    sessionId: null,
    workspaceId: null,
    title: null,
    lastActiveAt: null,
    cwd: null,
    runtime: null,
    permissionMode: null,
    purpose: null,
    directAgentId: null,
    directAgentName: null,
    model: null,
    modelParameters: {},
    messages: [],
    leaderAgentId: null,
    turnSending: false,
    dispatchedTasks: [],
    pendingAnswers: [],
    displayQueue: [],
    runs: [],
    runId: null,
    streamId: null,
    sessionStreamId: null,
    roomStreamId: null,
    roomCursor: null,
    phase: 'idle',
    error: null,
    historyLoading: false,
    hasMoreHistory: false,
    nextBeforeSeq: null,
    loadingMoreHistory: false,
    loadMoreError: null,
    prependNonce: 0,
    loadedOlderPages: false,
    contextUsage: null,
    todos: [],
    permissions: emptyPermissions(),
    pendingNew: null,
  };
}
