// Transport contract types: Memory v2.
// Re-exported through `types/api.ts`; keep existing imports on that path.

export type MemoryScopeDto = 'user' | `workspace:${string}`;

export type MemorySensitivityDto = 'normal' | 'private';

export type MemoryCategoryDto =
  | 'identity'
  | 'preference'
  | 'relationship'
  | 'context'
  | 'convention'
  | 'architecture'
  | 'gotcha'
  | 'workflow';

export type MemoryItemAuthorityDto = 'derived' | 'user_confirmed';

export type MemoryItemStatusDto = 'active' | 'archived';

export type MemoryShareClassDto = 'portable' | 'personal' | 'life_only';

export type MemorySessionModeDto = 'normal' | 'no_injection' | 'off';

export type MemoryProfileModeDto = 'off' | 'portable' | 'full';

export interface MemoryItemEvidenceDto {
  sourceId: string;
  quote: string | null;
}

export interface MemoryItemDto {
  id: string;
  scope: MemoryScopeDto;
  /** Human-readable scope: 全局 / 个人空间 / workspace name. */
  scopeLabel: string;
  endId: string | null;
  /** Owning Bot id when distilled/saved by a specific Bot; null for workspace-wide or user items. */
  agentId?: string | null;
  /** Display name of the owning Bot when `agentId` is set and the Bot still exists. */
  agentName?: string | null;
  category: MemoryCategoryDto;
  topicKey: string;
  content: string;
  keywords: string[];
  authority: MemoryItemAuthorityDto;
  /** User-scope items only. */
  shareClass?: MemoryShareClassDto | null;
  /** Set when this user item was promoted from a workspace item. */
  promotedFrom?: string | null;
  confidence: number;
  importance: number;
  sensitivity: MemorySensitivityDto;
  status: MemoryItemStatusDto;
  hitCount: number;
  lastUsedAt: number | null;
  evidence: MemoryItemEvidenceDto[];
  createdAt: number;
  updatedAt: number;
}

export interface MemoryItemsResponse {
  items: MemoryItemDto[];
}

export interface MemoryItemResponse {
  item: MemoryItemDto;
}

export interface CreateMemoryItemRequest {
  category: MemoryCategoryDto;
  content: string;
  topicKey?: string;
  keywords?: string[];
  sensitivity?: MemorySensitivityDto;
  agentId?: string | null;
}

export interface UpdateMemoryItemRequest {
  category?: MemoryCategoryDto;
  topicKey?: string;
  content?: string;
  keywords?: string[];
  sensitivity?: MemorySensitivityDto;
}

export interface PromoteMemoryItemRequest {
  shareClass?: MemoryShareClassDto;
}

export interface MemoryBriefDto {
  scope: MemoryScopeDto;
  markdown: string;
  charCount: number;
  usedItemIds: string[];
  truncated: boolean;
  builtAt: number;
}

/** Per-workspace memory switches; effective values include product defaults. */
export interface WorkspaceMemoryDto {
  workspaceId: string;
  enabled: boolean;
  injectionEnabled: boolean;
  /** `life`: `off | portable | full` (default `portable`); `dev`: `off | portable` (default `off`). */
  profileMode: MemoryProfileModeDto;
  /** Dev only; defaults to false. */
  lifeReadable?: boolean;
  providerOverride: string | null;
}

export interface MemoryStatusDto {
  scope: MemoryScopeDto;
  pendingSources: number;
  lastConsolidatedAt: number | null;
  lastSuccessAt: number | null;
  consecutiveFailures: number;
  /** `null` = record-only; otherwise `<provider>:<model>`. */
  extractionModel: string | null;
  modelAvailable: boolean;
  enabled: boolean;
}

export interface MemoryEpisodeDto {
  id: string;
  scope: MemoryScopeDto;
  scopeLabel: string;
  endId: string | null;
  sessionId: string;
  lastRunId: string | null;
  title: string;
  summary: string;
  outcomes: string[];
  handoff: string;
  filesRead: string[];
  filesModified: string[];
  createdAt: number;
  updatedAt: number;
}

export interface MemoryEpisodesResponse {
  episodes: MemoryEpisodeDto[];
}

export type MemorySearchKindDto = 'source' | 'item' | 'episode' | 'document';

export interface MemorySearchHitDto {
  kind: MemorySearchKindDto;
  id: string;
  scope: MemoryScopeDto;
  endId: string | null;
  title: string;
  snippet: string;
  score: number;
  category?: MemoryCategoryDto;
  /** Knowledge documents: the file the agent should Read for the body. */
  path?: string;
  /** Episode hits: files read or modified across the session. */
  files?: string[];
}

export interface MemorySearchResponse {
  hits: MemorySearchHitDto[];
}

/** L0 raw turn or manual note source. */
export interface MemorySourceDto {
  id: string;
  scope: MemoryScopeDto;
  endId: string | null;
  kind: string;
  sessionId: string | null;
  runId: string | null;
  occurredAt: number;
  content: string;
  sensitivity: 'normal' | 'private' | 'secret';
  status: string;
}

export interface MemoryRememberRequest {
  sessionId: string;
  messageId: number;
}

export interface MemorySessionModeRequest {
  sessionId: string;
  mode: MemorySessionModeDto;
}
