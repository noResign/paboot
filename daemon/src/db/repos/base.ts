import type { DatabaseSync } from 'node:sqlite';

/** Shared database handle for all domain repositories. */
export abstract class DbRepo {
  protected constructor(protected readonly db: DatabaseSync) {}
}
