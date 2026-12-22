import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Db } from '../db.js';
import type { AdvisorTemplateRow, AgentTaskRow, AgentTaskSource, PanelRow, TurnRow } from '../rows/index.js';
import { DbRepo } from './base.js';

export class TurnRepo extends DbRepo {
  constructor(
    readonly root: Db,
    db: DatabaseSync,
  ) {
    super(db);
  }

  // ---- turns & tasks ----
  //
  // A turn is one user input; the tasks under it are the agents it started.
  // The turn is NOT a barrier (03-room.md 4.2): it exists to group tasks for
  // budget accounting and the batch-epilogue, not to serialize them.

  createTurn(input: {
    id: string;
    sessionId: string;
    prompt: string;
    tokenLimit: number;
    now: number;
    commandId?: string | null;
    attachmentIds?: string[];
  }): void {
    this.db
      .prepare(
        `INSERT INTO session_turns
           (id, session_id, prompt, status, input_tokens, token_limit, attachment_ids, created_at, command_id)
         VALUES (?, ?, ?, 'running', 0, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.sessionId,
        input.prompt,
        input.tokenLimit,
        JSON.stringify(input.attachmentIds ?? []),
        input.now,
        input.commandId ?? null,
      );
  }

  /** Image ids attached to one turn (empty for text-only or malformed legacy rows). */
  getTurnAttachmentIds(id: string): string[] {
    const turn = this.getTurn(id);
    if (!turn?.attachment_ids) return [];
    try {
      const parsed = JSON.parse(turn.attachment_ids) as unknown;
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
    } catch {
      return [];
    }
  }

  getTurn(id: string): TurnRow | undefined {
    return this.db.prepare(`SELECT * FROM session_turns WHERE id = ?`).get(id) as unknown as
      | TurnRow
      | undefined;
  }

  /**
   * A retry of the same send: the turn it already created, if any.
   *
   * Global, not per session: `command_id` has one unique index, so a lookup
   * scoped to the session would let another session's key reach INSERT and
   * fail the constraint after the user message was already written.
   */
  getTurnByCommandId(commandId: string): TurnRow | undefined {
    return this.db
      .prepare(`SELECT * FROM session_turns WHERE command_id = ? LIMIT 1`)
      .get(commandId) as unknown as TurnRow | undefined;
  }

  listTurns(sessionId: string, before: string | null, limit: number): TurnRow[] {
    if (before) {
      const anchor = this.getTurn(before);
      if (!anchor) return [];
      return this.db
        .prepare(
          `SELECT * FROM session_turns WHERE session_id = ? AND created_at < ?
           ORDER BY created_at DESC LIMIT ?`,
        )
        .all(sessionId, anchor.created_at, limit) as unknown as TurnRow[];
    }
    return this.db
      .prepare(`SELECT * FROM session_turns WHERE session_id = ? ORDER BY created_at DESC LIMIT ?`)
      .all(sessionId, limit) as unknown as TurnRow[];
  }

  /** Close a turn once every task under it has reached a terminal state. */
  finishTurnIfSettled(id: string, now: number): boolean {
    const open = this.db
      .prepare(
        `SELECT 1 FROM agent_tasks WHERE turn_id = ? AND status IN ('queued','running') LIMIT 1`,
      )
      .get(id);
    if (open) return false;
    // A cabinet meeting's success is `panels.status`, not one member's task:
    // a single failed advisor must not mark the orchestrated turn failed.
    const failed = this.db
      .prepare(
        `SELECT 1 FROM agent_tasks
         WHERE turn_id = ? AND status = 'failed' AND source <> 'panel' LIMIT 1`,
      )
      .get(id);
    this.db
      .prepare(`UPDATE session_turns SET status = ?, ended_at = ? WHERE id = ? AND status = 'running'`)
      .run(failed ? 'failed' : 'done', now, id);
    return true;
  }

  createTask(input: {
    id: string;
    sessionId: string;
    turnId: string;
    agentId: string;
    source: AgentTaskSource;
    /** Leader task that summoned this supplement; null for user-addressed work. */
    parentTaskId?: string | null;
    prompt: string;
    needsWrite: boolean;
    snapshotSeq: number;
    now: number;
    panelId?: string | null;
    panelPhase?: string | null;
    panelRound?: number | null;
  }): void {
    this.db
      .prepare(
        `INSERT INTO agent_tasks
           (id, session_id, turn_id, agent_id, source, parent_task_id, prompt, status, needs_write,
            snapshot_seq, panel_id, panel_phase, panel_round, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.sessionId,
        input.turnId,
        input.agentId,
        input.source,
        input.parentTaskId ?? null,
        input.prompt,
        input.needsWrite ? 1 : 0,
        input.snapshotSeq,
        input.panelId ?? null,
        input.panelPhase ?? null,
        input.panelRound ?? null,
        input.now,
      );
  }

  getTask(id: string): AgentTaskRow | undefined {
    return this.db.prepare(`SELECT * FROM agent_tasks WHERE id = ?`).get(id) as unknown as
      | AgentTaskRow
      | undefined;
  }

  /** The committed message a task produced, used by the panel orchestrator. */
  getTaskMessage(
    taskId: string,
  ): { id: number; role: string; content: string; agent_id: string | null } | undefined {
    return this.db
      .prepare(
        `SELECT id, role, content, agent_id FROM messages
         WHERE task_id = ? ORDER BY id DESC LIMIT 1`,
      )
      .get(taskId) as unknown as
      | { id: number; role: string; content: string; agent_id: string | null }
      | undefined;
  }

  createPanel(input: {
    id: string;
    sessionId: string;
    workspaceId: string;
    turnId: string | null;
    idea: string;
    status: string;
    phase: string;
    round: number;
    maxRounds: number;
    configJson?: string | null;
    now: number;
  }): void {
    this.db
      .prepare(
        `INSERT INTO panels
           (id, session_id, workspace_id, turn_id, idea, status, phase, round, max_rounds,
            config_json, pending_notes, plan_doc_id, error, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', NULL, NULL, ?, ?)`,
      )
      .run(
        input.id,
        input.sessionId,
        input.workspaceId,
        input.turnId,
        input.idea,
        input.status,
        input.phase,
        input.round,
        input.maxRounds,
        input.configJson ?? null,
        input.now,
        input.now,
      );
  }

  getPanel(id: string): PanelRow | undefined {
    return this.db.prepare(`SELECT * FROM panels WHERE id = ?`).get(id) as unknown as
      | PanelRow
      | undefined;
  }

  getPanelBySession(sessionId: string): PanelRow | undefined {
    return this.db.prepare(`SELECT * FROM panels WHERE session_id = ?`).get(sessionId) as unknown as
      | PanelRow
      | undefined;
  }

  listPanels(workspaceId: string): PanelRow[] {
    return this.db
      .prepare(`SELECT * FROM panels WHERE workspace_id = ? ORDER BY updated_at DESC`)
      .all(workspaceId) as unknown as PanelRow[];
  }

  updatePanel(
    id: string,
    patch: {
      status?: string;
      phase?: string;
      round?: number;
      maxRounds?: number;
      turnId?: string | null;
      planDocId?: string | null;
      error?: string | null;
      pendingNotes?: string;
      configJson?: string | null;
      now?: number;
    },
  ): void {
    const current = this.getPanel(id);
    if (!current) return;
    const now = patch.now ?? Date.now();
    this.db
      .prepare(
        `UPDATE panels SET status = ?, phase = ?, round = ?, max_rounds = ?, turn_id = ?,
           plan_doc_id = ?, error = ?, pending_notes = ?, config_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.status ?? current.status,
        patch.phase ?? current.phase,
        patch.round ?? current.round,
        patch.maxRounds ?? current.max_rounds,
        patch.turnId !== undefined ? patch.turnId : current.turn_id,
        patch.planDocId !== undefined ? patch.planDocId : current.plan_doc_id,
        patch.error !== undefined ? patch.error : current.error,
        patch.pendingNotes ?? current.pending_notes,
        patch.configJson !== undefined ? patch.configJson : current.config_json,
        now,
        id,
      );
  }

  /** A daemon restart cannot resume an in-flight orchestrator; mark it honestly. */
  markRunningPanelsInterrupted(now: number = Date.now()): number {
    const info = this.db
      .prepare(
        `UPDATE panels SET status = 'interrupted', error = 'daemon restarted', updated_at = ?
         WHERE status IN ('scouting','debating','synthesizing')`,
      )
      .run(now);
    return Number(info.changes);
  }

  listAdvisorTemplates(workspaceId: string): AdvisorTemplateRow[] {
    return this.db
      .prepare(`SELECT * FROM advisor_templates WHERE workspace_id = ? ORDER BY updated_at DESC`)
      .all(workspaceId) as unknown as AdvisorTemplateRow[];
  }

  getAdvisorTemplate(id: string): AdvisorTemplateRow | undefined {
    return this.db.prepare(`SELECT * FROM advisor_templates WHERE id = ?`).get(id) as unknown as
      | AdvisorTemplateRow
      | undefined;
  }

  getAdvisorTemplateByName(
    workspaceId: string,
    name: string,
  ): AdvisorTemplateRow | undefined {
    return this.db
      .prepare(`SELECT * FROM advisor_templates WHERE workspace_id = ? AND name = ?`)
      .get(workspaceId, name) as unknown as AdvisorTemplateRow | undefined;
  }

  updateAdvisorTemplate(
    workspaceId: string,
    id: string,
    patch: {
      name?: string;
      summary?: string;
      instructions?: string;
      model?: string | null;
      runtime?: string | null;
      now?: number;
    },
  ): AdvisorTemplateRow | undefined {
    const current = this.getAdvisorTemplate(id);
    if (!current || current.workspace_id !== workspaceId) return undefined;
    const now = patch.now ?? Date.now();
    this.db
      .prepare(
        `UPDATE advisor_templates
         SET name = ?, summary = ?, instructions = ?, model = ?, runtime = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name ?? current.name,
        patch.summary ?? current.summary,
        patch.instructions ?? current.instructions,
        patch.model !== undefined ? patch.model : current.model,
        patch.runtime !== undefined ? patch.runtime : current.runtime,
        now,
        id,
      );
    return this.getAdvisorTemplate(id);
  }

  /** Save by (workspace, name); re-saving updates the definition in place. */
  upsertAdvisorTemplate(input: {
    workspaceId: string;
    name: string;
    summary: string;
    instructions: string;
    model: string | null;
    runtime: string | null;
    now?: number;
  }): AdvisorTemplateRow {
    const now = input.now ?? Date.now();
    const existing = this.db
      .prepare(`SELECT * FROM advisor_templates WHERE workspace_id = ? AND name = ?`)
      .get(input.workspaceId, input.name) as unknown as AdvisorTemplateRow | undefined;
    if (existing) {
      this.db
        .prepare(
          `UPDATE advisor_templates SET summary = ?, instructions = ?, model = ?, runtime = ?,
             updated_at = ? WHERE id = ?`,
        )
        .run(input.summary, input.instructions, input.model, input.runtime, now, existing.id);
      return this.getAdvisorTemplate(existing.id)!;
    }
    const id = `adv_${randomUUID()}`;
    this.db
      .prepare(
        `INSERT INTO advisor_templates
           (id, workspace_id, name, summary, instructions, model, runtime, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.workspaceId,
        input.name,
        input.summary,
        input.instructions,
        input.model,
        input.runtime,
        now,
        now,
      );
    return this.getAdvisorTemplate(id)!;
  }

  /**
   * Save/update the template linked to one meeting member.
   *
   * The source agent id is the stable key, so renaming an advisor or having two
   * meetings with a same-named "架构师" does not collide. A renamed template
   * keeps its old label if the new name is already taken.
   */
  upsertAdvisorTemplateFromAgent(input: {
    workspaceId: string;
    sourceAgentId: string;
    name: string;
    summary: string;
    instructions: string;
    model: string | null;
    runtime: string | null;
    now?: number;
  }): AdvisorTemplateRow {
    const now = input.now ?? Date.now();
    const existing = this.db
      .prepare(
        `SELECT * FROM advisor_templates WHERE workspace_id = ? AND source_agent_id = ?`,
      )
      .get(input.workspaceId, input.sourceAgentId) as unknown as AdvisorTemplateRow | undefined;

    if (existing) {
      let name = existing.name;
      if (input.name && input.name !== existing.name) {
        const conflict = this.db
          .prepare(
            `SELECT 1 FROM advisor_templates WHERE workspace_id = ? AND name = ? AND id <> ?`,
          )
          .get(input.workspaceId, input.name, existing.id);
        if (!conflict) name = input.name;
      }
      this.db
        .prepare(
          `UPDATE advisor_templates SET name = ?, summary = ?, instructions = ?, model = ?,
             runtime = ?, updated_at = ? WHERE id = ?`,
        )
        .run(
          name,
          input.summary,
          input.instructions,
          input.model,
          input.runtime,
          now,
          existing.id,
        );
      return this.getAdvisorTemplate(existing.id)!;
    }

    // Adopt a pre-link template saved under the same name before this feature
    // existed, instead of creating a duplicate with a suffix.
    const legacy = this.db
      .prepare(
        `SELECT * FROM advisor_templates
         WHERE workspace_id = ? AND name = ? AND source_agent_id IS NULL`,
      )
      .get(input.workspaceId, input.name) as unknown as AdvisorTemplateRow | undefined;
    if (legacy) {
      this.db
        .prepare(
          `UPDATE advisor_templates SET source_agent_id = ?, summary = ?, instructions = ?,
             model = ?, runtime = ?, updated_at = ? WHERE id = ?`,
        )
        .run(
          input.sourceAgentId,
          input.summary,
          input.instructions,
          input.model,
          input.runtime,
          now,
          legacy.id,
        );
      return this.getAdvisorTemplate(legacy.id)!;
    }

    let name = input.name;
    let index = 1;
    const taken = (candidate: string): unknown =>
      this.db
        .prepare(`SELECT 1 FROM advisor_templates WHERE workspace_id = ? AND name = ?`)
        .get(input.workspaceId, candidate);
    while (taken(name)) {
      index += 1;
      name = `${input.name}·${index}`;
    }

    const id = `adv_${randomUUID()}`;
    this.db
      .prepare(
        `INSERT INTO advisor_templates
           (id, workspace_id, name, summary, instructions, model, runtime, source_agent_id,
            created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.workspaceId,
        name,
        input.summary,
        input.instructions,
        input.model,
        input.runtime,
        input.sourceAgentId,
        now,
        now,
      );
    return this.getAdvisorTemplate(id)!;
  }

  deleteAdvisorTemplate(workspaceId: string, id: string): boolean {
    const info = this.db
      .prepare(`DELETE FROM advisor_templates WHERE workspace_id = ? AND id = ?`)
      .run(workspaceId, id);
    return Number(info.changes) > 0;
  }

  listTasksByTurn(turnId: string): AgentTaskRow[] {
    return this.db
      .prepare(`SELECT * FROM agent_tasks WHERE turn_id = ? ORDER BY created_at ASC`)
      .all(turnId) as unknown as AgentTaskRow[];
  }

  /** All tasks belonging to a cabinet meeting across its initial and continuation turns. */
  listTasksByPanel(panelId: string): AgentTaskRow[] {
    return this.db
      .prepare(`SELECT * FROM agent_tasks WHERE panel_id = ? ORDER BY created_at ASC`)
      .all(panelId) as unknown as AgentTaskRow[];
  }

  /** Tasks that are queued or running for a session, oldest first. */
  listOpenTasks(sessionId: string): AgentTaskRow[] {
    return this.db
      .prepare(
        `SELECT * FROM agent_tasks WHERE session_id = ? AND status IN ('queued','running')
         ORDER BY created_at ASC`,
      )
      .all(sessionId) as unknown as AgentTaskRow[];
  }

  /** Batch check: which of the given sessions currently have queued/running tasks. */
  listOpenTaskSessionIds(sessionIds: readonly string[]): Set<string> {
    if (sessionIds.length === 0) return new Set();
    const placeholders = sessionIds.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT DISTINCT session_id FROM agent_tasks
         WHERE status IN ('queued','running') AND session_id IN (${placeholders})`,
      )
      .all(...sessionIds) as unknown as Array<{ session_id: string }>;
    return new Set(rows.map((r) => r.session_id));
  }

  /** Map `run_id → agent_tasks.id` for historical runs whose `runs.task_id` was NULL. */
  taskIdByRunForSession(sessionId: string): Map<string, string> {
    const rows = this.db
      .prepare(`SELECT id, run_id FROM agent_tasks WHERE session_id = ? AND run_id IS NOT NULL`)
      .all(sessionId) as unknown as Array<{ id: string; run_id: string }>;
    return new Map(rows.map((row) => [row.run_id, row.id]));
  }

  updateTask(
    id: string,
    patch: {
      status?: string;
      runId?: string | null;
      startedAt?: number | null;
      endedAt?: number | null;
      error?: string | null;
      messageId?: number | null;
    },
  ): void {
    const current = this.getTask(id);
    if (!current) return;
    this.db
      .prepare(
        `UPDATE agent_tasks SET status = ?, run_id = ?, started_at = ?, ended_at = ?,
           error = ?, message_id = ? WHERE id = ?`,
      )
      .run(
        patch.status ?? current.status,
        patch.runId !== undefined ? patch.runId : current.run_id,
        patch.startedAt !== undefined ? patch.startedAt : current.started_at,
        patch.endedAt !== undefined ? patch.endedAt : current.ended_at,
        patch.error !== undefined ? patch.error : current.error,
        patch.messageId !== undefined ? patch.messageId : current.message_id,
        id,
      );
  }

  /** Every task still marked running — used to reconcile after a restart. */
  listRunningTasks(): AgentTaskRow[] {
    return this.db
      .prepare(`SELECT * FROM agent_tasks WHERE status = 'running'`)
      .all() as unknown as AgentTaskRow[];
  }

  /** Whether this session already has a member that may write to the workspace. */
  sessionHasWritableAgent(sessionId: string): boolean {
    return Boolean(
      this.db
        .prepare(
          `SELECT 1 FROM session_agents sa
           JOIN agents a ON a.id = sa.agent_id
           WHERE sa.session_id = ? AND a.read_only = 0 AND a.enabled = 1 LIMIT 1`,
        )
        .get(sessionId),
    );
  }
}
