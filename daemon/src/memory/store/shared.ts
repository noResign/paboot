import type { MemoryClaim, MemoryEntity, MemoryScope } from '../types.js';

export const SOURCE_COLUMNS = `
  rowid AS rowId, id, scope, workspace_id AS workspaceId, end_id AS endId, kind,
  source_table AS sourceTable, session_id AS sessionId, run_id AS runId,
  message_id AS messageId, occurred_at AS occurredAt, content,
  content_hash AS contentHash, meta_json AS metaJson, sensitivity, status,
  created_at AS createdAt`;

export const CLAIM_COLUMNS = `
  id, scope, end_id AS endId, entity_id AS entityId, predicate,
  object_text AS objectText, object_entity_id AS objectEntityId, kind, summary,
  authority, share_class AS shareClass, promoted_from AS promotedFrom,
  valid_from AS validFrom, valid_to AS validTo, time_precision AS timePrecision,
  confidence, importance, reinforcement_dates AS reinforcementDates,
  dedup_key AS dedupKey, sensitivity, status, superseded_by AS supersededBy,
  created_at AS createdAt, updated_at AS updatedAt`;

/**
 * Predicates where a newer value replaces the previous one. `focus` belongs
 * here because "what is the current main line" is single-valued by definition:
 * leaving old main lines active makes the brief inject contradictory plans.
 */
export const FUNCTIONAL_PREDICATES = new Set(['lives_in', 'works_at', 'name', 'birthday', 'focus']);

/**
 * Subset of the above where a missing `validFrom` falls back to capture order.
 * A decision's capture order is its decision order, so an undated new `focus`
 * must still retire the previous one. Facts stay conservative: an undated
 * backfilled history claim must not evict the current value.
 */
export const CAPTURE_ORDER_PREDICATES = new Set(['focus']);

/** D33: approximate dedup only starts once the scope has some history. */
export const TIER1_MIN_CORPUS = 20;

export const TIER1_THRESHOLD = 0.72;

export const TIER1_POSTING_LIMIT = 200;

export const ENTITY_COLUMNS = `
  id, scope, kind, canonical_name AS canonicalName, aliases_json AS aliasesJson,
  importance, sensitivity, status, merged_into AS mergedInto,
  created_at AS createdAt, updated_at AS updatedAt`;

export const DOCUMENT_COLUMNS = `
  id, scope, end_id AS endId, kind, title, summary, tags_json AS tagsJson,
  path, origin, authority, weight, review_status AS reviewStatus,
  extractable, sensitivity, content_hash AS contentHash,
  last_edited_by AS lastEditedBy, updated_at AS updatedAt`;

export const OBSERVATION_COLUMNS = `
  id, scope, end_id AS endId, session_id AS sessionId, run_id AS runId,
  source_id AS sourceId, kind, type, title, subtitle,
  facts_json AS factsJson, narrative, concepts_json AS conceptsJson,
  files_read_json AS filesReadJson, files_modified_json AS filesModifiedJson,
  evidence_json AS evidenceJson, content_hash AS contentHash, sensitivity, status,
  created_at AS createdAt, updated_at AS updatedAt`;

export const SUMMARY_COLUMNS = `
  id, scope, end_id AS endId, session_id AS sessionId, run_id AS runId,
  request, investigated, learned, completed, next_steps AS nextSteps, notes,
  files_read_json AS filesReadJson, files_edited_json AS filesEditedJson,
  sensitivity, created_at AS createdAt`;

export interface MemoryDisputePair {
  id: string;
  scope: MemoryScope;
  predicate: string;
  newClaim: MemoryClaim;
  oldClaim: MemoryClaim;
}

export interface MemoryEntityLinkPair {
  id: string;
  a: MemoryEntity;
  b: MemoryEntity;
  relation: string;
  createdBy: string;
  createdAt: number;
}

export interface EntityWithCounts extends MemoryEntity {
  claimCount: number;
  mergedIntoName: string | null;
  linkCount: number;
}

export interface MergeEntityPayload {
  merged?: string;
  createdBy?: string;
  source?: { canonicalName?: string; aliases?: string[] };
  movedClaims?: { entityIds?: string[]; objectEntityIds?: string[] };
  targetAliasesBefore?: string[];
  linkCreated?: boolean;
  at?: number;
}

export type MemorySearchKind = 'source' | 'claim' | 'observation' | 'summary' | 'document';

export interface MemorySearchHit {
  kind: MemorySearchKind;
  refId: string;
  scope: MemoryScope;
  endId: string | null;
  authority: string | null;
  text: string;
  score: number;
  documentId: string | null;
  chunkNo: number | null;
}

export interface SearchMemoryInput {
  scopes: readonly MemoryScope[];
  query: string;
  limit?: number;
}

export interface ClaimDuplicateRow {
  id: string;
  claimId: string;
  duplicateOf: string;
  scope: MemoryScope;
  score: number;
  method: string;
  status: string;
}
