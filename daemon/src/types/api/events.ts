// Transport contract types: events.
// Re-exported through `types/api.ts`; keep existing imports on that path.

import type { PanelSummaryDto } from './panels.js';
import type { PermissionStatus } from './permissions.js';
import type { SessionOverviewItemDto } from './session-overview.js';
import type { SessionDto } from './sessions.js';

export interface QuestionOption {
  label: string;
  description?: string;
}

export interface QuestionDto {
  /** Blocking answers are keyed by this id (Codex supplies it; builtin adds one). */
  id?: string;
  question: string;
  header?: string;
  multiSelect?: boolean;
  options: QuestionOption[];
}

/**
 * The labels a user picked, keyed by `QuestionDto.id`.
 *
 * Flat on purpose: the wire shape clients *send* nests one level deeper
 * (`{ answers: { id: { answers: [...] } } }`, Codex's protocol), but nothing
 * downstream benefits from that nesting, and a replay payload should be as
 * cheap to read as possible.
 */
export type QuestionAnswers = Record<string, string[]>;

export type NormalizedEvent =
  | {
      /** Room-stream-only transcript fact; never emitted by a runtime. */
      type: 'user_message';
      messageId: number;
      turnId: string | null;
      runId?: string | null;
      commandId: string | null;
      text: string;
      attachmentIds: string[];
      createdAt: number;
    }
  | {
      type: 'status';
      label: string;
      model?: string | null;
      sessionId?: string | null;
      runtime?: string;
      ttftMs?: number;
      terminal?: boolean;
    }
  | { type: 'text_delta'; delta: string }
  /**
   * Legacy: parsers still emit it, but the run service drops it before
   * persistence/broadcast. Kept in the union so old events and older clients
   * stay decodable; clients drive the "thinking" indicator from
   * `thinking_start` instead of rendering this content.
   */
  | { type: 'thinking_delta'; delta: string }
  | { type: 'thinking_start' }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  /**
   * `interrupted` marks a result the daemon synthesized because the run ended
   * with the tool still in flight; the runtime never reported one.
   */
  | { type: 'tool_result'; toolUseId?: string; content: string; isError?: boolean; interrupted?: boolean }
  | {
      type: 'usage';
      usage: unknown;
      costUsd?: number | null;
      durationMs?: number | null;
      stopReason?: string | null;
      isError?: boolean;
      /**
       * How full the context window is right now: the input side of this
       * session's most recent model request, i.e. the number that decides
       * whether the next call triggers compaction.
       *
       * Distinct from `usage` (a monotonically growing per-run total) because
       * this is instantaneous state that can go *down* after a compaction, so
       * it rides alongside the blob rather than inside it. Absent = this frame
       * carries no such information (clients keep the last known value).
       */
      contextTokens?: number | null;
      /**
       * The model's context window capacity, for the denominator. `null` means
       * "occupied is known, capacity is not" — Claude Code never reports it, and
       * guessing a window would show a wrong percentage.
       */
      contextWindow?: number | null;
    }
  | { type: 'turn_end'; stopReason: string }
  /**
   * Builtin auto-compaction summarized older turns before the next model call.
   * Informational only: clients render a lightweight system line so the user
   * knows why the context meter dropped and why early details may be fuzzy.
   */
  | { type: 'context_compacted'; beforeTokens: number; afterTokens: number }
  | { type: 'error'; code?: string; message: string; terminal?: boolean }
  | {
      type: 'permission_request';
      permissionId: string;
      toolName: string;
      toolInput: unknown;
      status: PermissionStatus;
    }
  | {
      type: 'question';
      toolUseId: string;
      questions: QuestionDto[];
      /**
       * Builtin / Codex: the run is blocked on this pending permission. Clients
       * submit structured answers through the permission-decision endpoint
       * (`response: { answers: { <questionId>: { answers: string[] } } }`)
       * instead of sending a new chat message.
       */
      permissionId?: string;
      /**
       * Replay-only: how the question was resolved, written when the permission
       * is decided. Clients render a resolved question as inert, so re-opening
       * a session does not ask it a second time.
       */
      answerStatus?: 'allowed' | 'denied' | 'timed_out';
      /**
       * Replay-only: the labels the user picked, keyed by `QuestionDto.id`.
       *
       * Without this a replayed card can only say "answered" — the user has to
       * re-read the transcript to find out what they actually chose. Absent on
       * questions settled by an older daemon, and on free-text answers (which
       * use `answerText` instead).
       */
      answers?: QuestionAnswers;
      /** Replay-only: the free-text answer, when the user typed one. */
      answerText?: string;
    };

/** One SSE frame: `{ runId, seq, event }`. `seq` is the resume cursor. */
export interface SseFrame {
  runId: string;
  seq: number;
  event: NormalizedEvent;
  /**
   * Room-stream coordinates. Absent on a per-run stream (`/api/runs/:id/stream`),
   * present on the multiplexed one (`/api/sessions/:id/stream`), where they are
   * what lets a client resume with a single number.
   */
  roomSeq?: number;
  /** Which task produced this frame; room stream only. */
  taskId?: string | null;
  /** Which agent produced it; room stream only. */
  agentId?: string | null;
}

/**
 * The subset of a run a session watcher needs to append it to an open
 * transcript without re-reading the whole session.
 */
export interface SessionRunBrief {
  id: string;
  prompt: string;
  attachmentIds: string[];
  startedAt: number;
  status: string;
  /** Set for room tasks: the turn whose question this run answers. */
  turnId?: string | null;
  /** The agent that owns the run; absent on pre-agent daemons. */
  agentId?: string | null;
  /** The room task id, when this run answers a turn. */
  taskId?: string | null;
  /** How the room task was triggered (`leader_default` | `mention` | `summon` | `panel`). */
  taskSource?: string | null;
}

/**
 * A session-scoped hint stream (`GET /api/sessions/:id/events`), separate from
 * a run's event stream: these are not transcript events and are never
 * persisted. A client watching a session uses them to notice work started
 * elsewhere, and reconnects by taking the `state` snapshot as the truth.
 */
export type SessionEvent =
  | { type: 'state'; session: SessionDto }
  | { type: 'run_started'; sessionId: string; run: SessionRunBrief }
  | { type: 'run_finished'; sessionId: string; run: SessionRunBrief }
  | { type: 'session_updated'; sessionId: string; title: string | null }
  /** Cabinet status/round changed; drives meeting notifications. */
  | { type: 'panel_updated'; sessionId: string; panel: PanelSummaryDto }
  /** A member joined/left or the leader changed; refetch the roster. */
  | { type: 'members_changed'; sessionId: string }
  /** Session overview bullet list changed; carries the authoritative snapshot. */
  | { type: 'overview_updated'; sessionId: string; items: SessionOverviewItemDto[] }
