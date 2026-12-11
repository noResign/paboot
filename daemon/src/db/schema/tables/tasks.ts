export const TASKS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS deploy_jobs (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL,
  target TEXT NOT NULL,
  status TEXT NOT NULL,
  unit TEXT NOT NULL,
  log_path TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  exit_code INTEGER,
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_deploy_jobs_created ON deploy_jobs (created_at DESC);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS scheduled_tasks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  task_type TEXT NOT NULL,
  session_mode TEXT NOT NULL,
  session_id TEXT,
  workspace_id TEXT NOT NULL,
  runtime TEXT NOT NULL,
  model TEXT,
  model_parameters TEXT,
  prompt TEXT,
  command TEXT,
  permission_mode TEXT NOT NULL DEFAULT 'bypass',
  cron_expr TEXT NOT NULL,
  timezone TEXT NOT NULL,
  schedule_preset TEXT,
  next_run_at INTEGER,
  last_fire_at INTEGER,
  last_run_at INTEGER,
  last_status TEXT NOT NULL DEFAULT 'never',
  last_error TEXT,
  last_run_id TEXT,
  run_count INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  disabled_reason TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tasks_due ON scheduled_tasks (enabled, next_run_at);
CREATE INDEX IF NOT EXISTS idx_tasks_session ON scheduled_tasks (session_id);
CREATE INDEX IF NOT EXISTS idx_tasks_workspace ON scheduled_tasks (workspace_id);

-- 全局待办：不属于任何工作区，workspace_id 只记录来源。
-- 工作区被删不级联删待办（与定时任务刻意相反）。
CREATE TABLE IF NOT EXISTS todos (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  due_at INTEGER,
  priority TEXT NOT NULL DEFAULT 'none',
  status TEXT NOT NULL DEFAULT 'open',
  source TEXT NOT NULL,
  workspace_id TEXT,
  source_session_id TEXT,
  completed_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_todos_status_due ON todos (status, due_at);
CREATE INDEX IF NOT EXISTS idx_todos_workspace ON todos (workspace_id);
CREATE INDEX IF NOT EXISTS idx_todos_source ON todos (source);

CREATE TABLE IF NOT EXISTS todo_tags (
  todo_id TEXT NOT NULL,
  tag TEXT NOT NULL,
  PRIMARY KEY (todo_id, tag)
);
CREATE INDEX IF NOT EXISTS idx_todo_tags_tag ON todo_tags (tag);

CREATE TABLE IF NOT EXISTS todo_subtasks (
  id TEXT PRIMARY KEY,
  todo_id TEXT NOT NULL,
  title TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_todo_subtasks_todo ON todo_subtasks (todo_id, sort_order);
`;
