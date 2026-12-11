export const RUNTIME_SCHEMA_SQL = `
-- Builtin runtime transcript. One thread per agent run lineage; P3 uses
-- one fixed builtin thread per session, while group chat/subagents can add
-- sibling or child threads without changing this schema.

CREATE TABLE IF NOT EXISTS native_threads (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  parent_thread_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_native_threads_session
  ON native_threads (session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_native_threads_parent
  ON native_threads (parent_thread_id);

CREATE TABLE IF NOT EXISTS native_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL,
  blocks TEXT NOT NULL,
  source TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  source_key TEXT,
  run_id TEXT,
  step INTEGER,
  provider TEXT,
  model TEXT,
  usage TEXT,
  format_version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  UNIQUE (thread_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_native_messages_thread_seq
  ON native_messages (thread_id, seq);
CREATE INDEX IF NOT EXISTS idx_native_messages_context
  ON native_messages (thread_id, source_kind, seq DESC);

CREATE TABLE IF NOT EXISTS native_compactions (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  prev_id TEXT,
  summary TEXT NOT NULL,
  through_seq INTEGER NOT NULL,
  tokens_before INTEGER,
  tokens_after INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (thread_id, through_seq)
);
CREATE INDEX IF NOT EXISTS idx_native_compactions_thread
  ON native_compactions (thread_id, through_seq DESC);

-- Immutable image bytes live under <dataDir>/attachments; SQLite stores
-- metadata and ownership refs only. session_id/run_id stay nullable until
-- the first chat message binds the attachment.
CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  media_type TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  session_id TEXT,
  workspace_id TEXT,
  run_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attachments_session
  ON attachments (session_id, created_at);
`;
