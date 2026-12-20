export const AGENTS_SCHEMA_SQL = `
-- Multi-agent shadow tables (P0).
--
-- These are "shadow" in the DB-migration sense: they are populated
-- (seeded + backfilled + dual-written) but nothing in the request path
-- reads them yet, so a bug here can never break a user. They exist to
-- settle the shape before P1 starts reading from them.
--
-- Shape notes live next to the code that fills them: see src/agents/.
-- ───────────────────────────────────────────────────────────────

-- Agent definitions are workspace-scoped and stateless: the same agent
-- can sit in many rooms, each with its own agent_threads row.
CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  name TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  avatar TEXT,
  kind TEXT NOT NULL,
  runtime TEXT,
  peer_id TEXT,
  remote_agent_id TEXT,
  peer_access TEXT,
  panel_id TEXT,
  model TEXT,
  model_parameters TEXT,
  instructions TEXT NOT NULL DEFAULT '',
  cwd TEXT,
  extra_dirs TEXT,
  read_only INTEGER NOT NULL DEFAULT 0,
  permission_ceiling TEXT NOT NULL DEFAULT 'bypass',
  skills TEXT,
  budget_json TEXT,
  history_retention_days INTEGER,
  heavy INTEGER NOT NULL DEFAULT 0,
  is_implicit INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agents_workspace ON agents (workspace_id, enabled);

-- User-managed MCP servers injected into every runtime. Internal paboot
-- servers are built in code, not rows, so the paboot_ prefix is reserved.
CREATE TABLE IF NOT EXISTS mcp_servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  transport TEXT NOT NULL DEFAULT 'stdio',
  command TEXT,
  args TEXT,
  env TEXT,
  url TEXT,
  headers TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mcp_servers_enabled ON mcp_servers (enabled);

-- Room membership plus the leader flag. Exactly one leader per room.
CREATE TABLE IF NOT EXISTS session_agents (
  session_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  role TEXT NOT NULL,
  added_by TEXT,
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, agent_id)
);
CREATE INDEX IF NOT EXISTS idx_session_agents_agent ON session_agents (agent_id);

-- Per (session, agent) context handle: the runtime's native session id or
-- thread id, plus the snapshot point this thread was built from.
CREATE TABLE IF NOT EXISTS agent_threads (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  backend TEXT NOT NULL,
  native_session_id TEXT,
  native_thread_id TEXT,
  remote_thread_key TEXT,
  cwd TEXT NOT NULL,
  model_snapshot TEXT,
  agent_version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'idle',
  last_seen_seq INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL,
  UNIQUE (session_id, agent_id)
);
CREATE INDEX IF NOT EXISTS idx_agent_threads_agent ON agent_threads (agent_id);

-- One user input = one batch. Tasks run concurrently inside it; the batch
-- itself is not a barrier (03-room.md 4.2).
CREATE TABLE IF NOT EXISTS session_turns (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  prompt TEXT NOT NULL,
  status TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  token_limit INTEGER NOT NULL,
  attachment_ids TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_session_turns_session
  ON session_turns (session_id, created_at DESC);

-- One agent's unit of work. committed_seq ordering lives on messages,
-- not here: a task is visible only once its message is committed.
CREATE TABLE IF NOT EXISTS agent_tasks (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  source TEXT NOT NULL,
  parent_task_id TEXT,
  prompt TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  needs_write INTEGER NOT NULL DEFAULT 0,
  blocked_kind TEXT,
  blocked_value TEXT,
  message_id INTEGER,
  run_id TEXT,
  snapshot_seq INTEGER,
  panel_id TEXT,
  panel_phase TEXT,
  panel_round INTEGER,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  ended_at INTEGER,
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_agent_tasks_session
  ON agent_tasks (session_id, created_at DESC);
-- idx_agent_tasks_panel is created in the migration section below, after
-- ensureColumn adds panel_id: an existing DB's agent_tasks table predates
-- that column, so creating the index here would fail before the ALTER.
CREATE INDEX IF NOT EXISTS idx_agent_tasks_status ON agent_tasks (session_id, status);
CREATE INDEX IF NOT EXISTS idx_agent_tasks_agent ON agent_tasks (agent_id, status);
CREATE INDEX IF NOT EXISTS idx_agent_tasks_run ON agent_tasks (run_id);

-- One cabinet meeting over a normal room session. The orchestrator owns
-- status/phase/round; the session and its messages remain the timeline.
CREATE TABLE IF NOT EXISTS panels (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL UNIQUE,
  workspace_id TEXT NOT NULL,
  turn_id TEXT,
  idea TEXT NOT NULL,
  status TEXT NOT NULL,
  phase TEXT NOT NULL,
  round INTEGER NOT NULL DEFAULT 0,
  max_rounds INTEGER NOT NULL DEFAULT 2,
  config_json TEXT,
  pending_notes TEXT NOT NULL DEFAULT '[]',
  plan_doc_id TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_panels_workspace
  ON panels (workspace_id, updated_at DESC);

-- Reusable cabinet advisors ("班子"). Independent of agents: saving one
-- must not leak a temporary meeting member into the assistant catalogue.
CREATE TABLE IF NOT EXISTS advisor_templates (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  name TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL,
  model TEXT,
  runtime TEXT,
  -- Stable link back to the meeting member this template was saved from.
  source_agent_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_advisor_templates_name
  ON advisor_templates (workspace_id, name);
CREATE INDEX IF NOT EXISTS idx_advisor_templates_workspace
  ON advisor_templates (workspace_id, updated_at DESC);

-- ───────────────────────────────────────────────────────────────
-- Peer / cross-machine sharing (P3).
--
-- exposed_agents is A's authorization: one contract per exposed agent.
-- peers identifies the other daemon; peer_tokens are the guest
-- credentials it presents; peer_invites are one-shot pairing links.
`;
