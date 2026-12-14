// Transport contract types: memory.
// Re-exported through `types/api.ts`; keep existing imports on that path.
// ---- memory (M0) ----

export type MemoryScopeDto = 'user' | `workspace:${string}`;

export type MemorySensitivityDto = 'normal' | 'private' | 'secret';

export type MemoryClaimKindDto = 'fact' | 'preference' | 'relation' | 'profile';

export type MemoryClaimAuthorityDto = 'derived' | 'user_confirmed';

export type MemoryClaimStatusDto = 'active' | 'superseded' | 'disputed' | 'archived';

export type MemoryEvidenceRelationDto = 'supports' | 'contradicts' | 'corrects';

export type MemorySessionModeDto = 'normal' | 'no_injection' | 'off';

export interface MemoryClaimEvidenceDto {
  sourceId: string;
  quote: string | null;
  relation: MemoryEvidenceRelationDto;
}

export interface MemoryClaimDto {
  id: string;
  scope: MemoryScopeDto;
  /** Human-readable scope: 全局 / 个人空间 / workspace name. */
  scopeLabel: string;
  endId: string | null;
  predicate: string;
  objectText: string | null;
  kind: MemoryClaimKindDto;
  summary: string;
  authority: MemoryClaimAuthorityDto;
  /** User-scope claims only. */
  shareClass?: 'portable' | 'personal' | 'life_only' | null;
  /** Set when this user claim was promoted from a workspace claim. */
  promotedFrom?: string | null;
  validFrom: number | null;
  validTo: number | null;
  timePrecision: 'exact' | 'day' | 'month' | 'year' | 'unknown';
  confidence: number;
  importance: number;
  sensitivity: MemorySensitivityDto;
  status: MemoryClaimStatusDto;
  evidence: MemoryClaimEvidenceDto[];
  updatedAt: number;
}

export interface MemoryBriefDto {
  scope: MemoryScopeDto;
  markdown: string;
  charCount: number;
  usedClaimIds: string[];
  truncated: boolean;
  builtAt: number;
}

export type MemoryProfileModeDto = 'off' | 'portable' | 'full';

/** Per-workspace memory switches; effective values include product defaults. */
export interface WorkspaceMemoryDto {
  workspaceId: string;
  enabled: boolean;
  injectionEnabled: boolean;
  /** Life only; defaults to `portable`. */
  profileMode?: MemoryProfileModeDto;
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
  /** `none` = record-only; otherwise the configured `<provider>:<model>`. */
  extractionModel: string | null;
  /**
   * Whether the configured provider still has a key and an enabled model.
   * The string above is configuration; this flag is the runtime reality.
   */
  modelAvailable: boolean;
  enabled: boolean;
}

export interface MemoryClaimsResponse {
  claims: MemoryClaimDto[];
}

export type MemorySearchKindDto = 'source' | 'claim' | 'observation' | 'summary' | 'document';

export interface MemorySearchHitDto {
  kind: MemorySearchKindDto;
  id: string;
  scope: MemoryScopeDto;
  endId: string | null;
  title: string;
  snippet: string;
  score: number;
  /** Knowledge documents: the file the agent should Read for the body. */
  path?: string;
  /** Observation / summary hits: files read or modified by the run. */
  files?: string[];
}

export interface MemoryTimelineItemDto {
  kind: 'observation' | 'summary';
  id: string;
  scope: MemoryScopeDto;
  endId: string | null;
  sessionId: string | null;
  title: string;
  subtitle: string | null;
  at: number;
  files: string[];
}

export interface MemoryTimelineResponse {
  items: MemoryTimelineItemDto[];
}

export interface MemorySearchResponse {
  hits: MemorySearchHitDto[];
}

/** D33 Tier-1 review candidate. `pending` is the only actionable state. */
export interface MemoryDuplicateDto {
  id: string;
  scope: MemoryScopeDto;
  claimId: string;
  duplicateOf: string;
  claimSummary: string;
  duplicateSummary: string;
  score: number;
  method: string;
  status: string;
}

export interface MemoryDuplicatesResponse {
  duplicates: MemoryDuplicateDto[];
}

export type MemoryEntityKindDto = 'person' | 'place' | 'org' | 'pet' | 'project' | 'thing';

export interface MemoryEntityDto {
  id: string;
  scope: MemoryScopeDto;
  kind: MemoryEntityKindDto;
  canonicalName: string;
  aliases: string[];
  importance: number;
  sensitivity: MemorySensitivityDto;
  status: 'active' | 'merged';
  mergedInto: string | null;
  mergedIntoName: string | null;
  claimCount: number;
  linkCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface MemoryEntitiesResponse {
  entities: MemoryEntityDto[];
}

export interface MemoryEntityResponse {
  ok: boolean;
  entity: MemoryEntityDto;
}

export interface MemoryEntityLinkEndpointDto {
  id: string;
  scope: MemoryScopeDto;
  kind: MemoryEntityKindDto;
  canonicalName: string;
}

export interface MemoryEntityLinkDto {
  id: string;
  a: MemoryEntityLinkEndpointDto;
  b: MemoryEntityLinkEndpointDto;
  relation: string;
  createdBy: string;
  createdAt: number;
}

export interface MemoryEntityLinksResponse {
  links: MemoryEntityLinkDto[];
}

export interface MemoryEntityLinkResponse {
  ok: boolean;
  link: MemoryEntityLinkDto;
}

/** D38: `candidate_done` is a proposed completion awaiting operator review. */
export type MemoryLoopStatusDto = 'open' | 'candidate_done';

export interface MemoryLoopDto {
  id: string;
  scope: MemoryScopeDto;
  title: string;
  detail: string | null;
  status: MemoryLoopStatusDto;
}

export interface MemoryLoopsResponse {
  loops: MemoryLoopDto[];
}

/** `confirm` closes the loop; `reopen` sends a candidate back to open. */
export type MemoryLoopActionDto = 'confirm' | 'reopen';

export interface MemoryLoopActionRequest {
  action: MemoryLoopActionDto;
}

export interface MemoryDisputeClaimDto {
  id: string;
  summary: string;
  objectText: string | null;
  authority: MemoryClaimAuthorityDto;
  updatedAt: number;
}

export interface MemoryDisputeDto {
  id: string;
  scope: MemoryScopeDto;
  predicate: string;
  newClaim: MemoryDisputeClaimDto;
  oldClaim: MemoryDisputeClaimDto;
}

export interface MemoryDisputesResponse {
  disputes: MemoryDisputeDto[];
}

export interface MemoryDisputeResolveResponse {
  ok: boolean;
}

/** L0 原文；`memory_source` 三层披露的最底层。 */
export interface MemorySourceDto {
  id: string;
  scope: MemoryScopeDto;
  endId: string | null;
  kind: string;
  sessionId: string | null;
  runId: string | null;
  occurredAt: number;
  content: string;
  sensitivity: MemorySensitivityDto;
  status: string;
}

export interface MemoryClaimResponse {
  claim: MemoryClaimDto;
}

export interface MemoryFeedbackRequest {
  targetType: 'claim';
  targetId: string;
  action: 'helpful' | 'wrong' | 'stale' | 'not_relevant' | 'corrected';
  note?: string | null;
}

export interface MemoryCorrectClaimRequest {
  summary?: string;
  objectText?: string;
}

export interface MemoryRememberRequest {
  sessionId: string;
  messageId: number;
}

export interface MemorySessionModeRequest {
  sessionId: string;
  mode: MemorySessionModeDto;
}
