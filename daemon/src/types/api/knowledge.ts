// Transport contract types: knowledge.
// Re-exported through `types/api.ts`; keep existing imports on that path.

import type { CreateTurnResponse } from './agents.js';

// ---- curated knowledge (K0) ----
// Keep these unions in sync with `knowledge/types.ts`; wire types must stay a
// leaf module, so they are declared here rather than imported from the domain.

export type KnowledgeDocumentKind =
  | 'workspace_context'
  | 'convention'
  | 'requirement'
  | 'tech_doc'
  | 'adr'
  | 'decision'
  | 'gotcha'
  | 'contract'
  | 'runbook'
  | 'note'
  | 'plan';

export type KnowledgeDocumentOrigin = 'user' | 'agent' | 'imported';

export type KnowledgeDocumentAuthority = 'curated' | 'derived';

export type KnowledgeReviewStatus = 'pending' | 'confirmed' | 'rejected' | 'missing';

export type KnowledgeLastEditedBy = 'user' | 'agent' | 'scan';

/** Only meaningful for `kind='plan'`. */
export type KnowledgePlanStatus = 'draft' | 'implementing' | 'done' | 'abandoned';

export interface KnowledgeDocDto {
  id: string;
  workspaceId: string;
  /** `null` for workspace-level knowledge. */
  endId: string | null;
  kind: KnowledgeDocumentKind;
  title: string;
  summary: string | null;
  tags: string[];
  origin: KnowledgeDocumentOrigin;
  /** `curated` = human-verified; `derived` = auto-collected / unverified. */
  authority: KnowledgeDocumentAuthority;
  reviewStatus: KnowledgeReviewStatus;
  /** POSIX path relative to `<dataDir>/workspaces/<workspaceId>/`. */
  path: string;
  contentHash: string;
  updatedAt: number;
  lastEditedBy: KnowledgeLastEditedBy;
  /** Plan lifecycle; present only for `kind='plan'`. */
  planStatus?: KnowledgePlanStatus;
}

export interface KnowledgeDocDetailDto extends KnowledgeDocDto {
  body: string;
  /** Absolute path the agent can Read; not persisted in the manifest. */
  absolutePath: string;
}

export interface KnowledgeDocsResponse {
  documents: KnowledgeDocDto[];
}

export interface KnowledgeDocResponse {
  document: KnowledgeDocDetailDto;
}

export interface KnowledgeVerifyResponse {
  document: KnowledgeDocDto;
}

export interface CreateKnowledgeDocRequest {
  title: string;
  body: string;
  kind?: KnowledgeDocumentKind;
  endId?: string | null;
  tags?: string[];
  summary?: string | null;
}

export interface UpdateKnowledgeDocRequest {
  title?: string;
  body?: string;
  kind?: KnowledgeDocumentKind;
  endId?: string | null;
  tags?: string[];
  summary?: string | null;
}

export interface KnowledgeVerifyRequest {
  verified: boolean;
}

export interface SetKnowledgePlanStatusRequest {
  status: KnowledgePlanStatus;
}

export interface DeleteKnowledgeDocResponse {
  ok: true;
  id: string;
}

/** One plan in `GET /api/workspaces/:id/plans`. */
export interface PlanProgressDto {
  done: number;
  total: number;
}

export interface PlanSummaryDto {
  id: string;
  title: string;
  summary: string | null;
  path: string;
  status: KnowledgePlanStatus;
  authority: KnowledgeDocumentAuthority;
  reviewStatus: KnowledgeReviewStatus;
  sourceSessionId: string | null;
  /** Existing implementation session, when one was already started. */
  implementationSessionId: string | null;
  /** Commit the plan was written against; absent on older plans. */
  baseCommit?: string | null;
  /** HEAD moved since the plan was written. */
  stale?: boolean;
  /** Parsed `- [ ]` / `- [x]` stages; absent when the body has none. */
  progress?: PlanProgressDto;
  /** All stages are done while the plan is `implementing`. */
  readyToClose?: boolean;
  updatedAt: number;
}

export interface PlansResponse {
  plans: PlanSummaryDto[];
}

export interface PlanVersionDto {
  id: string;
  version: number;
  at: number;
  author: 'user' | 'agent';
  title: string;
  bytes: number;
  pinned: boolean;
}

export interface PlanVersionsResponse {
  versions: PlanVersionDto[];
}

export interface PlanVersionDetailResponse {
  version: PlanVersionDto;
  body: string;
}

export interface PlanDiffHunkDto {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** Lines include their ` ` / `-` / `+` prefix. */
  lines: string[];
}

export interface PlanDiffDto {
  /** Version id; null means "the current file". */
  from: string | null;
  to: string | null;
  additions: number;
  deletions: number;
  hunks: PlanDiffHunkDto[];
}

export interface PlanRevertResponse {
  plan: PlanSummaryDto;
}

export interface PlanResponse {
  plan: PlanSummaryDto;
}

/** `POST /api/workspaces/:id/plans/:kid/implement`. */
export interface ImplementPlanRequest {
  /** Required when the plan is unverified or already closed. */
  confirm?: boolean;
  /** Runtime for the implementation session; omit for the workspace default. */
  runtime?: string;
}

export interface ImplementPlanResponse {
  sessionId: string;
  created: boolean;
  turn?: CreateTurnResponse;
}
