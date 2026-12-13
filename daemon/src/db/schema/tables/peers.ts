export const PEERS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS exposed_agents (
  agent_id      TEXT PRIMARY KEY,
  contract_json TEXT NOT NULL,
  enabled       INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS peers (
  id              TEXT PRIMARY KEY,           -- local connection id (one agent)
  direction       TEXT NOT NULL,              -- in | out
  server_id       TEXT NOT NULL DEFAULT '',   -- the other daemon's serverId
  remote_agent_id TEXT,                       -- outbound: the agent it addresses
  label           TEXT NOT NULL DEFAULT '',
  base_url        TEXT NOT NULL,
  fingerprint     TEXT,
  token_cipher    TEXT,
  last_seen_at    INTEGER,
  created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_peers_direction ON peers (direction, created_at DESC);
-- idx_peers_remote is created after the column migrations below: on a
-- P3.1 database peers predates server_id, so indexing it here fails.

CREATE TABLE IF NOT EXISTS peer_tokens (
  id           TEXT PRIMARY KEY,
  peer_id      TEXT NOT NULL,
  token_hash   TEXT NOT NULL,
  scopes       TEXT NOT NULL DEFAULT '[]',
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER,
  revoked_at   INTEGER,
  last_used_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_peer_tokens_peer ON peer_tokens (peer_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_peer_tokens_hash ON peer_tokens (token_hash);

CREATE TABLE IF NOT EXISTS peer_invites (
  id          TEXT PRIMARY KEY,
  token_hash  TEXT NOT NULL,
  agent_ids   TEXT NOT NULL,               -- JSON array
  expires_at  INTEGER NOT NULL,
  single_use  INTEGER NOT NULL DEFAULT 1,
  consumed_at INTEGER,
  created_at  INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_peer_invites_hash ON peer_invites (token_hash);

-- B-generated thread key -> the hidden session on this machine. One row
-- per (peer, key); the agent is stored so a key cannot be replayed
-- against a different exposed agent.
CREATE TABLE IF NOT EXISTS peer_threads (
  peer_id    TEXT NOT NULL,
  thread_key TEXT NOT NULL,
  agent_id   TEXT NOT NULL,
  session_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (peer_id, thread_key)
);
CREATE INDEX IF NOT EXISTS idx_peer_threads_session ON peer_threads (session_id);

`;
