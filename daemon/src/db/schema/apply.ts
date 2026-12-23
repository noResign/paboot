import type { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, type SchemaMigration } from './migrations.js';

export const CURRENT_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]!.version;

/**
 * Configure SQLite and apply every pending schema migration.
 *
 * Each version and its `user_version` stamp commit atomically. A failed
 * migration therefore leaves the database on the last complete version, and
 * the idempotent baseline can safely be retried on the next startup.
 */
export function applySchema(
  sql: DatabaseSync,
  migrations: readonly SchemaMigration[] = MIGRATIONS,
): void {
  const row = sql.prepare('PRAGMA user_version').get() as
    | { user_version: number }
    | undefined;
  let current = row?.user_version ?? 0;
  const supported = migrations[migrations.length - 1]?.version ?? 0;

  if (current > supported) {
    throw new Error(
      `database schema version ${current} is newer than supported version ${supported}`,
    );
  }

  let previous = 0;
  for (const migration of migrations) {
    if (migration.version <= previous) {
      throw new Error(
        `schema migrations must be strictly increasing; ${migration.version} follows ${previous}`,
      );
    }
    previous = migration.version;
  }

  sql.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
  `);

  for (const migration of migrations) {
    if (migration.version <= current) continue;
    sql.exec('BEGIN IMMEDIATE');
    try {
      migration.up(sql);
      sql.exec(`PRAGMA user_version = ${migration.version}`);
      sql.exec('COMMIT');
      current = migration.version;
    } catch (error) {
      sql.exec('ROLLBACK');
      throw error;
    }
  }
}
