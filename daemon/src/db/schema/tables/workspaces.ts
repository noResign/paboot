export const WORKSPACES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE,
  is_default INTEGER NOT NULL DEFAULT 0,
  is_builtin INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS workspace_dirs (
  workspace_id TEXT NOT NULL,
  path TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, path)
);

-- 浏览快捷方式：纯粹是文件 Tab 的书签，**不授予 agent 任何权限**。
-- 与 workspace_dirs（授权）刻意分开存，避免两者语义混淆。
CREATE TABLE IF NOT EXISTS workspace_shortcut_dirs (
  workspace_id TEXT NOT NULL,
  path TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, path)
);

-- 端：family 必须与所属工作区一致；life 工作区只有一个 life 端。
-- P0 先把约束落下，端 CRUD 与上下文注入在 S2/S3。
CREATE TABLE IF NOT EXISTS ends (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  family TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  created_at INTEGER NOT NULL,
  archived_at INTEGER,
  UNIQUE (workspace_id, name)
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_ends_one_life ON ends(workspace_id) WHERE family = 'life';
CREATE TRIGGER IF NOT EXISTS ends_family_guard_ins
BEFORE INSERT ON ends
WHEN NEW.family IS NOT (SELECT family FROM workspaces WHERE id = NEW.workspace_id)
BEGIN SELECT RAISE(ABORT, 'end family mismatch'); END;
CREATE TRIGGER IF NOT EXISTS ends_family_guard_upd
BEFORE UPDATE OF family, workspace_id ON ends
WHEN NEW.family IS NOT (SELECT family FROM workspaces WHERE id = NEW.workspace_id)
BEGIN SELECT RAISE(ABORT, 'end family mismatch'); END;

CREATE TABLE IF NOT EXISTS end_roots (
  end_id TEXT NOT NULL,
  path TEXT NOT NULL,
  PRIMARY KEY (end_id, path)
);

-- 会话的端作用域；没有行 = 使用工作区全部 active 端。
CREATE TABLE IF NOT EXISTS session_ends (
  session_id TEXT NOT NULL,
  end_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'active' CHECK (role IN ('active', 'reference')),
  added_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, end_id)
);
CREATE INDEX IF NOT EXISTS idx_session_ends_end ON session_ends(end_id);

-- 记忆开关按 workspace 一行；端没有独立开关（end 只是标签）。
CREATE TABLE IF NOT EXISTS memory_settings (
  workspace_id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0,
  injection_enabled INTEGER NOT NULL DEFAULT 1,
  provider_override TEXT,
  updated_at INTEGER NOT NULL
);

-- 提醒 / 删除 outbox（M1/M3 使用；P0 只建表，主库仍是唯一通知链路）。
CREATE TABLE IF NOT EXISTS notification_outbox (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  end_id TEXT,
  loop_id TEXT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  due_at INTEGER,
  status TEXT NOT NULL DEFAULT 'pending',
  dedup_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  acked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_notification_outbox_due
  ON notification_outbox (status, due_at);
CREATE TABLE IF NOT EXISTS deletion_outbox (
  workspace_id TEXT PRIMARY KEY,
  requested_at INTEGER NOT NULL,
  acked_at INTEGER
);

CREATE TABLE IF NOT EXISTS session_permission_grants (
  session_id TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, tool_name)
);
`;
