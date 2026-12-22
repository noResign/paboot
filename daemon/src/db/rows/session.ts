/** Database row types for sessions, messages, runs, events and grants. */

export interface SessionRow {
  id: string;
  runtime: string;
  /** `chat` for agent sessions, `command` for the hidden sessions behind command tasks. */
  kind: string;
  /**
   * The provider's own session handle: a Claude session id or a Codex thread
   * id. Name it for the role, not the provider — `runtime` already says which.
   */
  native_session_id: string | null;
  workspace_id: string | null;
  permission_mode: string;
  /** Chosen at creation; `null` means the runtime's own default. */
  model: string | null;
  /** JSON object of generic model parameters (e.g. `{"reasoningEffort":"high"}`). */
  model_parameters: string | null;
  cwd: string;
  title: string | null;
  /** `task_config` for the per-workspace AI authoring chat; NULL otherwise. */
  purpose: string | null;
  /** Set when created as a 1:1 direct chat with a defined Bot (no group expansion). */
  direct_agent_id?: string | null;
  /** High-water mark for `events.room_seq` preserved across history pruning. */
  room_seq_floor?: number;
  /** High-water mark for `messages.committed_seq` preserved across history pruning/clearing. */
  committed_seq_floor?: number;
  /** Implementation session bound to a `kind='plan'` knowledge document. */
  plan_id?: string | null;
  /** Parent session that delegated this child session (e.g. space manager). */
  parent_session_id?: string | null;
  /** Batch identifier grouping sibling child sessions for automatic parent summary. */
  delegation_batch_id?: string | null;
  /** `normal` | `no_injection` | `off`; capture/injection policy. */
  memory_mode: string;
  /**
   * Messages at or below this id are before the current capture window. Set
   * when a session transitions out of `off`, so disabled-period messages are
   * never retroactively captured.
   */
  memory_capture_after_message_id: number;
  created_at: number;
  last_active_at: number;
}

export interface MessageRow {
  id: number;
  session_id: string;
  role: string;
  content: string;
  created_at: number;
  /** Who said it; NULL for the user, legacy rows, and single-agent daemons. */
  agent_id?: string | null;
  turn_id?: string | null;
  task_id?: string | null;
  /** Timeline position; NULL until the message is final. */
  committed_seq?: number | null;
  /** `'peer'` when the text came from another daemon; NULL for local/legacy. */
  source?: string | null;
}

/** Cumulative usage reported by a run's final usage frame (best effort). */
export interface RunUsage {
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  durationMs: number | null;
}

export interface RunRow {
  id: string;
  session_id: string;
  runtime: string;
  model: string | null;
  model_parameters: string | null;
  status: string;
  prompt: string;
  /** JSON array of AttachmentDto ids admitted with this run. */
  attachment_ids: string;
  started_at: number;
  ended_at: number | null;
  exit_code: number | null;
  error: string | null;
  command_id: string | null;
  /** Set when the run was started by a scheduled task. */
  task_id: string | null;
  /** `user` | `scheduled` | `run_now` | `peer`. */
  trigger: string;
  /** Permission mode actually used for this run. */
  permission_mode: string | null;
  /** The agent that owned this run; NULL for legacy/scheduled runs. */
  agent_id?: string | null;
  thread_id?: string | null;
  turn_id?: string | null;
  /** The peer this run talks to; NULL for local runs. */
  peer_id?: string | null;
  /** B-side idempotency key for a peer run. */
  client_run_id?: string | null;
  /** A-side run id of the remote execution. */
  remote_run_id?: string | null;
  /** Once remote content entered this run, risky local tools require a new boundary. */
  untrusted_input?: number;
}

export interface EventRow {
  id: number;
  run_id: string;
  seq: number;
  type: string;
  payload: string;
  created_at: number;
  /** Room-stream coordinates; NULL for frames that never reached a room. */
  session_id?: string | null;
  room_seq?: number | null;
}

export interface PermissionGrantRow {
  session_id: string;
  tool_name: string;
  created_at: number;
}
