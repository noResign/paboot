/**
 * `memory.db` schema v2 (Memory v2 clean rebuild).
 *
 * Independent from the main database: no cross-database foreign keys, only id
 * references. Opening a v1 database drops the legacy 19-table graph and creates
 * the clean v2 8-table model (+ session L1 snapshot cache). K2 document mirrors
 * are immediately repopulated from the filesystem by `MemoryKnowledgeIndexer`.
 */
export const MEMORY_SCHEMA_VERSION = 3;

export const LEGACY_MEMORY_DROP_SQL = `
DROP TABLE IF EXISTS mem_search;
DROP TABLE IF EXISTS mem_document_chunks;
DROP TABLE IF EXISTS mem_document_links;
DROP TABLE IF EXISTS mem_documents;
DROP TABLE IF EXISTS mem_mutes;
DROP TABLE IF EXISTS mem_state;
DROP TABLE IF EXISTS mem_ops;
DROP TABLE IF EXISTS mem_tombstones;
DROP TABLE IF EXISTS mem_feedback;
DROP TABLE IF EXISTS mem_narratives;
DROP TABLE IF EXISTS mem_loops;
DROP TABLE IF EXISTS mem_episode_entities;
DROP TABLE IF EXISTS mem_episodes;
DROP TABLE IF EXISTS mem_claim_duplicates;
DROP TABLE IF EXISTS mem_claim_evidence;
DROP TABLE IF EXISTS mem_claims;
DROP TABLE IF EXISTS mem_entity_links;
DROP TABLE IF EXISTS mem_entities;
DROP TABLE IF EXISTS mem_session_summaries;
DROP TABLE IF EXISTS mem_observations;
DROP TABLE IF EXISTS mem_item_evidence;
DROP TABLE IF EXISTS mem_items;
DROP TABLE IF EXISTS mem_session_snapshots;
DROP TABLE IF EXISTS mem_sources;
`;

export const MEMORY_SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS mem_sources (
  id            TEXT PRIMARY KEY,
  scope         TEXT NOT NULL,
  workspace_id  TEXT,
  end_id        TEXT,
  kind          TEXT NOT NULL,
  source_table  TEXT,
  session_id    TEXT,
  run_id        TEXT,
  message_id    INTEGER,
  occurred_at   INTEGER NOT NULL,
  content       TEXT NOT NULL,
  content_hash  TEXT NOT NULL,
  meta_json     TEXT NOT NULL DEFAULT '{}',
  sensitivity   TEXT NOT NULL DEFAULT 'normal',
  status        TEXT NOT NULL DEFAULT 'pending',
  created_at    INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_mem_sources_key
  ON mem_sources(scope, COALESCE(end_id, ''), COALESCE(session_id, ''), COALESCE(source_table, ''),
                 COALESCE(CAST(message_id AS TEXT), content_hash));
CREATE INDEX IF NOT EXISTS ix_mem_sources_scope_status
  ON mem_sources(scope, end_id, status, occurred_at);

CREATE TABLE IF NOT EXISTS mem_items (
  id            TEXT PRIMARY KEY,
  scope         TEXT NOT NULL,
  end_id        TEXT,
  agent_id      TEXT,
  category      TEXT NOT NULL,
  topic_key     TEXT NOT NULL,
  content       TEXT NOT NULL,
  keywords_json TEXT NOT NULL DEFAULT '[]',
  authority     TEXT NOT NULL DEFAULT 'derived'
                CHECK (authority IN ('derived', 'user_confirmed')),
  share_class   TEXT
                CHECK (
                  (scope = 'user' AND share_class IN ('portable', 'personal', 'life_only'))
                  OR (scope <> 'user' AND share_class IS NULL)
                ),
  promoted_from TEXT,
  confidence    REAL NOT NULL DEFAULT 0.8,
  importance    REAL NOT NULL DEFAULT 0.6,
  sensitivity   TEXT NOT NULL DEFAULT 'normal'
                CHECK (sensitivity IN ('normal', 'private')),
  status        TEXT NOT NULL DEFAULT 'active'
                CHECK (status IN ('active', 'archived')),
  hit_count     INTEGER NOT NULL DEFAULT 0,
  last_used_at  INTEGER,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_mem_items_active_topic
  ON mem_items(scope, COALESCE(agent_id, ''), category, topic_key) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS ix_mem_items_scope
  ON mem_items(scope, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS ix_mem_items_agent
  ON mem_items(agent_id) WHERE agent_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS mem_item_evidence (
  item_id   TEXT NOT NULL,
  source_id TEXT NOT NULL,
  quote     TEXT,
  PRIMARY KEY (item_id, source_id)
);
CREATE INDEX IF NOT EXISTS ix_mem_item_evidence_source
  ON mem_item_evidence(source_id);

CREATE TABLE IF NOT EXISTS mem_episodes (
  id                  TEXT PRIMARY KEY,
  scope               TEXT NOT NULL,
  end_id              TEXT,
  session_id          TEXT NOT NULL,
  last_run_id         TEXT,
  title               TEXT NOT NULL,
  summary             TEXT NOT NULL DEFAULT '',
  outcomes_json       TEXT NOT NULL DEFAULT '[]',
  handoff             TEXT NOT NULL DEFAULT '',
  files_read_json     TEXT NOT NULL DEFAULT '[]',
  files_modified_json TEXT NOT NULL DEFAULT '[]',
  sensitivity         TEXT NOT NULL DEFAULT 'normal'
                      CHECK (sensitivity IN ('normal', 'private')),
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL,
  UNIQUE(scope, session_id)
);
CREATE INDEX IF NOT EXISTS ix_mem_episodes_scope
  ON mem_episodes(scope, updated_at DESC);

CREATE TABLE IF NOT EXISTS mem_session_snapshots (
  session_id    TEXT NOT NULL,
  agent_id      TEXT NOT NULL DEFAULT '',
  scope         TEXT NOT NULL,
  markdown      TEXT NOT NULL,
  item_ids_json TEXT NOT NULL DEFAULT '[]',
  truncated     INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  PRIMARY KEY (session_id, agent_id)
);

CREATE TABLE IF NOT EXISTS mem_tombstones (
  id           TEXT PRIMARY KEY,
  scope        TEXT NOT NULL,
  end_id       TEXT,
  content_hash TEXT,
  topic_key    TEXT,
  reason       TEXT,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_mem_tombstones_hash
  ON mem_tombstones(scope, COALESCE(end_id, ''), content_hash) WHERE content_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_mem_tombstones_topic
  ON mem_tombstones(scope, topic_key) WHERE topic_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS mem_ops (
  id           TEXT PRIMARY KEY,
  batch_key    TEXT NOT NULL,
  op           TEXT NOT NULL,
  target_type  TEXT NOT NULL,
  target_id    TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS mem_state (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mem_documents (
  id             TEXT PRIMARY KEY,
  scope          TEXT NOT NULL,
  end_id         TEXT,
  kind           TEXT NOT NULL,
  title          TEXT NOT NULL,
  summary        TEXT NOT NULL DEFAULT '',
  tags_json      TEXT NOT NULL DEFAULT '[]',
  path           TEXT NOT NULL,
  origin         TEXT NOT NULL,
  authority      TEXT NOT NULL DEFAULT 'derived'
                 CHECK (authority IN ('curated', 'derived')),
  weight         REAL NOT NULL DEFAULT 1.0,
  review_status  TEXT NOT NULL DEFAULT 'pending'
                 CHECK (review_status IN ('pending', 'confirmed', 'rejected', 'missing')),
  extractable    INTEGER NOT NULL DEFAULT 0,
  sensitivity    TEXT NOT NULL DEFAULT 'normal',
  content_hash   TEXT NOT NULL,
  last_edited_by TEXT NOT NULL DEFAULT 'user',
  updated_at     INTEGER NOT NULL,
  CHECK (authority <> 'curated' OR review_status = 'confirmed')
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_mem_documents_path
  ON mem_documents(scope, path);

CREATE TABLE IF NOT EXISTS mem_document_chunks (
  id           TEXT PRIMARY KEY,
  document_id  TEXT NOT NULL,
  chunk_no     INTEGER NOT NULL,
  text         TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  UNIQUE(document_id, chunk_no)
);
CREATE INDEX IF NOT EXISTS ix_mem_document_chunks_doc
  ON mem_document_chunks(document_id, chunk_no);

CREATE VIRTUAL TABLE IF NOT EXISTS mem_search USING fts5(
  scope UNINDEXED,
  end_id UNINDEXED,
  kind UNINDEXED,
  ref_id UNINDEXED,
  document_id UNINDEXED,
  chunk_no,
  authority UNINDEXED,
  text,
  tokenize = 'trigram'
);
`;
