/** Database row types for agents, room membership and agent tasks. */

/** Minimal shape of an `agents` row. P1 grows the domain model on top of it. */
export interface AgentRow {
  id: string;
  workspace_id: string;
  name: string;
  summary: string;
  avatar: string | null;
  kind: 'builtin' | 'runtime' | 'peer';
  runtime: string | null;
  peer_id: string | null;
  remote_agent_id: string | null;
  peer_access?: 'read' | 'write' | null;
  /** Set for ephemeral cabinet members; hidden from the normal assistant catalogue. */
  panel_id: string | null;
  model: string | null;
  model_parameters: string | null;
  instructions: string;
  cwd: string | null;
  extra_dirs: string | null;
  read_only: number;
  permission_ceiling: string;
  skills: string | null;
  budget_json: string | null;
  /** Per-Bot 1:1 chat auto-pruning window (days); null = keep forever. */
  history_retention_days?: number | null;
  /** Key of the template bot definition that originally seeded this agent. */
  template_bot_key?: string | null;
  /** Built-in system role (e.g. `space_manager`); null for ordinary/template bots. */
  system_role?: string | null;
  heavy: number;
  is_implicit: number;
  enabled: number;
  version: number;
  created_at: number;
  updated_at: number;
}

export interface SessionAgentRow {
  session_id: string;
  agent_id: string;
  role: 'leader' | 'member';
  added_by: string | null;
  joined_at: number;
}

export interface AgentThreadRow {
  id: string;
  session_id: string;
  agent_id: string;
  backend: string;
  native_session_id: string | null;
  native_thread_id: string | null;
  remote_thread_key: string | null;
  cwd: string;
  model_snapshot: string | null;
  agent_version: number;
  status: string;
  last_seen_seq: number;
  created_at: number;
  last_used_at: number;
}

/** Where a task came from. `relay`/`summon` arrive with the room features. */
export type AgentTaskSource =
  | 'mention'
  | 'leader_default'
  | 'summon'
  | 'reply'
  | 'steering'
  | 'summarize'
  | 'panel';

export interface TurnRow {
  id: string;
  session_id: string;
  prompt: string;
  /** running | done | failed */
  status: string;
  input_tokens: number;
  token_limit: number;
  created_at: number;
  ended_at: number | null;
  /** Client-supplied idempotency key; a retry with the same key reuses the turn. */
  command_id?: string | null;
  /** JSON array of image attachment ids shared by every task in this turn. */
  attachment_ids: string;
}

export interface AgentTaskRow {
  id: string;
  session_id: string;
  turn_id: string;
  agent_id: string;
  source: string;
  parent_task_id: string | null;
  prompt: string;
  /** queued | running | done | failed | cancelled */
  status: string;
  needs_write: number;
  blocked_kind: string | null;
  blocked_value: string | null;
  message_id: number | null;
  run_id: string | null;
  snapshot_seq: number | null;
  /** Cabinet meeting that created this task; null for ordinary room work. */
  panel_id: string | null;
  panel_phase: string | null;
  panel_round: number | null;
  created_at: number;
  started_at: number | null;
  ended_at: number | null;
  error: string | null;
}
