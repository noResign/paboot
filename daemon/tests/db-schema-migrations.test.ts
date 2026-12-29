import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { Db } from '../src/db/db';
import { CURRENT_SCHEMA_VERSION, applySchema } from '../src/db/schema/apply';
import type { SchemaMigration } from '../src/db/schema/migrations';

const dirs: string[] = [];
const EXPECTED_OBJECTS = `
advisor_templates
agent_tasks
agent_threads
agents
attachments
audit_log
deletion_outbox
deploy_jobs
events
exposed_agents
idx_advisor_templates_workspace
idx_agent_tasks_agent
idx_agent_tasks_panel
idx_agent_tasks_run
idx_agent_tasks_session
idx_agent_tasks_session_turn
idx_agent_tasks_status
idx_agent_threads_agent
idx_agents_panel
idx_agents_workspace
idx_agents_workspace_system_role
idx_attachments_session
idx_deploy_jobs_created
idx_events_room
idx_events_run_seq
idx_events_run_usage
idx_mcp_servers_enabled
idx_messages_committed
idx_messages_session_turn
idx_native_compactions_thread
idx_native_messages_context
idx_native_messages_thread_seq
idx_native_threads_parent
idx_native_threads_session
idx_notification_outbox_due
idx_panels_workspace
idx_peer_invites_hash
idx_peer_threads_session
idx_peer_tokens_hash
idx_peer_tokens_peer
idx_peers_direction
idx_peers_remote
idx_quick_prompts_scope
idx_runs_agent
idx_runs_command
idx_runs_peer_client_run
idx_runs_session_status
idx_runs_session_turn
idx_runs_task
idx_session_agents_agent
idx_session_overview_session_created
idx_session_turns_command
idx_session_turns_session
idx_sessions_delegation_batch
idx_sessions_direct_agent
idx_sessions_parent
idx_sessions_plan
idx_sessions_workspace
idx_tasks_due
idx_tasks_session
idx_tasks_workspace
idx_todo_subtasks_todo
idx_todo_tags_tag
idx_todos_source
idx_todos_status_due
idx_todos_workspace
mcp_servers
memory_settings
messages
native_compactions
native_messages
native_threads
notification_outbox
panels
peer_invites
peer_threads
peer_tokens
peers
quick_prompts
runs
scheduled_tasks
session_agents
session_overview_items
session_permission_grants
session_turns
sessions
settings
todo_subtasks
todo_tags
todos
ux_advisor_templates_name
ux_advisor_templates_source
ux_agents_panel_name
ux_agents_workspace_name
ux_workspaces_builtin_key
workspace_dirs
workspace_shortcut_dirs
workspaces
`
  .trim()
  .split('\n')
  .sort();

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDb(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paboot-schema-'));
  dirs.push(dir);
  return path.join(dir, 'paboot.sqlite');
}

function normalizeSql(value: string | null): string | null {
  return value === null ? null : value.replace(/\s+/g, ' ').trim();
}

function definitionSnapshot(sql: DatabaseSync): string[] {
  return (
    sql
      .prepare(
        `SELECT type || ':' || name || ':' || tbl_name || ':' ||
                COALESCE(sql, '<implicit>')
         FROM sqlite_master
         WHERE name NOT LIKE 'sqlite_%'
         ORDER BY type, name`,
      )
      .all() as Array<Record<string, string>>
  ).map((row) => normalizeSql(Object.values(row)[0]!)!);
}

function objectNames(sql: DatabaseSync): string[] {
  return (
    sql
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type IN ('table', 'index', 'trigger') AND name NOT LIKE 'sqlite_%'
         ORDER BY name`,
      )
      .all() as Array<{ name: string }>
  ).map((row) => row.name);
}

function quoteIdentifier(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function logicalSchemaContract(sql: DatabaseSync): unknown[] {
  const tables = (
    sql
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
         ORDER BY name`,
      )
      .all() as Array<{ name: string }>
  ).map(({ name }) => {
    const quoted = quoteIdentifier(name);
    const columns = (
      sql.prepare(`PRAGMA table_info(${quoted})`).all() as Array<{
        name: string;
        type: string;
        notnull: number;
        dflt_value: string | null;
        pk: number;
      }>
    )
      .map((column) => ({
        name: column.name,
        type: column.type,
        notNull: column.notnull,
        default: column.dflt_value,
        primaryKey: column.pk,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const indexes = (
      sql.prepare(`PRAGMA index_list(${quoted})`).all() as Array<{
        name: string;
        unique: number;
        origin: string;
        partial: number;
      }>
    )
      .map((index) => ({
        name: index.name,
        unique: index.unique,
        origin: index.origin,
        partial: index.partial,
        sql: normalizeSql(
          (
            sql.prepare(`SELECT sql FROM sqlite_master WHERE name = ?`).get(index.name) as
              | { sql: string | null }
              | undefined
          )?.sql ?? null,
        ),
        columns: (
          sql.prepare(`PRAGMA index_xinfo(${quoteIdentifier(index.name)})`).all() as Array<{
            seqno: number;
            cid: number;
            name: string | null;
            desc: number;
            coll: string;
            key: number;
          }>
        )
          .filter((column) => column.key === 1)
          .sort((a, b) => a.seqno - b.seqno)
          .map((column) => ({
            name: column.name,
            desc: column.desc,
            coll: column.coll,
          })),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const triggers = (
      sql
        .prepare(
          `SELECT name, sql FROM sqlite_master
           WHERE type = 'trigger' AND tbl_name = ? ORDER BY name`,
        )
        .all(name) as Array<{ name: string; sql: string }>
    ).map((trigger) => ({
      name: trigger.name,
      sql: normalizeSql(trigger.sql),
    }));
    const foreignKeys = (
      sql.prepare(`PRAGMA foreign_key_list(${quoted})`).all() as Array<{
        id: number;
        seq: number;
        table: string;
        from: string;
        to: string;
        on_update: string;
        on_delete: string;
        match: string;
      }>
    )
      .sort((a, b) => a.id - b.id || a.seq - b.seq)
      .map((key) => ({
        table: key.table,
        from: key.from,
        to: key.to,
        onUpdate: key.on_update,
        onDelete: key.on_delete,
        match: key.match,
      }));
    return { name, columns, indexes, triggers, foreignKeys };
  });
  return [...tables, { objectNames: objectNames(sql) }];
}

function freshLogicalContract(): unknown[] {
  const file = tempDb();
  new Db(file).close();
  const sql = new DatabaseSync(file);
  try {
    return logicalSchemaContract(sql);
  } finally {
    sql.close();
  }
}

describe('daemon schema migrations', () => {
  it('matches the golden schema definitions', () => {
    const file = tempDb();
    new Db(file).close();
    const sql = new DatabaseSync(file);
    expect(definitionSnapshot(sql)).toMatchSnapshot();
    sql.close();
  });

  it('stamps a fresh database and is idempotent on reopen', () => {
    const file = tempDb();
    const first = new Db(file);
    first.close();

    const sql = new DatabaseSync(file);
    const before = definitionSnapshot(sql);
    expect(objectNames(sql)).toEqual(EXPECTED_OBJECTS);
    expect((sql.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(
      CURRENT_SCHEMA_VERSION,
    );
    applySchema(sql);
    expect(definitionSnapshot(sql)).toEqual(before);
    sql.close();

    const reopened = new Db(file);
    reopened.close();
    const verified = new DatabaseSync(file);
    expect(definitionSnapshot(verified)).toEqual(before);
    verified.close();
  });

  it('upgrades an unversioned legacy database without losing its sessions', () => {
    const file = tempDb();
    const old = new DatabaseSync(file);
    old.exec(`
      CREATE TABLE workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        path TEXT NOT NULL UNIQUE,
        family TEXT NOT NULL DEFAULT 'dev',
        is_default INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER NOT NULL
      );
      CREATE TABLE ends (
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
      CREATE TRIGGER ends_family_guard_ins
      BEFORE INSERT ON ends
      WHEN NEW.family IS NOT (SELECT family FROM workspaces WHERE id = NEW.workspace_id)
      BEGIN SELECT RAISE(ABORT, 'end family mismatch'); END;
      CREATE TRIGGER ends_family_guard_upd
      BEFORE UPDATE OF family, workspace_id ON ends
      WHEN NEW.family IS NOT (SELECT family FROM workspaces WHERE id = NEW.workspace_id)
      BEGIN SELECT RAISE(ABORT, 'end family mismatch'); END;
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        runtime TEXT NOT NULL,
        claude_session_id TEXT,
        cwd TEXT NOT NULL,
        title TEXT,
        created_at INTEGER NOT NULL,
        last_active_at INTEGER NOT NULL
      );
      INSERT INTO sessions
        (id, runtime, claude_session_id, cwd, title, created_at, last_active_at)
      VALUES ('legacy-session', 'claude', 'native-old', '/tmp', 'legacy', 1, 2);
      INSERT INTO workspaces
        (id, name, path, family, is_default, enabled, created_at, last_used_at)
      VALUES ('legacy-workspace', 'legacy', '/legacy', 'dev', 1, 1, 1, 2);
      INSERT INTO ends
        (id, workspace_id, family, kind, name, status, created_at)
      VALUES ('legacy-end', 'legacy-workspace', 'dev', 'project', 'legacy', 'active', 1);
    `);
    old.close();

    const db = new Db(file);
    expect(db.sessions.getSession('legacy-session')).toMatchObject({
      runtime: 'claude',
      native_session_id: 'native-old',
      title: 'legacy',
    });
    expect(db.workspaces.getWorkspace('legacy-workspace')).toMatchObject({
      family: 'dev',
      is_builtin: 0,
    });
    db.close();

    const migrated = new DatabaseSync(file);
    expect(
      (migrated.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
    ).toBe(CURRENT_SCHEMA_VERSION);
    expect(objectNames(migrated)).toEqual(EXPECTED_OBJECTS);
    expect(logicalSchemaContract(migrated)).toEqual(freshLogicalContract());
    migrated.close();
  });

  it('refuses a database written by a newer daemon', () => {
    const file = tempDb();
    const setup = new DatabaseSync(file);
    expect(
      (setup.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode,
    ).toBe('delete');
    setup.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION + 1}`);
    setup.close();

    const sql = new DatabaseSync(file);
    expect(() => applySchema(sql)).toThrow(
      `database schema version ${CURRENT_SCHEMA_VERSION + 1} is newer than supported version ${CURRENT_SCHEMA_VERSION}`,
    );
    expect(
      (sql.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode,
    ).toBe('delete');
    sql.close();

    const verified = new DatabaseSync(file);
    expect(
      (verified.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode,
    ).toBe('delete');
    verified.close();
  });

  it('repairs a database already stamped with the incomplete v1 schema', () => {
    const file = tempDb();
    new Db(file).close();

    const v1 = new DatabaseSync(file);
    v1.exec(`
      DROP INDEX idx_events_run_seq;
      DROP INDEX idx_deploy_jobs_created;
      DROP INDEX idx_peer_threads_session;
      PRAGMA user_version = 1;
    `);
    applySchema(v1);
    expect(objectNames(v1)).toEqual(EXPECTED_OBJECTS);
    expect(logicalSchemaContract(v1)).toEqual(freshLogicalContract());
    expect(
      (v1.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
    ).toBe(CURRENT_SCHEMA_VERSION);
    v1.close();
  });

  it('rolls back a failed migration without advancing the version', () => {
    const sql = new DatabaseSync(':memory:');
    const migrations: SchemaMigration[] = [
      {
        version: 1,
        name: 'good',
        up: (db) => db.exec('CREATE TABLE good (id TEXT PRIMARY KEY)'),
      },
      {
        version: 2,
        name: 'bad',
        up: (db) => {
          db.exec('CREATE TABLE partial (id TEXT PRIMARY KEY)');
          throw new Error('migration failed');
        },
      },
    ];

    expect(() => applySchema(sql, migrations)).toThrow('migration failed');
    expect(
      (sql.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
    ).toBe(1);
    expect(objectNames(sql)).toEqual(['good']);
    sql.close();
  });

  it('rejects duplicate or decreasing migration versions', () => {
    const sql = new DatabaseSync(':memory:');
    const migrations: SchemaMigration[] = [
      { version: 1, name: 'one', up: () => undefined },
      { version: 1, name: 'duplicate', up: () => undefined },
    ];

    expect(() => applySchema(sql, migrations)).toThrow(
      'schema migrations must be strictly increasing; 1 follows 1',
    );
    sql.close();
  });
});
