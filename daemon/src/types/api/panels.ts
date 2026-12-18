// Transport contract types: panels.
// Re-exported through `types/api.ts`; keep existing imports on that path.
// ---- cabinet (panels) ----

export type PanelStatus =
  /** Created with `autoStart=false`: the room exists, waiting for its first message. */
  | 'pending'
  | 'scouting'
  | 'debating'
  | 'synthesizing'
  | 'done'
  | 'failed'
  | 'cancelled'
  | 'interrupted';

export type PanelPhase = 'scout' | 'diverge' | 'critique' | 'synth' | 'digest';

export interface AdvisorDraftDto {
  name: string;
  summary: string;
  instructions: string;
  model?: string | null;
  /** null/absent = builtin; otherwise a registered runtime id. */
  runtime?: string | null;
}

export interface DraftPanelRequest {
  idea: string;
  /** Defaults to 3; clamped to 2..5. */
  count?: number;
  includeWorkspace?: boolean;
}

export interface DraftPanelResponse {
  advisors: AdvisorDraftDto[];
}

export interface CreatePanelRequest {
  idea: string;
  advisors: AdvisorDraftDto[];
  /** Defaults to 2; clamped to 1..3. */
  maxRounds?: number;
  /**
   * Defaults to true. False creates the room and roster in `pending`; the
   * meeting starts when the user sends its first message.
   */
  autoStart?: boolean;
  /**
   * Defaults to true. A digest task has the host summarise each debate round
   * in 1-3 sentences; failed digests never fail the meeting.
   */
  digest?: boolean;
}

export interface CreatePanelResponse {
  panelId: string;
  sessionId: string;
}

export interface PanelSummaryDto {
  id: string;
  sessionId: string;
  title: string;
  idea: string;
  status: PanelStatus;
  phase: PanelPhase;
  round: number;
  maxRounds: number;
  planDocId: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface PanelParticipantDto {
  agentId: string;
  name: string;
  summary: string;
  role: 'leader' | 'member';
}

/** Best-effort cost summary; runtimes that do not report usage leave zeros. */
export interface PanelUsageDto {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  /** Wall-clock milliseconds for the round (or the whole meeting). */
  ms: number;
}

/** One debate round, derived from panel tasks; round 0 is the scout survey. */
export interface PanelRoundDto {
  round: number;
  phase: PanelPhase;
  /**
   * Run that produced the round's first committed message. Clients anchor the
   * divider on `message.runId`; DB message ids never reach the timeline.
   */
  firstRunId: string | null;
  /** Run that produced the host's round digest, when one exists. */
  summaryRunId: string | null;
  summary: string | null;
  done: number;
  failed: number;
  total: number;
  startedAt: number;
  endedAt: number | null;
  usage?: PanelUsageDto;
}

export interface PanelFailureDto {
  agentId: string;
  name: string;
  taskId: string;
  error: string;
}

/** Queued between-round instruction; consumed by the orchestrator at a boundary. */
export type PanelOpDto =
  | { id: string; kind: 'note'; text: string; agentId: string | null; createdAt: number }
  | { id: string; kind: 'rerun'; agentId: string; createdAt: number }
  | { id: string; kind: 'converge'; createdAt: number }
  | { id: string; kind: 'extend'; createdAt: number };

export interface PanelOpsResponse {
  ops: PanelOpDto[];
}

export interface PanelOpResponse {
  op: PanelOpDto;
}

export interface PanelDto extends PanelSummaryDto {
  workspaceId: string;
  participants: PanelParticipantDto[];
  rounds?: PanelRoundDto[];
  failures?: PanelFailureDto[];
  /** Sum of the round costs; absent when no runtime reported usage. */
  usage?: PanelUsageDto;
  /** Max `maxRounds` reachable via `extend` from the current round. */
  extendCap?: number;
  /** Safety ceiling on total rounds across all continuations of a meeting. */
  maxTotalRounds?: number;
}

export interface PanelsResponse {
  panels: PanelSummaryDto[];
}

export interface PanelDetailResponse {
  panel: PanelDto;
}

/** `GET /api/sessions/:id/panel` — the meeting currently bound to a room, if any. */
export interface SessionPanelResponse {
  panel: PanelDto | null;
}

export interface PanelNotesRequest {
  text: string;
}

/** `POST /api/panels/:id/continue` — reopen a finished meeting with a new viewpoint. */
export interface ContinuePanelRequest {
  prompt: string;
  /** Additional debate rounds before re-converging (1..3, default 1). */
  rounds?: number;
}

export interface ContinuePanelResponse {
  panel: PanelDto;
  turnId: string;
}

export interface AdvisorTemplateDto {
  id: string;
  workspaceId: string;
  name: string;
  summary: string;
  instructions: string;
  model: string | null;
  /** null = builtin; otherwise a registered runtime id. */
  runtime: string | null;
  /** Meeting member this template was saved from; null for hand-authored templates. */
  sourceAgentId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface AdvisorTemplatesResponse {
  advisors: AdvisorTemplateDto[];
}

/** `POST /api/workspaces/:id/advisors` — upsert by name. */
export interface SaveAdvisorTemplateRequest {
  name: string;
  summary?: string;
  instructions: string;
  model?: string | null;
  runtime?: string | null;
}

export interface AdvisorTemplateResponse {
  advisor: AdvisorTemplateDto;
}

/** `PATCH /api/workspaces/:id/advisors/:aid` — partial edit; source link is kept. */
export interface UpdateAdvisorTemplateRequest {
  name?: string;
  summary?: string;
  instructions?: string;
  model?: string | null;
  runtime?: string | null;
}
