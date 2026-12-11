import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MEMORY_SCHEMA_SQL } from '../schema.js';

export interface MemoryConn {
  readonly sql: DatabaseSync;
  readonly file: string;
  close(): void;
}

/** Open `<dataDir>/memory/memory.db`, create its directory and apply schema. */
export function openMemoryConnection(dataDir: string): MemoryConn {
  const dir = path.join(dataDir, 'memory');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'memory.db');
  const sql = new DatabaseSync(file);
  sql.exec(MEMORY_SCHEMA_SQL);
  return {
    sql,
    file,
    close: () => sql.close(),
  };
}
