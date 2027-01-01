// Transport contract types: sessions.
// Re-exported through `types/api.ts`; keep existing imports on that path.

import type { CreateTurnResponse } from './agents.js';
import type { ProductPermissionMode } from './common.js';
import type { RunDto } from './runs.js';
import type { WorkspaceTemplateMetaDto } from './spaces.js';

export interface SessionDto {
  id: string;
  runtime: string;
  workspaceId: string | null;
  permissionMode: ProductPermissionMode;
  /** Explicit model chosen at creation; `null` means the runtime default. */
  model: string | null;
  /** Generic per-model knobs (e.g. `{reasoningEffort: "high"}`); `null` = defaults. */
  modelParameters: Record<string, string> | null;
  cwd: string;
  title: string | null;
  createdAt: number;
  lastActiveAt: number;
  /** Whether this session has a run in flight right now. */
  running: boolean;
  /** First active run, retained for older clients and single-run attach paths. */
  runningRunId: string | null;
  /** Every active run. A room may have several; absent on older daemons. */
  runningRunIds?: string[];
  /** Scheduled tasks bound to this session (0 for older daemons). */
  scheduledTaskCount?: number;
  /** Pending tool-permission approvals waiting on the user in this session (absent = 0). */
  waitingPermissionCount?: number;
  /** `task_config` for the reusable AI authoring chat; null otherwise. */
  purpose?: string | null;
  /** Non-null when this session is a 1:1 direct chat locked to a single Bot. */
  directAgentId?: string | null;
  /** Current display name of `directAgentId`, if the Bot profile still exists. */
  directAgentName?: string | null;
  /** Implementation session bound to a `kind='plan'` document. */
  planId?: string | null;
  /** Parent session that delegated this child session (e.g. space manager). */
  parentSessionId?: string | null;
  /** Memory capture/injection mode (M0); older daemons omit it. */
  memoryMode?: 'normal' | 'no_injection' | 'off';
}

/** `POST /api/sessions` — create a chat session without starting a run. */
export interface CreateSessionRequest {
  workspaceId?: string;
  runtime?: string;
  /** Chat directly with this workspace assistant; it becomes the room leader. */
  agentId?: string;
  /**
   * Extra room members (max 7 including the leader). Requires an explicit
   * `agentId`: a group without a chosen leader is rejected.
   */
  memberAgentIds?: string[];
  /**
   * Set to `false` to open a fresh task-scoped session with `agentId` instead
   * of reusing that Bot's permanent 1:1 direct chat session.
   */
  direct?: boolean;
  permissionMode?: ProductPermissionMode;
  model?: string | null;
  modelParameters?: Record<string, string> | null;
  /** Usually the first prompt; the server derives the normal session title. */
  title?: string;
  /**
   * Optional first turn, sent in the same request as creation. Lets a client
   * go from "new chat" to a running answer in one round trip instead of
   * create-session → open-stream → send-turn.
   */
  prompt?: string;
  mentions?: string[];
  /** When `false`, ignore free-text `@name` / `@all` tokens inside `prompt`. */
  parseMentions?: boolean;
  /** Idempotency key for the first turn; same semantics as `POST /turns`. */
  commandId?: string;
  attachmentIds?: string[];
  /** Workspace plan the first turn references; injected into this turn's runs. */
  planId?: string | null;
}

export interface CreateSessionResponse {
  session: SessionDto;
  /** Present only when the request carried `prompt` and the daemon supports it. */
  turn?: CreateTurnResponse;
}

/** `POST /api/sessions/:id/clear-history` — in-place history & native context reset. */
export interface ClearSessionHistoryResponse {
  ok: true;
  id: string;
  prunedMessages: number;
  prunedRuns: number;
}

/** `GET /api/sessions/:id/messages?beforeSeq=&limit=` — older history page for chat pagination. */
export interface SessionMessagesPageResponse {
  messages: unknown[];
  runs: RunDto[];
  hasMore: boolean;
  nextBeforeSeq: number | null;
}

export interface WorkspaceDto {
  id: string;
  name: string;
  /** Primary dir; also the spawn cwd of a new session. */
  path: string;
  /**
   * Extra dirs granted to this workspace (agent may read/write there, and every
   * session in the workspace inherits them). Grown by Read/Grep approvals or
   * edited from the workspace management page.
   */
  dirs: string[];
  /**
   * Browse-only bookmarks for the file tab. Unlike `dirs` these grant the agent
   * nothing — they only add a switchable tab, and are stored separately so the
   * two can never be confused.
   */
  shortcutDirs: string[];
  isDefault: boolean;
  /**
   * Compatibility mirror for old clients. New clients read `builtinKey`; this
   * stays until every supported client version has switched.
   */
  isBuiltin: boolean;
  /** Stable identity of the singleton built-in space; `null` = user workspace. */
  builtinKey?: string | null;
  /** Bound space template key (reusable across multiple workspaces). */
  templateKey?: string | null;
  /** Template version last applied to this workspace. */
  templateVersion?: string | null;
  /** True when the primary cwd is a daemon-managed multi-repo container directory. */
  managedCwd?: boolean;
  /** Live metadata from the bound space template (UI manifest, capabilities). */
  templateMeta?: WorkspaceTemplateMetaDto | null;
  /** `dev` | `life`; absent on older daemons (treated as `dev`). */
  family?: 'dev' | 'life';
  /** `off` | `portable` | `full`; life only (D35 default `portable`). */
  profileMode?: 'off' | 'portable' | 'full';
  /** dev only: whether life may read this workspace; the column default is off. */
  lifeReadable?: boolean;
  /** New-session default runtime; `null` inherits the daemon's default (claude). */
  defaultRuntime?: string | null;
  /** New-session default permission mode; `null` inherits the global default. */
  defaultPermissionMode?: ProductPermissionMode | null;
  enabled: boolean;
  sessionCount: number;
  createdAt: number;
  lastUsedAt: number;
}

export type WorkspaceInstructionFile = 'CLAUDE.md' | 'AGENTS.md';

export type WorkspaceInstructionBacking = 'repo' | 'workspace_doc';

/** `GET` / `PUT /api/workspaces/:id/instructions` — root `CLAUDE.md` / `AGENTS.md`. */
export interface WorkspaceInstructionsDto {
  /** Which canonical instruction files currently exist at the workspace root. */
  files: WorkspaceInstructionFile[];
  /** Which file `content` was read from; `null` when neither exists yet. */
  source: WorkspaceInstructionFile | null;
  /** Markdown content of `source` (empty string when `source === null`). */
  content: string;
  /** Last modification time (ms) of `source`, or `null`. */
  updatedAt: number | null;
  /** True when both files exist and their content differs. */
  diverged: boolean;
  /**
   * Where the instruction content is actually stored:
   * - `'repo'`: `<cwd>/CLAUDE.md` & `<cwd>/AGENTS.md` directly in the workspace root.
   * - `'workspace_doc'`: `<knowledgeRoot>/WORKSPACE.md` (built-in or managed spaces whose root files are stubs).
   */
  backing?: WorkspaceInstructionBacking;
}

export interface SaveWorkspaceInstructionsRequest {
  content: string;
}
