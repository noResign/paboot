import type { DatabaseSync } from 'node:sqlite';
import type { Db } from '../db.js';
import { serializeModelParameters } from '../model-selection.js';
import type { ScheduledTaskRow } from '../rows/index.js';
import { DbRepo } from './base.js';

export class ScheduledTaskRepo extends DbRepo {
  constructor(
    readonly root: Db,
    db: DatabaseSync,
  ) {
    super(db);
  }

  // ---- scheduled tasks ----

  createScheduledTask(input: {
    id: string;
    name: string;
    taskType: string;
    sessionMode: string;
    sessionId?: string | null;
    workspaceId: string;
    runtime: string;
    model?: string | null;
    modelParameters?: Record<string, string> | null;
    prompt?: string | null;
    command?: string | null;
    permissionMode?: string;
    cronExpr: string;
    timezone: string;
    schedulePreset?: string | null;
    nextRunAt?: number | null;
    enabled?: boolean;
    createdBy: string;
  }): ScheduledTaskRow {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO scheduled_tasks
           (id, name, task_type, session_mode, session_id, workspace_id, runtime, model, model_parameters,
            prompt, command, permission_mode, cron_expr, timezone, schedule_preset, next_run_at, enabled,
            created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.name,
        input.taskType,
        input.sessionMode,
        input.sessionId ?? null,
        input.workspaceId,
        input.runtime,
        input.model ?? null,
        serializeModelParameters(input.modelParameters ?? null),
        input.prompt ?? null,
        input.command ?? null,
        input.permissionMode ?? 'bypass',
        input.cronExpr,
        input.timezone,
        input.schedulePreset ?? null,
        input.nextRunAt ?? null,
        input.enabled === false ? 0 : 1,
        input.createdBy,
        now,
        now,
      );
    return this.getScheduledTask(input.id) as ScheduledTaskRow;
  }

  getScheduledTask(id: string): ScheduledTaskRow | undefined {
    return this.db.prepare(`SELECT * FROM scheduled_tasks WHERE id = ?`).get(id) as unknown as
      | ScheduledTaskRow
      | undefined;
  }

  listScheduledTasks(filter: { workspaceId?: string; sessionId?: string; enabledOnly?: boolean } = {}): ScheduledTaskRow[] {
    const where: string[] = [];
    const args: string[] = [];
    if (filter.workspaceId) {
      where.push('workspace_id = ?');
      args.push(filter.workspaceId);
    }
    if (filter.sessionId) {
      where.push('session_id = ?');
      args.push(filter.sessionId);
    }
    if (filter.enabledOnly) where.push('enabled = 1');
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    return this.db
      .prepare(`SELECT * FROM scheduled_tasks ${clause} ORDER BY created_at DESC`)
      .all(...args) as unknown as ScheduledTaskRow[];
  }

  listDueScheduledTasks(now: number): ScheduledTaskRow[] {
    return this.db
      .prepare(
        `SELECT * FROM scheduled_tasks
         WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?
         ORDER BY next_run_at ASC`,
      )
      .all(now) as unknown as ScheduledTaskRow[];
  }

  updateScheduledTask(
    id: string,
    update: {
      name?: string;
      prompt?: string | null;
      command?: string | null;
      cronExpr?: string;
      timezone?: string;
      schedulePreset?: string | null;
      nextRunAt?: number | null;
      enabled?: boolean;
      disabledReason?: string | null;
      lastStatus?: string;
      lastError?: string | null;
      lastFireAt?: number | null;
      lastRunAt?: number | null;
      lastRunId?: string | null;
      sessionId?: string | null;
      sessionMode?: string;
      runtime?: string;
      model?: string | null;
    },
  ): void {
    const sets: string[] = [];
    const values: Array<string | number | null> = [];
    const set = (column: string, value: string | number | null): void => {
      sets.push(`${column} = ?`);
      values.push(value);
    };
    if (update.name !== undefined) set('name', update.name);
    if (update.prompt !== undefined) set('prompt', update.prompt);
    if (update.command !== undefined) set('command', update.command);
    if (update.cronExpr !== undefined) set('cron_expr', update.cronExpr);
    if (update.timezone !== undefined) set('timezone', update.timezone);
    if (update.schedulePreset !== undefined) set('schedule_preset', update.schedulePreset);
    if (update.nextRunAt !== undefined) set('next_run_at', update.nextRunAt);
    if (update.sessionId !== undefined) set('session_id', update.sessionId);
    if (update.sessionMode !== undefined) set('session_mode', update.sessionMode);
    if (update.runtime !== undefined) set('runtime', update.runtime);
    if (update.model !== undefined) set('model', update.model);
    if (update.enabled !== undefined) {
      set('enabled', update.enabled ? 1 : 0);
      if (!update.enabled) set('next_run_at', null);
      else set('disabled_reason', null);
    }
    if (update.disabledReason !== undefined) set('disabled_reason', update.disabledReason);
    if (update.lastStatus !== undefined) set('last_status', update.lastStatus);
    if (update.lastError !== undefined) set('last_error', update.lastError);
    if (update.lastFireAt !== undefined) set('last_fire_at', update.lastFireAt);
    if (update.lastRunAt !== undefined) set('last_run_at', update.lastRunAt);
    if (update.lastRunId !== undefined) set('last_run_id', update.lastRunId);
    if (sets.length === 0) return;
    set('updated_at', Date.now());
    values.push(id);
    this.db.prepare(`UPDATE scheduled_tasks SET ${sets.join(', ')} WHERE id = ?`).run(...values);
  }

  /**
   * Compare-and-swap the scheduled slot. Returns false when another tick (or a
   * manual edit) already advanced it, which keeps a fire at-most-once.
   */
  advanceScheduledTask(
    id: string,
    expectedNextRunAt: number | null,
    input: { nextRunAt: number; lastFireAt?: number | null; lastStatus?: string; lastError?: string | null },
  ): boolean {
    const now = Date.now();
    const result =
      expectedNextRunAt === null
        ? this.db
            .prepare(
              `UPDATE scheduled_tasks
               SET next_run_at = ?, last_fire_at = ?, last_status = ?, last_error = ?, updated_at = ?
               WHERE id = ? AND next_run_at IS NULL AND enabled = 1`,
            )
            .run(input.nextRunAt, input.lastFireAt ?? now, input.lastStatus ?? 'running', input.lastError ?? null, now, id)
        : this.db
            .prepare(
              `UPDATE scheduled_tasks
               SET next_run_at = ?, last_fire_at = ?, last_status = ?, last_error = ?, updated_at = ?
               WHERE id = ? AND next_run_at = ? AND enabled = 1`,
            )
            .run(
              input.nextRunAt,
              input.lastFireAt ?? now,
              input.lastStatus ?? 'running',
              input.lastError ?? null,
              now,
              id,
              expectedNextRunAt,
            );
    return Number(result.changes) > 0;
  }

  /** Bind a lazily-created session; only the first writer wins. */
  setScheduledTaskSession(id: string, sessionId: string): boolean {
    const result = this.db
      .prepare(`UPDATE scheduled_tasks SET session_id = ?, updated_at = ? WHERE id = ? AND session_id IS NULL`)
      .run(sessionId, Date.now(), id);
    return Number(result.changes) > 0;
  }

  markScheduledTaskRunning(id: string, runId: string): void {
    this.db
      .prepare(
        `UPDATE scheduled_tasks
         SET last_run_id = ?, last_status = 'running', run_count = run_count + 1,
             last_fire_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(runId, Date.now(), Date.now(), id);
  }

  recordScheduledTaskResult(id: string, status: string, error: string | null, at = Date.now()): void {
    this.db
      .prepare(
        `UPDATE scheduled_tasks
         SET last_status = ?, last_error = ?, last_run_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(status, error, at, Date.now(), id);
  }

  disableScheduledTask(id: string, reason: string): void {
    this.db
      .prepare(
        `UPDATE scheduled_tasks
         SET enabled = 0, disabled_reason = ?, next_run_at = NULL, updated_at = ?
         WHERE id = ?`,
      )
      .run(reason, Date.now(), id);
  }

  deleteScheduledTasksForSession(sessionId: string): void {
    this.db.prepare(`DELETE FROM scheduled_tasks WHERE session_id = ?`).run(sessionId);
  }

  /**
   * Remove tasks whose bound session no longer exists. Covers rows left behind
   * by older daemons (which disabled instead of deleting) and any manual DB
   * edits. Tasks with no session yet (first fire pending) are kept.
   */
  deleteOrphanedScheduledTasks(): number {
    const result = this.db
      .prepare(
        `DELETE FROM scheduled_tasks
         WHERE session_id IS NOT NULL
           AND session_id NOT IN (SELECT id FROM sessions)`,
      )
      .run();
    return Number(result.changes);
  }

  disableScheduledTasksForWorkspace(workspaceId: string, reason: string): void {
    this.db
      .prepare(
        `UPDATE scheduled_tasks
         SET enabled = 0, disabled_reason = ?, next_run_at = NULL, updated_at = ?
         WHERE workspace_id = ?`,
      )
      .run(reason, Date.now(), workspaceId);
  }

  deleteScheduledTask(id: string): void {
    this.db.prepare(`DELETE FROM scheduled_tasks WHERE id = ?`).run(id);
  }
}
