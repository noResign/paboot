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

/**
 * Open `<dataDir>/memory/memory.db`, create its directory and apply schema v2.
 * Any v1 database is cleanly rebuilt in place without legacy table baggage.
 */
export function openMemoryConnection(dataDir: string): MemoryConn {
  const dir = path.join(dataDir, 'memory');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'memory.db');
  const sql = new DatabaseSync(file);

  const existingVersion = readSchemaVersion(sql);
  if (existingVersion > 0 && existingVersion !== MEMORY_SCHEMA_VERSION) {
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
