import type { MemoryCategory, MemoryScope } from '../types.js';

export const SOURCE_COLUMNS = `
  rowid AS rowId, id, scope, workspace_id AS workspaceId, end_id AS endId, kind,
  source_table AS sourceTable, session_id AS sessionId, run_id AS runId,
  message_id AS messageId, occurred_at AS occurredAt, content,
  content_hash AS contentHash, meta_json AS metaJson, sensitivity, status,
  created_at AS createdAt`;

export const ITEM_COLUMNS = `
  id, scope, end_id AS endId, agent_id AS agentId, category, topic_key AS topicKey, content,
  keywords_json AS keywordsJson, authority, share_class AS shareClass,
  promoted_from AS promotedFrom, confidence, importance, sensitivity, status,
  hit_count AS hitCount, last_used_at AS lastUsedAt,
  created_at AS createdAt, updated_at AS updatedAt`;

export const EPISODE_COLUMNS = `
  id, scope, end_id AS endId, session_id AS sessionId, last_run_id AS lastRunId,
  title, summary, outcomes_json AS outcomesJson, handoff,
  files_read_json AS filesReadJson, files_modified_json AS filesModifiedJson,
  sensitivity, created_at AS createdAt, updated_at AS updatedAt`;

export const DOCUMENT_COLUMNS = `
  id, scope, end_id AS endId, kind, title, summary, tags_json AS tagsJson,
  path, origin, authority, weight, review_status AS reviewStatus,
  extractable, sensitivity, content_hash AS contentHash,
  last_edited_by AS lastEditedBy, updated_at AS updatedAt`;

export type MemorySearchKind = 'source' | 'item' | 'episode' | 'document';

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
  category?: MemoryCategory;
}
