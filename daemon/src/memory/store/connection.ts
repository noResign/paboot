import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  LEGACY_MEMORY_DROP_SQL,
  MEMORY_SCHEMA_SQL,
  MEMORY_SCHEMA_VERSION,
} from '../schema.js';

export interface MemoryConn {
  readonly sql: DatabaseSync;
  readonly file: string;
  close(): void;
}

function readSchemaVersion(sql: DatabaseSync): number {
  try {
    const table = sql
      .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'mem_state'`)
      .get();
    if (!table) return 0;
    const row = sql.prepare(`SELECT value FROM mem_state WHERE key = 'schema_version'`).get() as
      | { value: string }
      | undefined;
    return Number(row?.value ?? 0);
  } catch {
    return 0;
  }
}

function hasColumn(sql: DatabaseSync, table: string, column: string): boolean {
  const rows = sql.prepare(`PRAGMA table_info(${table})`).all() as unknown as { name: string }[];
  return rows.some((row) => row.name === column);
}

/**
 * Lossless in-place upgrade from Memory v2 to v3 (Bot-attributed memory):
 *  - Adds nullable `mem_items.agent_id`
 *  - Rebuilds `ux_mem_items_active_topic` to include `COALESCE(agent_id, '')`
 *  - Rebuilds derived `mem_session_snapshots` cache with `(session_id, agent_id)` PK
 */
function migrateV2ToV3(sql: DatabaseSync): void {
  sql.exec('BEGIN');
  try {
    if (!hasColumn(sql, 'mem_items', 'agent_id')) {
      sql.exec(`ALTER TABLE mem_items ADD COLUMN agent_id TEXT`);
    }
    sql.exec(`DROP INDEX IF EXISTS ux_mem_items_active_topic`);
    sql.exec(`DROP TABLE IF EXISTS mem_session_snapshots`);
    sql.exec('COMMIT');
  } catch (err) {
    sql.exec('ROLLBACK');
    throw err;
  }
}

/**
 * Open `<dataDir>/memory/memory.db`, create its directory and apply the current
 * schema. Legacy v1 databases are cleanly rebuilt in place; v2 databases are
 * migrated losslessly in place to v3.
 */
export function openMemoryConnection(dataDir: string): MemoryConn {
  const dir = path.join(dataDir, 'memory');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'memory.db');
  const sql = new DatabaseSync(file);

  const existingVersion = readSchemaVersion(sql);
  if (existingVersion === 1) {
    sql.exec(LEGACY_MEMORY_DROP_SQL);
  } else if (existingVersion === 2) {
    migrateV2ToV3(sql);
  } else if (existingVersion > MEMORY_SCHEMA_VERSION) {
    sql.exec(LEGACY_MEMORY_DROP_SQL);
  }
  // Also catch unversioned pre-v2 databases that already have `mem_claims`.
  if (existingVersion === 0) {
    const hasLegacyClaims = sql
      .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'mem_claims'`)
      .get();
    if (hasLegacyClaims) {
      sql.exec(LEGACY_MEMORY_DROP_SQL);
    }
  }

  sql.exec(MEMORY_SCHEMA_SQL);
  sql
    .prepare(
      `INSERT INTO mem_state (key, value) VALUES ('schema_version', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .run(String(MEMORY_SCHEMA_VERSION));

  return {
    sql,
    file,
    close: () => sql.close(),
  };
}
