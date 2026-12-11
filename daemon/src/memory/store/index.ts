import { MEMORY_SCHEMA_VERSION } from '../schema.js';
import { MemorySourceRepo } from './sources.js';
import { MemoryEntityRepo } from './entities.js';
import { MemoryClaimRepo } from './claims.js';
import { MemoryDocumentRepo } from './documents.js';
import { MemoryObservationRepo } from './observations.js';
import { MemoryLoopRepo } from './loops.js';
import { MemorySearchRepo } from './search.js';
import { openMemoryConnection, type MemoryConn } from './connection.js';

export {
  type EntityOperationErrorCode,
  EntityOperationError,
  type DisputeOperationErrorCode,
  DisputeOperationError,
  type LinkOperationErrorCode,
  LinkOperationError,
} from './errors.js';
export {
  type MemoryDisputePair,
  type MemoryEntityLinkPair,
  type EntityWithCounts,
  type MemorySearchKind,
  type MemorySearchHit,
  type SearchMemoryInput,
  type ClaimDuplicateRow,
} from './shared.js';
export { observationHash, chunkDocument, hashContent } from './mappers.js';

export class MemoryStore {
  readonly sources = new MemorySourceRepo(this);
  readonly entities = new MemoryEntityRepo(this);
  readonly claims = new MemoryClaimRepo(this);
  readonly documents = new MemoryDocumentRepo(this);
  readonly observations = new MemoryObservationRepo(this);
  readonly loops = new MemoryLoopRepo(this);
  readonly search = new MemorySearchRepo(this);

  private readonly connection: MemoryConn;

  constructor(dataDir: string) {
    this.connection = openMemoryConnection(dataDir);
    this.setState('schema_version', String(MEMORY_SCHEMA_VERSION), false);
    this.search.backfillSearchIndex();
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
}
