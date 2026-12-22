import { MEMORY_SCHEMA_VERSION } from '../schema.js';
import { MemorySourceRepo } from './sources.js';
import { MemoryItemRepo } from './items.js';
import { MemoryEpisodeRepo } from './episodes.js';
import { MemoryDocumentRepo } from './documents.js';
import { MemorySearchRepo } from './search.js';
import { openMemoryConnection, type MemoryConn } from './connection.js';
import {
  purgeExpiredStorage,
  type PurgeExpiredStorageOptions,
  type PurgeExpiredStorageResult,
} from './gc.js';

export {
  DEFAULT_ARCHIVED_ITEM_RETENTION_MS,
  DEFAULT_OPS_RETENTION_MS,
  DEFAULT_SNAPSHOT_RETENTION_MS,
  DEFAULT_SOURCE_RETENTION_MS,
  type PurgeExpiredStorageOptions,
  type PurgeExpiredStorageResult,
} from './gc.js';

export {
  type MemorySearchKind,
  type MemorySearchHit,
  type SearchMemoryInput,
} from './shared.js';
export {
  chunkDocument,
  hashContent,
  normalizeKeywords,
  normalizeTopicKey,
} from './mappers.js';

export class MemoryStore {
  readonly sources = new MemorySourceRepo(this);
  readonly items = new MemoryItemRepo(this);
  readonly episodes = new MemoryEpisodeRepo(this);
  readonly documents = new MemoryDocumentRepo(this);
  readonly search = new MemorySearchRepo(this);

  private readonly connection: MemoryConn;

  constructor(dataDir: string) {
    this.connection = openMemoryConnection(dataDir);
    this.setState('schema_version', String(MEMORY_SCHEMA_VERSION));
  }

  /** Raw connection. Repositories read it; callers outside `store/` should not. */
  get sql() {
    return this.connection.sql;
  }

  get file(): string {
    return this.connection.file;
  }

  close(): void {
    this.connection.close();
  }

  schemaVersion(): number {
    return Number(this.getState('schema_version') ?? 0);
  }

  getState(key: string): string | null {
    const row = this.sql.prepare(`SELECT value FROM mem_state WHERE key = ?`).get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  setState(key: string, value: string, overwrite = true): void {
    if (!overwrite && this.getState(key) !== null) return;
    this.sql
      .prepare(
        `INSERT INTO mem_state (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(key, value);
  }

  purgeExpiredStorage(options?: PurgeExpiredStorageOptions): PurgeExpiredStorageResult {
    return purgeExpiredStorage(this, options);
  }
}
