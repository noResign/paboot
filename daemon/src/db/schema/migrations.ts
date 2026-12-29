import type { DatabaseSync } from 'node:sqlite';
import { BASE_SCHEMA_SQL } from './tables.js';

export interface SchemaMigration {
  readonly version: number;
  readonly name: string;
  up(sql: DatabaseSync): void;
}

/** SQLite has no `ADD COLUMN IF NOT EXISTS`; probe PRAGMA before altering. */
export function ensureColumn(sql: DatabaseSync, table: string, column: string, ddl: string): void {
  if (hasColumn(sql, table, column)) return;
  sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}

/** Rename is a no-op on a fresh database, where the new name already exists. */
export function ensureRenamedColumn(sql: DatabaseSync, table: string, from: string, to: string): void {
  if (!hasColumn(sql, table, from) || hasColumn(sql, table, to)) return;
  sql.exec(`ALTER TABLE ${table} RENAME COLUMN ${from} TO ${to}`);
}

export function hasColumn(sql: DatabaseSync, table: string, column: string): boolean {
  const columns = sql.prepare(`PRAGMA table_info(${table})`).all() as unknown as { name: string }[];
  return columns.some((c) => c.name === column);
}

/**
 * Move agent-name uniqueness from workspace-wide to scope-aware:
 * workspace assistants are unique by name; temporary cabinet members are
 * unique only inside their own meeting. Older databases carry an inline
 * UNIQUE(workspace_id, name) constraint, which SQLite can only remove by
 * rebuilding the table.
 */
function migrateAgentNamesToPanelScope(sql: DatabaseSync): void {
  const row = sql
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'agents'`)
    .get() as unknown as { sql?: string } | undefined;
  const legacyGlobalUnique =
    typeof row?.sql === 'string' &&
    /UNIQUE\s*\(\s*workspace_id\s*,\s*name\s*\)/i.test(row.sql);

  if (legacyGlobalUnique) {
    // The legacy table has no dependants (no FKs/views), but SQLite would
    // otherwise re-parse every trigger on RENAME. Keep the rename local.
    sql.exec('PRAGMA legacy_alter_table = ON');
    try {
      // The migration runner owns the outer transaction. Derive the new
      // definition from the live table instead of hardcoding columns: older
      // databases may carry columns this tree no longer names.
      const createSql = row.sql!
        .replace(/^CREATE TABLE\s+["`]?agents["`]?/i, 'CREATE TABLE agents_new')
        .replace(/,\s*UNIQUE\s*\(\s*workspace_id\s*,\s*name\s*\)/i, '');
      sql.exec('DROP TABLE IF EXISTS agents_new');
      sql.exec(createSql);
      const columns = (
        sql.prepare(`PRAGMA table_info("agents")`).all() as unknown as {
          name: string;
        }[]
      ).map((column) => column.name);
      const quoted = columns.map((name) => `"${name.replace(/"/g, '""')}"`).join(', ');
      sql.exec(`INSERT INTO agents_new (${quoted}) SELECT ${quoted} FROM agents`);
      sql.exec(`DROP TABLE agents`);
      sql.exec(`ALTER TABLE agents_new RENAME TO agents`);
    } finally {
      sql.exec('PRAGMA legacy_alter_table = OFF');
    }
  }

  // Hosts created under the old constraint may carry a numeric suffix.
  sql.exec(`
    UPDATE agents SET name = '首辅'
    WHERE panel_id IS NOT NULL
      AND name <> '首辅'
      AND (name LIKE '首辅·%' OR name GLOB '首辅[0-9]*')
      AND NOT EXISTS (
        SELECT 1 FROM agents other
        WHERE other.panel_id = agents.panel_id AND other.name = '首辅'
      )
  `);

  sql.exec(
    `CREATE INDEX IF NOT EXISTS idx_agents_workspace ON agents (workspace_id, enabled);`,
  );
  sql.exec(`CREATE INDEX IF NOT EXISTS idx_agents_panel ON agents (panel_id);`);
  sql.exec(
    `CREATE UNIQUE INDEX IF NOT EXISTS ux_agents_workspace_name
       ON agents (workspace_id, name) WHERE panel_id IS NULL;`,
  );
  sql.exec(
    `CREATE UNIQUE INDEX IF NOT EXISTS ux_agents_panel_name
       ON agents (panel_id, name) WHERE panel_id IS NOT NULL;`,
  );
}

/**
 * Ordered schema migrations. New schema changes must append a new entry with
 * an incremented `version` instead of adding `ensureColumn` calls to v1.
 */
export const MIGRATIONS: readonly SchemaMigration[] = [
  {
    version: 1,
    name: 'baseline',
    up(sql: DatabaseSync): void {
      sql.exec(BASE_SCHEMA_SQL);
    // Renaming a column makes SQLite reparse existing triggers. The ends
    // guards reference workspaces.family, which predates this migration on
    // legacy databases, so provide it before any RENAME COLUMN runs.
    ensureColumn(sql, 'workspaces', 'family', "TEXT NOT NULL DEFAULT 'dev'");
    // Only Claude existed when this column was named for it; Codex stores its
    // thread id in the same slot. Rename before any read so old daemons keep
    // their sessions instead of silently starting fresh ones.
    ensureRenamedColumn(sql, 'sessions', 'claude_session_id', 'native_session_id');
    ensureColumn(sql, 'sessions', 'workspace_id', 'TEXT');
    ensureColumn(sql, 'sessions', 'permission_mode', "TEXT NOT NULL DEFAULT 'ask'");
    ensureColumn(sql, 'sessions', 'model', 'TEXT');
    ensureColumn(sql, 'sessions', 'model_parameters', 'TEXT');
    sql.exec(`CREATE INDEX IF NOT EXISTS idx_sessions_workspace ON sessions (workspace_id, last_active_at DESC);`);
    // A client-supplied command id makes `POST /api/chat` idempotent: a retry
    // (dropped response, flaky link) re-attaches to the run it already started
    // instead of starting a second one. NULL for callers that don't send one.
    ensureColumn(sql, 'runs', 'command_id', 'TEXT');
    ensureColumn(sql, 'sessions', 'kind', "TEXT NOT NULL DEFAULT 'chat'");
    ensureColumn(sql, 'sessions', 'purpose', 'TEXT');
    ensureColumn(sql, 'sessions', 'plan_id', 'TEXT');
    sql.exec(
      `CREATE INDEX IF NOT EXISTS idx_sessions_plan ON sessions (workspace_id, plan_id);`,
    );
    ensureColumn(sql, 'agents', 'panel_id', 'TEXT');
    sql.exec(
      `CREATE INDEX IF NOT EXISTS idx_agents_panel ON agents (panel_id);`,
    );
    migrateAgentNamesToPanelScope(sql);
    ensureColumn(sql, 'advisor_templates', 'runtime', 'TEXT');
    ensureColumn(sql, 'advisor_templates', 'source_agent_id', 'TEXT');
    sql.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS ux_advisor_templates_source
         ON advisor_templates (workspace_id, source_agent_id)
         WHERE source_agent_id IS NOT NULL`,
    );
    ensureColumn(sql, 'agent_tasks', 'panel_id', 'TEXT');
    ensureColumn(sql, 'agent_tasks', 'panel_phase', 'TEXT');
    ensureColumn(sql, 'agent_tasks', 'panel_round', 'INTEGER');
    sql.exec(
      `CREATE INDEX IF NOT EXISTS idx_agent_tasks_panel ON agent_tasks (panel_id, created_at);`,
    );
    ensureColumn(sql, 'runs', 'task_id', 'TEXT');
    ensureColumn(sql, 'runs', 'trigger', "TEXT NOT NULL DEFAULT 'user'");
    ensureColumn(sql, 'runs', 'permission_mode', 'TEXT');
    sql.exec(
      `CREATE INDEX IF NOT EXISTS idx_runs_task ON runs (task_id, started_at DESC);`,
    );
    ensureColumn(sql, 'runs', 'model_parameters', 'TEXT');
    ensureColumn(sql, 'runs', 'attachment_ids', "TEXT NOT NULL DEFAULT '[]'");

    // ── Multi-agent shadow columns (P0) ───────────────────────────────
    // Same contract as the shadow tables above: written, never read by the
    // request path yet. `session_id`/`runtime` stay the source of truth until
    // P1 flips the read path over.
    ensureColumn(sql, 'workspaces', 'default_agent_id', 'TEXT');
    ensureColumn(sql, 'runs', 'agent_id', 'TEXT');
    ensureColumn(sql, 'runs', 'thread_id', 'TEXT');
    ensureColumn(sql, 'runs', 'turn_id', 'TEXT');
    ensureColumn(sql, 'runs', 'parent_run_id', 'TEXT');
    // NULL = authored by the user; set once a message is attributed to an agent.
    ensureColumn(sql, 'messages', 'agent_id', 'TEXT');
    ensureColumn(sql, 'messages', 'turn_id', 'TEXT');
    ensureColumn(sql, 'messages', 'task_id', 'TEXT');
    // Timeline position. NULL while streaming; assigned once at commit time so
    // the order users see can never be reshuffled by a late-finishing task.
    ensureColumn(sql, 'messages', 'committed_seq', 'INTEGER');
    // Room-level multiplexed SSE: room_seq orders frames within one session.
    ensureColumn(sql, 'events', 'session_id', 'TEXT');
    ensureColumn(sql, 'events', 'room_seq', 'INTEGER');
    sql.exec(
      `CREATE INDEX IF NOT EXISTS idx_events_room ON events (session_id, room_seq);`,
    );
    sql.exec(
      `CREATE INDEX IF NOT EXISTS idx_runs_agent ON runs (agent_id, started_at DESC);`,
    );
    sql.exec(
      `CREATE INDEX IF NOT EXISTS idx_messages_committed ON messages (session_id, committed_seq);`,
    );

    // ── Peer / P3 columns ─────────────────────────────────────────────
    // `messages.source='peer'` is written when the text came from another
    // daemon; memory capture skips those rows structurally (no tag parsing).
    // `client_run_id` is B's idempotency key; `remote_run_id` is what B must
    // cancel/reconcile against A after a restart.
    ensureColumn(sql, 'messages', 'source', 'TEXT');
    ensureColumn(sql, 'runs', 'peer_id', 'TEXT');
    ensureColumn(sql, 'runs', 'client_run_id', 'TEXT');
    ensureColumn(sql, 'runs', 'remote_run_id', 'TEXT');
    ensureColumn(sql, 'peer_tokens', 'expires_at', 'INTEGER');
    ensureColumn(sql, 'peers', 'server_id', "TEXT NOT NULL DEFAULT ''");
    ensureColumn(sql, 'peers', 'remote_agent_id', 'TEXT');
    // P3.1 shipped machine-wide rows keyed by serverId; they remain valid as
    // one-agent connections, so backfill the server identity instead of dropping.
    sql.exec(`UPDATE peers SET server_id = id WHERE server_id = ''`);
    sql.exec(
      `CREATE INDEX IF NOT EXISTS idx_peers_remote
         ON peers (direction, server_id, remote_agent_id);`,
    );
    // Idempotency is per peer: two machines may both number their calls "1".
    // The early global index shipped in P3.1; replace it with the composite one.
    sql.exec(`DROP INDEX IF EXISTS idx_runs_client_run;`);
    sql.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_runs_peer_client_run
         ON runs (peer_id, client_run_id);`,
    );
    // A turn retry (dropped response, double Enter, flaky link) must not become
    // a second question. NULL is allowed for turns sent by older clients.
    ensureColumn(sql, 'session_turns', 'command_id', 'TEXT');
    // Room turns share one attachment list across every task/run they start.
    ensureColumn(sql, 'session_turns', 'attachment_ids', "TEXT NOT NULL DEFAULT '[]'");
    sql.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_session_turns_command ON session_turns (command_id);`,
    );

    ensureColumn(sql, 'workspaces', 'is_builtin', 'INTEGER NOT NULL DEFAULT 0');
    ensureColumn(sql, 'workspaces', 'family', "TEXT NOT NULL DEFAULT 'dev'");
    ensureColumn(sql, 'workspaces', 'profile_mode', "TEXT NOT NULL DEFAULT 'portable'");
    ensureColumn(sql, 'workspaces', 'life_readable', 'INTEGER NOT NULL DEFAULT 0');
    ensureColumn(sql, 'workspaces', 'default_runtime', 'TEXT');
    ensureColumn(sql, 'workspaces', 'default_permission_mode', 'TEXT');
    ensureColumn(sql, 'workspaces', 'builtin_key', 'TEXT');
    ensureColumn(sql, 'workspaces', 'builtin_hold_default', 'INTEGER NOT NULL DEFAULT 0');
    // Must run after ensureColumn: an old database has no `builtin_key` column
    // when the initial CREATE TABLE executes.
    sql.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS ux_workspaces_builtin_key
         ON workspaces(builtin_key) WHERE builtin_key IS NOT NULL;`,
    );
    ensureColumn(sql, 'sessions', 'end_id', 'TEXT');
    ensureColumn(sql, 'ends', 'summary', "TEXT NOT NULL DEFAULT ''");
    ensureColumn(sql, 'ends', 'notes', "TEXT NOT NULL DEFAULT ''");
    ensureColumn(sql, 'sessions', 'memory_mode', "TEXT NOT NULL DEFAULT 'normal'");
    ensureColumn(sql, 'sessions', 'memory_capture_after_message_id', 'INTEGER NOT NULL DEFAULT 0');
    sql.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_runs_command ON runs (command_id);`);

    // 一次性清理：早期版本只在「加快捷」时去重，反向（先有书签、后把同一目录授权）
    // 会留下重复行，tab 行上于是出现两个相同目录。`addWorkspaceDir` 现在顺手删书签，
    // 但已经写进去的重复行得在这里抹掉。幂等，之后每次都查不到东西。
    sql.exec(`
      DELETE FROM workspace_shortcut_dirs
      WHERE EXISTS (
        SELECT 1 FROM workspaces w WHERE w.id = workspace_shortcut_dirs.workspace_id
          AND w.path = workspace_shortcut_dirs.path
      ) OR EXISTS (
        SELECT 1 FROM workspace_dirs d WHERE d.workspace_id = workspace_shortcut_dirs.workspace_id
          AND d.path = workspace_shortcut_dirs.path
      );
    `);
    },
  },
  {
    version: 2,
    name: 'restore-split-plan-indexes',
    up(sql: DatabaseSync): void {
      // The first split schema accidentally omitted three indexes that were
      // present in the original monolith. Keep this as a migration as well as
      // restoring the baseline so databases already stamped v1 are repaired.
      sql.exec(`
        CREATE INDEX IF NOT EXISTS idx_events_run_seq ON events (run_id, seq);
        CREATE INDEX IF NOT EXISTS idx_deploy_jobs_created ON deploy_jobs (created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_peer_threads_session ON peer_threads (session_id);
      `);
    },
  },
  {
    version: 3,
    name: 'reset-peer-access-contracts',
    up(sql: DatabaseSync): void {
      // v2 replaces the machine-trust/full-access contract with read/write.
      // Old bearer credentials and pairings cannot be safely reinterpreted, so
      // disable projected peers and clear only the sharing state. Chat history
      // remains in place; users can remove now-disabled remote agents manually.
      sql.exec(`UPDATE agents SET enabled = 0, updated_at = updated_at WHERE kind = 'peer';`);
      sql.exec(`DELETE FROM peer_threads;`);
      sql.exec(`DELETE FROM peer_tokens;`);
      sql.exec(`DELETE FROM peer_invites;`);
      sql.exec(`DELETE FROM peers;`);
      sql.exec(`DELETE FROM exposed_agents;`);
    },
  },
  {
    version: 4,
    name: 'cache-peer-access-on-projected-agents',
    up(sql: DatabaseSync): void {
      ensureColumn(sql, 'agents', 'peer_access', 'TEXT');
    },
  },
  {
    version: 5,
    name: 'run-untrusted-input',
    up(sql: DatabaseSync): void {
      ensureColumn(sql, 'runs', 'untrusted_input', 'INTEGER NOT NULL DEFAULT 0');
    },
  },
  {
    version: 6,
    name: 'dev-workspace-profile-mode-default-off',
    up(sql: DatabaseSync): void {
      // Dev workspaces previously ignored `profile_mode` while the column carried
      // a `portable` default. Memory v2 honors `profile_mode` (`off` | `portable`)
      // on dev workspaces and isolates them by default.
      sql.exec(`UPDATE workspaces SET profile_mode = 'off' WHERE family = 'dev';`);
    },
  },
  {
    version: 7,
    name: 'direct-bot-sessions',
    up(sql: DatabaseSync): void {
      // Marks 1:1 sessions created directly with a defined Bot so clients can
      // omit group-room UI and the daemon can refuse adding extra members.
      ensureColumn(sql, 'sessions', 'direct_agent_id', 'TEXT');
      sql.exec(`
        UPDATE sessions
        SET direct_agent_id = (
          SELECT sa.agent_id
          FROM session_agents sa
          JOIN agents a ON a.id = sa.agent_id
          WHERE sa.session_id = sessions.id
            AND sa.role = 'leader'
            AND a.is_implicit = 0
            AND a.panel_id IS NULL
        )
        WHERE kind = 'chat'
          AND purpose IS NULL
          AND direct_agent_id IS NULL
          AND (SELECT COUNT(*) FROM session_agents sa2 WHERE sa2.session_id = sessions.id) = 1
          AND EXISTS (
            SELECT 1 FROM session_agents sa
            JOIN agents a ON a.id = sa.agent_id
            WHERE sa.session_id = sessions.id
              AND sa.role = 'leader'
              AND a.is_implicit = 0
              AND a.panel_id IS NULL
          );
      `);
    },
  },
  {
    version: 8,
    name: 'quick-prompts',
    up(sql: DatabaseSync): void {
      sql.exec(`
        CREATE TABLE IF NOT EXISTS quick_prompts (
          id TEXT PRIMARY KEY,
          scope_type TEXT NOT NULL CHECK (scope_type IN ('session', 'agent')),
          scope_id TEXT NOT NULL,
          label TEXT NOT NULL DEFAULT '',
          content TEXT NOT NULL,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_quick_prompts_scope
          ON quick_prompts (scope_type, scope_id, sort_order, created_at);
      `);
    },
  },
  {
    version: 9,
    name: 'narrow-direct-bot-backfill',
    up(sql: DatabaseSync): void {
      // Plan-implementation sessions and scheduled-task sessions may bind a
      // single custom Bot without intending to become locked 1:1 chats.
      sql.exec(`
        UPDATE sessions
        SET direct_agent_id = NULL
        WHERE direct_agent_id IS NOT NULL
          AND (
            plan_id IS NOT NULL
            OR EXISTS (
              SELECT 1 FROM scheduled_tasks st WHERE st.session_id = sessions.id
            )
          );
      `);
    },
  },
  {
    version: 10,
    name: 'agent-history-retention',
    up(sql: DatabaseSync): void {
      // Per-Bot auto-pruning window (days) for permanent 1:1 chats; NULL = keep forever.
      ensureColumn(sql, 'agents', 'history_retention_days', 'INTEGER');
    },
  },
  {
    version: 11,
    name: 'session-room-seq-floor',
    up(sql: DatabaseSync): void {
      // Monotonic room_seq floor preserved when old events are pruned so
      // open clients never see room_seq wrap back below their cursor.
      ensureColumn(sql, 'sessions', 'room_seq_floor', 'INTEGER NOT NULL DEFAULT 0');
    },
  },
  {
    version: 12,
    name: 'remove-ends',
    up(sql: DatabaseSync): void {
      // The workspace Ends concept is retired in favor of Space Templates and
      // per-Bot directories/instructions. Drop the end tables and triggers so
      // both fresh and upgraded databases share the exact same schema contract.
      sql.exec(`
        DROP TRIGGER IF EXISTS ends_family_guard_ins;
        DROP TRIGGER IF EXISTS ends_family_guard_upd;
        DROP INDEX IF EXISTS ux_ends_one_life;
        DROP INDEX IF EXISTS idx_session_ends_end;
        DROP TABLE IF EXISTS session_ends;
        DROP TABLE IF EXISTS end_roots;
        DROP TABLE IF EXISTS ends;
      `);
    },
  },
  {
    version: 13,
    name: 'space-templates',
    up(sql: DatabaseSync): void {
      // Decouple reusable space templates (1:N across workspaces) from
      // singleton managed spaces (`builtin_key`), add managed multi-repo cwd
      // flag, and tag template-seeded Bots so user edits/deletions are respected.
      ensureColumn(sql, 'workspaces', 'template_key', 'TEXT');
      ensureColumn(sql, 'workspaces', 'template_version', 'TEXT');
      ensureColumn(sql, 'workspaces', 'is_managed_cwd', 'INTEGER NOT NULL DEFAULT 0');
      ensureColumn(sql, 'agents', 'template_bot_key', 'TEXT');
      sql.exec(`
        UPDATE workspaces
        SET template_key = builtin_key
        WHERE builtin_key IS NOT NULL AND template_key IS NULL;
      `);
    },
  },
  {
    version: 14,
    name: 'session-committed-seq-floor-and-direct-index',
    up(sql: DatabaseSync): void {
      // Monotonic committed_seq floor preserved across history pruning / clear-history
      // so message timelines never wrap back to 1 and desync agent_threads.last_seen_seq.
      ensureColumn(sql, 'sessions', 'committed_seq_floor', 'INTEGER NOT NULL DEFAULT 0');
      sql.exec(`
        CREATE INDEX IF NOT EXISTS idx_sessions_direct_agent
          ON sessions(workspace_id, direct_agent_id)
          WHERE direct_agent_id IS NOT NULL;
      `);
    },
  },
  {
    version: 15,
    name: 'lift-writable-bot-ceiling',
    up(sql: DatabaseSync): void {
      // Client UIs never exposed `permissionCeiling`, so writable user/template
      // Bots were previously stuck at the silent default `ask`/`acceptEdits`
      // and unexpectedly clamped `auto`/`bypass` sessions. Lift non-read-only,
      // non-peer Bots to `bypass` so the session mode + global security profile
      // govern execution while `read_only = 1` remains hard-enforced.
      sql.exec(`
        UPDATE agents
        SET permission_ceiling = 'bypass'
        WHERE read_only = 0
          AND kind <> 'peer'
          AND permission_ceiling IN ('ask', 'acceptEdits');
      `);
    },
  },
  {
    version: 16,
    name: 'default-permission-mode-auto',
    up(sql: DatabaseSync): void {
      // UI streamlined to 3 tiers (`acceptEdits < auto < bypass`) with `auto` as
      // the new default. Upgrade previously unconfigured `ask` defaults on
      // global settings and workspaces while leaving existing sessions intact
      // for protocol backwards compatibility.
      sql.exec(`
        UPDATE settings
        SET value = 'auto'
        WHERE key = 'default_permission_mode' AND value = 'ask';
        UPDATE workspaces
        SET default_permission_mode = 'auto'
        WHERE default_permission_mode = 'ask';
      `);
    },
  },
  {
    version: 17,
    name: 'permission-modes-readonly-auto-bypass',
    up(sql: DatabaseSync): void {
      // Consolidate permission modes cleanly to `readOnly | auto | bypass`.
      // Rewrite any legacy `ask` / `acceptEdits` rows across settings, workspaces,
      // sessions and agent ceilings so no stale modes remain in SQLite.
      sql.exec(`
        UPDATE settings
        SET value = 'auto'
        WHERE key = 'default_permission_mode'
          AND value NOT IN ('readOnly', 'auto', 'bypass');
        UPDATE workspaces
        SET default_permission_mode = 'auto'
        WHERE default_permission_mode IS NOT NULL
          AND default_permission_mode NOT IN ('readOnly', 'auto', 'bypass');
        UPDATE sessions
        SET permission_mode = 'auto'
        WHERE permission_mode NOT IN ('readOnly', 'auto', 'bypass');
        UPDATE agents
        SET permission_ceiling = CASE WHEN read_only = 1 THEN 'readOnly' ELSE 'bypass' END
        WHERE kind <> 'peer'
          AND permission_ceiling NOT IN ('readOnly', 'auto', 'bypass');
      `);
    },
  },
  {
    version: 18,
    name: 'turn-id-indexes-for-history-pruning',
    up(sql: DatabaseSync): void {
      // Composite indexes backing O(log n) history pruning and live-run checks
      // instead of O(n^2) full-table scans on turn_id / status.
      sql.exec(`
        CREATE INDEX IF NOT EXISTS idx_messages_session_turn ON messages (session_id, turn_id);
        CREATE INDEX IF NOT EXISTS idx_runs_session_turn ON runs (session_id, turn_id);
        CREATE INDEX IF NOT EXISTS idx_agent_tasks_session_turn ON agent_tasks (session_id, turn_id);
        CREATE INDEX IF NOT EXISTS idx_runs_session_status ON runs (session_id, status);
      `);
    },
  },
  {
    version: 19,
    name: 'agent-system-role',
    up(sql: DatabaseSync): void {
      // System-managed agent roles (currently `space_manager`: one built-in
      // workspace steward per workspace, locked to the in-process builtin
      // runtime and protected against permanent deletion).
      ensureColumn(sql, 'agents', 'system_role', 'TEXT');
      sql.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_agents_workspace_system_role
          ON agents (workspace_id, system_role)
          WHERE system_role IS NOT NULL;
      `);
    },
  },
  {
    version: 20,
    name: 'session-parent-and-delegation',
    up(sql: DatabaseSync): void {
      // Parent-child session hierarchy for delegated worker sessions spawned
      // by the built-in space manager, plus a batch key for auto-summary.
      ensureColumn(sql, 'sessions', 'parent_session_id', 'TEXT');
      ensureColumn(sql, 'sessions', 'delegation_batch_id', 'TEXT');
      sql.exec(`
        CREATE INDEX IF NOT EXISTS idx_sessions_parent
          ON sessions (parent_session_id)
          WHERE parent_session_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_sessions_delegation_batch
          ON sessions (delegation_batch_id)
          WHERE delegation_batch_id IS NOT NULL;
      `);
    },
  },
  {
    version: 21,
    name: 'events-usage-index',
    up(sql: DatabaseSync): void {
      // Partial index so `usageForRuns` / `contextUsageForRuns` jump straight
      // to `usage` frames instead of scanning thousands of streaming deltas.
      sql.exec(`
        CREATE INDEX IF NOT EXISTS idx_events_run_usage
          ON events (run_id, seq)
          WHERE type = 'usage';
      `);
    },
  },
  {
    version: 22,
    name: 'session-overview-items',
    up(sql: DatabaseSync): void {
      // Concise human+AI maintained overview bullets attached to a session.
      sql.exec(`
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
      `);
    },
  },
];
