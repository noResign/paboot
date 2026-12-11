
/**
 * Owns `<dataDir>/memory/memory.db`. One process writer; WAL is advertised so a
 * future read-only inspector can attach without blocking consolidation.
 */
export type EntityOperationErrorCode =
  | 'source_not_merged'
  | 'target_inactive'
  | 'merge_trace_missing'
  | 'entity_name_conflict';

export class EntityOperationError extends Error {
  constructor(readonly code: EntityOperationErrorCode) {
    super(code);
    this.name = 'EntityOperationError';
  }
}

export type DisputeOperationErrorCode = 'dispute_not_found' | 'dispute_resolved';

export class DisputeOperationError extends Error {
  constructor(readonly code: DisputeOperationErrorCode) {
    super(code);
    this.name = 'DisputeOperationError';
  }
}

export type LinkOperationErrorCode = 'link_not_allowed' | 'link_merge_locked';

export class LinkOperationError extends Error {
  constructor(readonly code: LinkOperationErrorCode) {
    super(code);
    this.name = 'LinkOperationError';
  }
}
