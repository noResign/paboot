export const SESSION_OVERVIEW_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS session_overview_items (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  content TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'ai',
  author_agent_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_session_overview_session_created
  ON session_overview_items (session_id, created_at ASC, id ASC);
`;
