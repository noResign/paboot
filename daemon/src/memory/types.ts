export type MemoryScope = 'user' | `workspace:${string}`;
export type Sensitivity = 'normal' | 'private' | 'secret';
export type SourceKind = 'message' | 'tool' | 'note' | 'manual' | 'connector';
export type SourceStatus = 'pending' | 'extracted' | 'excluded' | 'skipped';
export type MemorySessionMode = 'normal' | 'no_injection' | 'off';

export const LIFE_MEMORY_CATEGORIES = [
  'identity',
  'preference',
  'relationship',
  'context',
] as const;

export const DEV_MEMORY_CATEGORIES = [
  'convention',
  'architecture',
  'gotcha',
  'workflow',
] as const;

export const MEMORY_CATEGORIES = [
  ...LIFE_MEMORY_CATEGORIES,
  ...DEV_MEMORY_CATEGORIES,
] as const;

export type LifeMemoryCategory = (typeof LIFE_MEMORY_CATEGORIES)[number];
export type DevMemoryCategory = (typeof DEV_MEMORY_CATEGORIES)[number];
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];

export type MemoryItemAuthority = 'derived' | 'user_confirmed';
export type MemoryItemStatus = 'active' | 'archived';
export type MemoryShareClass = 'portable' | 'personal' | 'life_only';

/** One captured L0 source row. `contentHash` is always the normalized body hash. */
export interface MemorySource {
  id: string;
  /** SQLite insertion order; used to fetch the preceding turn as context. */
  rowId: number;
  scope: MemoryScope;
  workspaceId: string | null;
  endId: string | null;
  kind: SourceKind;
  sourceTable: 'messages' | 'native_messages' | 'events' | 'note' | 'connector' | null;
  sessionId: string | null;
  runId: string | null;
  messageId: number | null;
  occurredAt: number;
  content: string;
  contentHash: string;
  metaJson: string;
  sensitivity: Sensitivity;
  status: SourceStatus;
  createdAt: number;
}

export interface CreateSourceInput {
  scope: MemoryScope;
  workspaceId?: string | null;
  endId?: string | null;
  kind: SourceKind;
  sourceTable?: MemorySource['sourceTable'];
  sessionId?: string | null;
  runId?: string | null;
  messageId?: number | null;
  occurredAt: number;
  content: string;
  meta?: Record<string, unknown>;
  sensitivity?: Sensitivity;
  status?: SourceStatus;
}

/** L2 topic-keyed semantic memory item. */
export interface MemoryItem {
  id: string;
  scope: MemoryScope;
  endId: string | null;
  category: MemoryCategory;
  topicKey: string;
  content: string;
  keywords: string[];
  authority: MemoryItemAuthority;
  shareClass: MemoryShareClass | null;
  promotedFrom: string | null;
  confidence: number;
  importance: number;
  sensitivity: 'normal' | 'private';
  status: MemoryItemStatus;
  hitCount: number;
  lastUsedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface MemoryItemEvidenceInput {
  sourceId: string;
  quote?: string | null;
}

export interface MemoryItemEvidence {
  sourceId: string;
  quote: string | null;
}

export interface UpsertMemoryItemInput {
  id?: string;
  scope: MemoryScope;
  endId?: string | null;
  category: MemoryCategory;
  topicKey?: string | null;
  content: string;
  keywords?: readonly string[];
  authority?: MemoryItemAuthority;
  shareClass?: MemoryShareClass | null;
  promotedFrom?: string | null;
  confidence?: number;
  importance?: number;
  sensitivity?: 'normal' | 'private';
  status?: MemoryItemStatus;
  /** Target existing item id when consolidating an evolution (`update`). */
  targetId?: string | null;
}

export interface UpdateMemoryItemInput {
  category?: MemoryCategory;
  topicKey?: string;
  content?: string;
  keywords?: readonly string[];
  sensitivity?: 'normal' | 'private';
  importance?: number;
  confidence?: number;
  status?: MemoryItemStatus;
}

/** L3 session-level episode card (one row per session within a scope). */
export interface MemoryEpisode {
  id: string;
  scope: MemoryScope;
  endId: string | null;
  sessionId: string;
  lastRunId: string | null;
  title: string;
  summary: string;
  outcomes: string[];
  handoff: string;
  filesRead: string[];
  filesModified: string[];
  sensitivity: 'normal' | 'private';
  createdAt: number;
  updatedAt: number;
}

export interface UpsertEpisodeInput {
  scope: MemoryScope;
  endId?: string | null;
  sessionId: string;
  lastRunId?: string | null;
  title: string;
  summary?: string;
  outcomes?: readonly string[];
  handoff?: string;
  filesRead?: readonly string[];
  filesModified?: readonly string[];
  sensitivity?: 'normal' | 'private';
}

/** Frozen L1 core profile snapshot for one session. */
export interface MemorySessionSnapshot {
  sessionId: string;
  scope: MemoryScope;
  markdown: string;
  itemIds: string[];
  truncated: boolean;
  createdAt: number;
}

/** K2 mirror of one curated knowledge document (body stays in the file). */
export interface MemoryDocument {
  id: string;
  scope: MemoryScope;
  endId: string | null;
  kind: string;
  title: string;
  summary: string;
  tags: string[];
  path: string;
  origin: string;
  authority: 'curated' | 'derived';
  weight: number;
  reviewStatus: 'pending' | 'confirmed' | 'rejected' | 'missing';
  extractable: number;
  sensitivity: Sensitivity;
  contentHash: string;
  lastEditedBy: string;
  updatedAt: number;
}

export interface UpsertDocumentInput extends Omit<MemoryDocument, 'tags' | 'weight' | 'extractable'> {
  tags?: string[];
  weight?: number;
  extractable?: number;
}
