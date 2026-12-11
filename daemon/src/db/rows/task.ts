/** Database row types for scheduled tasks, todos and deployment jobs. */

export interface ScheduledTaskRow {
  id: string;
  name: string;
  task_type: string;
  session_mode: string;
  session_id: string | null;
  workspace_id: string;
  runtime: string;
  model: string | null;
  model_parameters: string | null;
  prompt: string | null;
  command: string | null;
  permission_mode: string;
  cron_expr: string;
  timezone: string;
  schedule_preset: string | null;
  next_run_at: number | null;
  last_fire_at: number | null;
  last_run_at: number | null;
  last_status: string;
  last_error: string | null;
  last_run_id: string | null;
  run_count: number;
  enabled: number;
  disabled_reason: string | null;
  created_by: string;
  created_at: number;
  updated_at: number;
}

/** A global todo item. `workspace_id` is the workspace it came from, not an owner. */
export interface TodoRow {
  id: string;
  title: string;
  due_at: number | null;
  priority: string;
  status: string;
  source: string;
  workspace_id: string | null;
  source_session_id: string | null;
  completed_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface TodoSubtaskRow {
  id: string;
  todo_id: string;
  title: string;
  done: number;
  sort_order: number;
  created_at: number;
}

export interface DeployJobRow {
  id: string;
  channel: string;
  target: string;
  status: string;
  unit: string;
  log_path: string;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
  exit_code: number | null;
  error: string | null;
}
