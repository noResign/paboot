import type { DatabaseSync } from 'node:sqlite';
import type { Db } from '../db.js';
import type { AgentRow, AgentThreadRow, SessionAgentRow } from '../rows/index.js';
import { implicitAgentId } from '../shared.js';
import { DbRepo } from './base.js';

export class AgentRepo extends DbRepo {
  constructor(
    readonly root: Db,
    db: DatabaseSync,
  ) {
    super(db);
  }

  // ---- agents (P0: shadow tables; nothing reads them in the request path) ----

  /**
   * Create the implicit "default" agent for a (workspace, runtime) pair, or
   * return the existing one.
   *
   * The id is deterministic so re-running is a no-op and P1 can look a pair up
   * without a name index. One implicit agent per runtime rather than one per
   * workspace: a workspace can hold sessions of several runtimes, and invariant
   * I3 wants `sessions.runtime === leader.runtime`.
   */
  ensureImplicitAgent(workspaceId: string, runtime: string): AgentRow {
    const id = implicitAgentId(workspaceId, runtime);
    const existing = this.db.prepare(`SELECT * FROM agents WHERE id = ?`).get(id) as unknown as AgentRow | undefined;
    if (existing) return existing;

    const now = Date.now();
    const hasImplicit = this.db
      .prepare(`SELECT 1 FROM agents WHERE workspace_id = ? AND is_implicit = 1 LIMIT 1`)
      .get(workspaceId);
    // First implicit agent in a workspace takes the plain name; the rest carry
    // their runtime so `@默认` is never ambiguous.
    let name = hasImplicit ? `默认 (${runtime})` : '默认';
    for (let suffix = 2; this.agentNameTaken(workspaceId, name); suffix += 1) {
      name = `默认 (${runtime} ${suffix})`;
    }
    this.db
      .prepare(
        `INSERT INTO agents
           (id, workspace_id, name, summary, kind, runtime, instructions, is_implicit,
            enabled, version, created_at, updated_at)
         VALUES (?, ?, ?, '', 'runtime', ?, '', 1, 1, 1, ?, ?)`,
      )
      .run(id, workspaceId, name, runtime, now, now);
    return this.db.prepare(`SELECT * FROM agents WHERE id = ?`).get(id) as unknown as AgentRow;
  }

  getAgent(id: string): AgentRow | undefined {
    return this.db.prepare(`SELECT * FROM agents WHERE id = ?`).get(id) as unknown as AgentRow | undefined;
  }

  /** Batch-resolve agent display names to avoid N+1 lookups on session lists. */
  getAgentNamesByIds(ids: readonly string[]): Map<string, string> {
    const unique = [...new Set(ids.filter((id) => id.length > 0))];
    const result = new Map<string, string>();
    if (unique.length === 0) return result;
    const placeholders = unique.map(() => '?').join(', ');
    const rows = this.db
      .prepare(`SELECT id, name FROM agents WHERE id IN (${placeholders})`)
      .all(...unique) as unknown as Array<{ id: string; name: string }>;
    for (const row of rows) {
      result.set(row.id, row.name);
    }
    return result;
  }

  getAgentBySystemRole(workspaceId: string, systemRole: string): AgentRow | undefined {
    return this.db
      .prepare(`SELECT * FROM agents WHERE workspace_id = ? AND system_role = ? LIMIT 1`)
      .get(workspaceId, systemRole) as unknown as AgentRow | undefined;
  }

  listAgents(workspaceId: string): AgentRow[] {
    return this.db
      .prepare(`SELECT * FROM agents WHERE workspace_id = ? ORDER BY is_implicit ASC, created_at ASC`)
      .all(workspaceId) as unknown as AgentRow[];
  }

  /** Insert a fully-formed agent row. Callers validate; this only writes. */
  insertAgent(row: AgentRow): void {
    this.db
      .prepare(
        `INSERT INTO agents
           (id, workspace_id, name, summary, avatar, kind, runtime, peer_id, remote_agent_id, peer_access,
            panel_id, model, model_parameters, instructions, cwd, extra_dirs, read_only,
            permission_ceiling, skills, budget_json, history_retention_days, template_bot_key, system_role, heavy,
            is_implicit, enabled, version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.workspace_id,
        row.name,
        row.summary,
        row.avatar,
        row.kind,
        row.runtime,
        row.peer_id,
        row.remote_agent_id,
        row.peer_access ?? null,
        row.panel_id ?? null,
        row.model,
        row.model_parameters,
        row.instructions,
        row.cwd,
        row.extra_dirs,
        row.read_only,
        row.permission_ceiling,
        row.skills,
        row.budget_json,
        row.history_retention_days ?? null,
        row.template_bot_key ?? null,
        row.system_role ?? null,
        row.heavy,
        row.is_implicit,
        row.enabled,
        row.version,
        row.created_at,
        row.updated_at,
      );
  }

  /**
   * Overwrite the editable columns of an agent. `version` and `updated_at` are
   * supplied by the service so the increment stays in one place.
   */
  updateAgentRow(
    id: string,
    row: Pick<
      AgentRow,
      | 'name'
      | 'summary'
      | 'avatar'
      | 'kind'
      | 'runtime'
      | 'model'
      | 'model_parameters'
      | 'peer_access'
      | 'instructions'
      | 'cwd'
      | 'extra_dirs'
      | 'read_only'
      | 'permission_ceiling'
      | 'skills'
      | 'budget_json'
      | 'history_retention_days'
      | 'heavy'
      | 'enabled'
      | 'version'
      | 'updated_at'
    >,
  ): void {
    this.db
      .prepare(
        `UPDATE agents SET
           name = ?, summary = ?, avatar = ?, kind = ?, runtime = ?, model = ?, model_parameters = ?, peer_access = ?,
           instructions = ?, cwd = ?, extra_dirs = ?, read_only = ?, permission_ceiling = ?,
           skills = ?, budget_json = ?, history_retention_days = ?, heavy = ?,
           enabled = ?, version = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        row.name,
        row.summary,
        row.avatar,
        row.kind,
        row.runtime,
        row.model,
        row.model_parameters,
        row.peer_access ?? null,
        row.instructions,
        row.cwd,
        row.extra_dirs,
        row.read_only,
        row.permission_ceiling,
        row.skills,
        row.budget_json,
        row.history_retention_days ?? null,
        row.heavy,
        row.enabled,
        row.version,
        row.updated_at,
        id,
      );
  }

  deleteAgentRow(id: string): void {
    this.root.quickPrompts.deleteByScope('agent', id);
    this.db.prepare(`DELETE FROM agents WHERE id = ?`).run(id);
  }

  /** Another agent in the workspace already holds this name (case-insensitive). */
  agentNameConflict(
    workspaceId: string,
    name: string,
    exceptId: string | null,
    panelId: string | null = null,
  ): boolean {
    const scope = panelId ? 'panel_id = ?' : 'panel_id IS NULL';
    const sql = `SELECT id FROM agents
      WHERE workspace_id = ? AND lower(name) = lower(?) AND id <> ? AND ${scope}
      LIMIT 1`;
    const row = (
      panelId
        ? this.db.prepare(sql).get(workspaceId, name, exceptId ?? '', panelId)
        : this.db.prepare(sql).get(workspaceId, name, exceptId ?? '')
    ) as unknown as { id: string } | undefined;
    return row !== undefined;
  }

  // ---- session agents (membership) ----

  listSessionAgents(sessionId: string): SessionAgentRow[] {
    return this.db
      .prepare(
        `SELECT * FROM session_agents WHERE session_id = ?
         ORDER BY CASE role WHEN 'leader' THEN 0 ELSE 1 END, joined_at ASC`,
      )
      .all(sessionId) as unknown as SessionAgentRow[];
  }

  /** Batch-load session members (with agent display names) to avoid N+1 queries. */
  listSessionAgentMembersBySessionIds(
    sessionIds: readonly string[],
  ): Map<string, Array<{ id: string; name: string; role: SessionAgentRow['role'] }>> {
    const unique = [...new Set(sessionIds.filter((id) => id.length > 0))];
    const result = new Map<string, Array<{ id: string; name: string; role: SessionAgentRow['role'] }>>();
    if (unique.length === 0) return result;
    const placeholders = unique.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT sa.session_id, sa.agent_id, sa.role, a.name
         FROM session_agents sa
         JOIN agents a ON a.id = sa.agent_id
         WHERE sa.session_id IN (${placeholders})
         ORDER BY CASE sa.role WHEN 'leader' THEN 0 ELSE 1 END, sa.joined_at ASC`,
      )
      .all(...unique) as unknown as Array<{
      session_id: string;
      agent_id: string;
      role: SessionAgentRow['role'];
      name: string;
    }>;
    for (const row of rows) {
      const list = result.get(row.session_id) ?? [];
      list.push({ id: row.agent_id, name: row.name, role: row.role });
      result.set(row.session_id, list);
    }
    return result;
  }

  upsertSessionAgent(row: SessionAgentRow): void {
    this.db
      .prepare(
        `INSERT INTO session_agents (session_id, agent_id, role, added_by, joined_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (session_id, agent_id) DO UPDATE SET role = excluded.role`,
      )
      .run(row.session_id, row.agent_id, row.role, row.added_by, row.joined_at);
  }

  deleteSessionAgent(sessionId: string, agentId: string): void {
    this.db
      .prepare(`DELETE FROM session_agents WHERE session_id = ? AND agent_id = ?`)
      .run(sessionId, agentId);
  }

  listSessionsForAgent(agentId: string): string[] {
    return (
      this.db
        .prepare(`SELECT session_id AS id FROM session_agents WHERE agent_id = ?`)
        .all(agentId) as unknown as { id: string }[]
    ).map((row) => row.id);
  }

  // ---- agent threads ----

  listAgentThreads(sessionId: string): AgentThreadRow[] {
    return this.db
      .prepare(`SELECT * FROM agent_threads WHERE session_id = ?`)
      .all(sessionId) as unknown as AgentThreadRow[];
  }

  /**
   * Open (or reuse) the context handle for one agent in one session.
   *
   * A thread snapshots the agent's version at open time: if the agent is later
   * edited, the snapshot is what tells us the conversation was built under a
   * different persona, which is otherwise invisible drift.
   */
  ensureAgentThread(input: {
    id: string;
    sessionId: string;
    agentId: string;
    backend: string;
    cwd: string;
    modelSnapshot: string | null;
    agentVersion: number;
    now: number;
  }): AgentThreadRow {
    const existing = this.getAgentThread(input.sessionId, input.agentId);
    if (existing) return existing;
    this.db
      .prepare(
        `INSERT INTO agent_threads
           (id, session_id, agent_id, backend, native_session_id, cwd, model_snapshot,
            agent_version, status, last_seen_seq, created_at, last_used_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?, ?, 'idle', 0, ?, ?)
         ON CONFLICT (session_id, agent_id) DO NOTHING`,
      )
      .run(
        input.id,
        input.sessionId,
        input.agentId,
        input.backend,
        input.cwd,
        input.modelSnapshot,
        input.agentVersion,
        input.now,
        input.now,
      );
    return this.getAgentThread(input.sessionId, input.agentId) as AgentThreadRow;
  }

  /** Advance a thread's room cursor to a timeline position it has been given. */
  setAgentThreadSeenSeq(id: string, seq: number): void {
    this.db
      .prepare(
        `UPDATE agent_threads SET last_seen_seq = MAX(last_seen_seq, ?), last_used_at = ? WHERE id = ?`,
      )
      .run(seq, Date.now(), id);
  }

  setAgentThreadRemoteKey(id: string, remoteThreadKey: string): void {
    this.db
      .prepare(`UPDATE agent_threads SET remote_thread_key = ?, last_used_at = ? WHERE id = ?`)
      .run(remoteThreadKey, Date.now(), id);
  }

  updateAgentThread(
    id: string,
    patch: { cwd?: string; status?: string; modelSnapshot?: string | null },
  ): void {
    const current = this.db.prepare(`SELECT * FROM agent_threads WHERE id = ?`).get(id) as unknown as
      | AgentThreadRow
      | undefined;
    if (!current) return;
    this.db
      .prepare(
        `UPDATE agent_threads SET cwd = ?, status = ?, model_snapshot = ?, last_used_at = ? WHERE id = ?`,
      )
      .run(
        patch.cwd ?? current.cwd,
        patch.status ?? current.status,
        patch.modelSnapshot !== undefined ? patch.modelSnapshot : current.model_snapshot,
        Date.now(),
        id,
      );
  }

  /**
   * Move an existing thread onto a new backend after its agent's runtime
   * changed. A provider conversation id from the previous backend cannot be
   * resumed on the new one, so it is cleared cleanly.
   */
  resetAgentThreadBackend(threadId: string, backend: string): void {
    const row = this.db
      .prepare(`SELECT session_id AS sessionId, agent_id AS agentId FROM agent_threads WHERE id = ?`)
      .get(threadId) as unknown as { sessionId: string; agentId: string } | undefined;
    this.db
      .prepare(
        `UPDATE agent_threads
         SET backend = ?, native_session_id = NULL, native_thread_id = NULL,
             model_snapshot = NULL, status = 'idle', last_used_at = ?
         WHERE id = ?`,
      )
      .run(backend, Date.now(), threadId);
    if (!row) return;
    const leader = this.getSessionLeader(row.sessionId);
    if (leader?.agent_id === row.agentId) {
      this.db
        .prepare(
          `UPDATE sessions SET native_session_id = NULL, model = NULL, model_parameters = NULL WHERE id = ?`,
        )
        .run(row.sessionId);
    }
  }

  deleteAgentThreads(sessionId: string, agentId: string): void {
    this.db
      .prepare(`DELETE FROM agent_threads WHERE session_id = ? AND agent_id = ?`)
      .run(sessionId, agentId);
  }

  /**
   * Drop one thread's provider handle; its history rows stay.
   *
   * `sessions.native_session_id` mirrors the leader's thread for readers that
   * predate agents, so it is cleared too when the reset hits the leader. Leaving
   * it behind would make the legacy column claim a conversation that no longer
   * exists — the next run would resume it and fail all over again.
   */
  clearAgentThreadNativeId(threadId: string): void {
    const row = this.db
      .prepare(`SELECT session_id AS sessionId, agent_id AS agentId FROM agent_threads WHERE id = ?`)
      .get(threadId) as unknown as { sessionId: string; agentId: string } | undefined;
    this.db
      .prepare(
        `UPDATE agent_threads
            SET native_session_id = NULL, native_thread_id = NULL, status = 'broken', last_used_at = ?
          WHERE id = ?`,
      )
      .run(Date.now(), threadId);
    if (!row) return;
    const leader = this.getSessionLeader(row.sessionId);
    if (leader?.agent_id === row.agentId) {
      this.db.prepare(`UPDATE sessions SET native_session_id = NULL WHERE id = ?`).run(row.sessionId);
    }
  }

  /**
   * Whether the builtin runtime has a transcript for this agent in the session.
   *
   * Builtin conversations live in the native transcript tables, not behind a
   * provider session id, so `agent_threads.native_session_id` is always null
   * for them. This is the signal `hasContext` needs instead.
   */
  hasNativeTranscript(sessionId: string, agentId: string): boolean {
    const thread = this.root.messages.getNativeThreadForSession(sessionId, agentId);
    if (!thread) return false;
    const row = this.db
      .prepare(`SELECT 1 AS present FROM native_messages WHERE thread_id = ? LIMIT 1`)
      .get(thread.id);
    return row !== undefined;
  }

  /** Drop the builtin transcript for one agent; the next run starts fresh. */
  clearNativeTranscriptByOwner(sessionId: string, agentId: string): void {
    for (const thread of this.root.messages.listNativeThreads(sessionId)) {
      if (thread.agentId === agentId) this.root.messages.deleteNativeThread(thread.id);
    }
  }

  /** Reset one agent's conversation in one session, keeping its history rows. */
  clearAgentThreadByOwner(sessionId: string, agentId: string): void {
    // Advance the room cursor past everything already on the timeline so the
    // reset agent does not receive pre-reset messages back via `<room-context>`
    // on its next turn.
    const seenSeq = this.root.messages.maxCommittedSeq(sessionId);
    this.db
      .prepare(
        `UPDATE agent_threads
            SET native_session_id = NULL, native_thread_id = NULL, remote_thread_key = NULL,
                status = 'broken', last_seen_seq = MAX(last_seen_seq, ?), last_used_at = ?
          WHERE session_id = ? AND agent_id = ?`,
      )
      .run(seenSeq, Date.now(), sessionId, agentId);
    // `sessions.native_session_id` mirrors the leader's thread for readers that
    // predate agents — notably the scheduler, whose runs carry no thread. If
    // the leader is reset, leaving the mirror behind would resume the very
    // conversation the user just discarded.
    const leader = this.getSessionLeader(sessionId);
    if (leader?.agent_id === agentId) {
      this.db.prepare(`UPDATE sessions SET native_session_id = NULL WHERE id = ?`).run(sessionId);
    }
  }

  /**
   * Distinct (workspace, runtime) pairs that live sessions actually use.
   * Sessions pointing at a workspace that no longer exists are excluded: they
   * cannot be attributed, and seeding an agent for a dangling workspace id
   * would only create junk rows.
   */
  listSessionRuntimePairs(): { workspace_id: string; runtime: string }[] {
    return this.db
      .prepare(
        `SELECT DISTINCT s.workspace_id, s.runtime FROM sessions s
         JOIN workspaces w ON w.id = s.workspace_id
         WHERE s.kind IN ('chat', 'command') AND s.workspace_id IS NOT NULL`,
      )
      .all() as unknown as { workspace_id: string; runtime: string }[];
  }

  /** Workspaces that have a configured default runtime but no sessions to infer from. */
  listWorkspaceDefaultRuntimes(): { id: string; default_runtime: string | null }[] {
    return this.db
      .prepare(`SELECT id, default_runtime FROM workspaces`)
      .all() as unknown as { id: string; default_runtime: string | null }[];
  }

  agentNameTaken(workspaceId: string, name: string): boolean {
    return Boolean(
      this.db
        .prepare(`SELECT 1 FROM agents WHERE workspace_id = ? AND name = ? LIMIT 1`)
        .get(workspaceId, name),
    );
  }

  setWorkspaceDefaultAgent(workspaceId: string, agentId: string): void {
    this.db
      .prepare(`UPDATE workspaces SET default_agent_id = ? WHERE id = ? AND default_agent_id IS NULL`)
      .run(agentId, workspaceId);
  }

  getWorkspaceDefaultAgentId(workspaceId: string): string | null {
    const row = this.db
      .prepare(`SELECT default_agent_id AS id FROM workspaces WHERE id = ?`)
      .get(workspaceId) as unknown as { id: string | null } | undefined;
    return row?.id ?? null;
  }

  /** Backfill step: give every live session a leader row. Set-based, idempotent. */
  backfillSessionLeaders(): number {
    return Number(
      this.db
        .prepare(
          `INSERT OR IGNORE INTO session_agents (session_id, agent_id, role, added_by, joined_at)
           SELECT s.id, a.id, 'leader', NULL, s.created_at
           FROM sessions s
           JOIN workspaces w ON w.id = s.workspace_id
           JOIN agents a ON a.workspace_id = s.workspace_id
                        AND a.is_implicit = 1 AND a.runtime = s.runtime
           WHERE s.kind IN ('chat', 'command') AND s.workspace_id IS NOT NULL`,
        )
        .run().changes,
    );
  }

  /** Backfill step: give every live session one thread per its leader. Idempotent. */
  backfillAgentThreads(): number {
    return Number(
      this.db
        .prepare(
          `INSERT OR IGNORE INTO agent_threads
             (id, session_id, agent_id, backend, native_session_id, cwd,
              agent_version, status, last_seen_seq, created_at, last_used_at)
           SELECT 'th_' || s.id, s.id, sa.agent_id, s.runtime, s.native_session_id, s.cwd,
                  1, 'idle', 0, s.created_at, s.last_active_at
           FROM sessions s
           JOIN workspaces w ON w.id = s.workspace_id
           JOIN session_agents sa ON sa.session_id = s.id AND sa.role = 'leader'
           WHERE s.kind IN ('chat', 'command')`,
        )
        .run().changes,
    );
  }

  /**
   * Backfill step: give room runs the turn they already executed for.
   *
   * `agent_tasks` has known the pairing since turns were introduced; only the
   * run row was missing it. Without this, a client cannot tell that two runs
   * were answers to one question, and redraws the question per run.
   */
  backfillRunTurnIds(): number {
    return Number(
      this.db
        .prepare(
          `UPDATE runs SET turn_id = (
             SELECT t.turn_id FROM agent_tasks t WHERE t.run_id = runs.id LIMIT 1
           )
           WHERE turn_id IS NULL
             AND EXISTS (SELECT 1 FROM agent_tasks t WHERE t.run_id = runs.id)`,
        )
        .run().changes,
    );
  }

  /** Backfill step: attribute runs created before agents to their session leader. */
  backfillRunAttribution(): number {
    return Number(
      this.db
        .prepare(
          `UPDATE runs SET
             agent_id = (
               SELECT sa.agent_id FROM session_agents sa
               WHERE sa.session_id = runs.session_id AND sa.role = 'leader'
             ),
             thread_id = (
               SELECT t.id FROM agent_threads t
               JOIN session_agents sa ON sa.session_id = t.session_id AND sa.agent_id = t.agent_id
               WHERE t.session_id = runs.session_id AND sa.role = 'leader'
               LIMIT 1
             )
           WHERE agent_id IS NULL
             AND session_id IN (SELECT session_id FROM session_agents WHERE role = 'leader')`,
        )
        .run().changes,
    );
  }

  /**
   * Point builtin transcripts at the agent that owns the session.
   *
   * Before agents, every builtin transcript was keyed `agent_id = 'builtin'`.
   * Once the driver passes the real agent id, those rows would no longer be
   * found and every existing conversation would appear to have been forgotten.
   * This rewrites them in place, one session at a time.
   *
   * Only the leader is remapped: a single-agent session is the only shape that
   * existed before, so there is exactly one thread per session to move.
   */
  backfillNativeThreadAgents(): number {
    return Number(
      this.db
        .prepare(
          `UPDATE native_threads
           SET agent_id = (
             SELECT sa.agent_id FROM session_agents sa
             WHERE sa.session_id = native_threads.session_id AND sa.role = 'leader'
           )
           WHERE agent_id = 'builtin'
             AND EXISTS (
               SELECT 1 FROM session_agents sa
               WHERE sa.session_id = native_threads.session_id AND sa.role = 'leader'
             )`,
        )
        .run().changes,
    );
  }

  getSessionLeader(sessionId: string): SessionAgentRow | undefined {
    return this.db
      .prepare(`SELECT * FROM session_agents WHERE session_id = ? AND role = 'leader'`)
      .get(sessionId) as unknown as SessionAgentRow | undefined;
  }

  getAgentThread(sessionId: string, agentId: string): AgentThreadRow | undefined {
    return this.db
      .prepare(`SELECT * FROM agent_threads WHERE session_id = ? AND agent_id = ?`)
      .get(sessionId, agentId) as unknown as AgentThreadRow | undefined;
  }

  /** Reconciliation helpers for `scripts/verify-shadow-tables.ts` (read-only). */

  /**
   * (workspace, runtime) pairs carrying more than one implicit agent. The
   * deterministic-id seeding should make this impossible, so a hit means the
   * seeding path was bypassed or the schema drifted.
   */
  listDuplicateImplicitAgents(): { workspace_id: string; runtime: string; count: number }[] {
    return this.db
      .prepare(
        `SELECT workspace_id, runtime, COUNT(*) AS count FROM agents
         WHERE is_implicit = 1 AND runtime IS NOT NULL
         GROUP BY workspace_id, runtime HAVING COUNT(*) > 1`,
      )
      .all() as unknown as { workspace_id: string; runtime: string; count: number }[];
  }

  /** Implicit agents whose workspace no longer exists. */
  listDanglingImplicitAgents(): string[] {
    return (
      this.db
        .prepare(
          `SELECT a.id AS id FROM agents a
           WHERE a.is_implicit = 1
             AND NOT EXISTS (SELECT 1 FROM workspaces w WHERE w.id = a.workspace_id)`,
        )
        .all() as unknown as { id: string }[]
    ).map((row) => row.id);
  }

  /** Shadow-table health counters used by `scripts/verify-shadow-tables.ts`. */  shadowTableCounts(): {
    liveSessions: number;
    withLeader: number;
    withThread: number;
    threads: number;
    orphanThreads: number;
    dualWriteMismatch: number;
  } {
    const count = (sql: string): number =>
      Number((this.db.prepare(sql).get() as unknown as { n: number }).n);
    return {
      liveSessions: count(`SELECT COUNT(*) AS n FROM sessions WHERE kind IN ('chat','command')`),
      withLeader: count(
        `SELECT COUNT(*) AS n FROM sessions s
         WHERE s.kind IN ('chat','command')
           AND EXISTS (SELECT 1 FROM session_agents sa
                       WHERE sa.session_id = s.id AND sa.role = 'leader')`,
      ),
      withThread: count(
        `SELECT COUNT(*) AS n FROM sessions s
         WHERE s.kind IN ('chat','command')
           AND EXISTS (SELECT 1 FROM agent_threads t WHERE t.session_id = s.id)`,
      ),
      threads: count(`SELECT COUNT(*) AS n FROM agent_threads`),
      orphanThreads: count(
        `SELECT COUNT(*) AS n FROM agent_threads t
         WHERE NOT EXISTS (SELECT 1 FROM sessions s WHERE s.id = t.session_id)`,
      ),
      // Only compares rows where both sides carry a value: NULL on either side
      // means "not known yet", not a mismatch.
      dualWriteMismatch: count(
        `SELECT COUNT(*) AS n FROM sessions s
         JOIN agent_threads t ON t.session_id = s.id
         WHERE s.native_session_id IS NOT NULL AND t.native_session_id IS NOT NULL
           AND s.native_session_id <> t.native_session_id`,
      ),
    };
  }
}
