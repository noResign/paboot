/**
 * Transport-level contract types. These are the shapes that leave the daemon
 * over HTTP/SSE (and, later, to the Android/iOS client). They intentionally
 * mirror the "contracts" layer of the reference project so a future client
 * package can import them without pulling in Node/Express types.
 *
 * `NormalizedEvent` is the canonical runtime event stream: every runtime
 * adapter (Claude Code today, others later) is translated into this union by
 * its stream parser, so the transport never needs to know runtime-specific
 * wire formats.
 *
 * Stream invariant: every `tool_use` is followed by a matching `tool_result`
 * before the run's terminal `status`. A run can end while a tool is still in
 * flight (cancel, crash, idle timeout), in which case the engine synthesizes
 * the missing result with `interrupted: true` — clients can therefore treat a
 * `tool_use` without a result as "still running" and nothing else.
 */
/**
 * `GET /api/health` — the unauthenticated readiness/discovery signal, and the
 * only place a client can learn `serverId`.
 */
export interface HealthDto {
  ok: boolean;
  service: string;
  version: string;
  workspace: string | null;
  /**
   * This daemon's stable identity (minted once, kept in its DB). It is what lets
   * a client tell that two addresses — `127.0.0.1:4780` and a LAN IP, a tunnel
   * later — are the *same* daemon rather than two hosts.
   *
   * Optional on purpose: an older daemon does not send it, and clients must read
   * "absent" as *unknown*, never as "a different daemon".
   */
  serverId?: string;
}

export interface QuestionOption {
  label: string;
  description?: string;
}

export interface QuestionDto {
  /** Blocking answers are keyed by this id (Codex supplies it; builtin adds one). */
  id?: string;
  question: string;
  header?: string;
  multiSelect?: boolean;
  options: QuestionOption[];
}

/**
 * The labels a user picked, keyed by `QuestionDto.id`.
 *
 * Flat on purpose: the wire shape clients *send* nests one level deeper
 * (`{ answers: { id: { answers: [...] } } }`, Codex's protocol), but nothing
 * downstream benefits from that nesting, and a replay payload should be as
 * cheap to read as possible.
 */
export type QuestionAnswers = Record<string, string[]>;

export type NormalizedEvent =
  | {
      type: 'status';
      label: string;
      model?: string | null;
      sessionId?: string | null;
      runtime?: string;
      ttftMs?: number;
      terminal?: boolean;
    }
  | { type: 'text_delta'; delta: string }
  /**
   * Legacy: parsers still emit it, but the run service drops it before
   * persistence/broadcast. Kept in the union so old events and older clients
   * stay decodable; clients drive the "thinking" indicator from
   * `thinking_start` instead of rendering this content.
   */
  | { type: 'thinking_delta'; delta: string }
  | { type: 'thinking_start' }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  /**
   * `interrupted` marks a result the daemon synthesized because the run ended
   * with the tool still in flight; the runtime never reported one.
   */
  | { type: 'tool_result'; toolUseId?: string; content: string; isError?: boolean; interrupted?: boolean }
  | {
      type: 'usage';
      usage: unknown;
      costUsd?: number | null;
      durationMs?: number | null;
      stopReason?: string | null;
      isError?: boolean;
      /**
       * How full the context window is right now: the input side of this
       * session's most recent model request, i.e. the number that decides
       * whether the next call triggers compaction.
       *
       * Distinct from `usage` (a monotonically growing per-run total) because
       * this is instantaneous state that can go *down* after a compaction, so
       * it rides alongside the blob rather than inside it. Absent = this frame
       * carries no such information (clients keep the last known value).
       */
      contextTokens?: number | null;
      /**
       * The model's context window capacity, for the denominator. `null` means
       * "occupied is known, capacity is not" — Claude Code never reports it, and
       * guessing a window would show a wrong percentage.
       */
      contextWindow?: number | null;
    }
  | { type: 'turn_end'; stopReason: string }
  /**
   * Builtin auto-compaction summarized older turns before the next model call.
   * Informational only: clients render a lightweight system line so the user
   * knows why the context meter dropped and why early details may be fuzzy.
   */
  | { type: 'context_compacted'; beforeTokens: number; afterTokens: number }
  | { type: 'error'; code?: string; message: string; terminal?: boolean }
  | {
      type: 'permission_request';
      permissionId: string;
      toolName: string;
      toolInput: unknown;
      status: PermissionStatus;
    }
  | {
      type: 'question';
      toolUseId: string;
      questions: QuestionDto[];
      /**
       * Builtin / Codex: the run is blocked on this pending permission. Clients
       * submit structured answers through the permission-decision endpoint
       * (`response: { answers: { <questionId>: { answers: string[] } } }`)
       * instead of sending a new chat message.
       */
      permissionId?: string;
      /**
       * Replay-only: how the question was resolved, written when the permission
       * is decided. Clients render a resolved question as inert, so re-opening
       * a session does not ask it a second time.
       */
      answerStatus?: 'allowed' | 'denied' | 'timed_out';
      /**
       * Replay-only: the labels the user picked, keyed by `QuestionDto.id`.
       *
       * Without this a replayed card can only say "answered" — the user has to
       * re-read the transcript to find out what they actually chose. Absent on
       * questions settled by an older daemon, and on free-text answers (which
       * use `answerText` instead).
       */
      answers?: QuestionAnswers;
      /** Replay-only: the free-text answer, when the user typed one. */
      answerText?: string;
    };

/** Optional list price for a provider model, in USD per million tokens. */
export interface ProviderModelPriceDto {
  inputPerMTok: number;
  outputPerMTok: number;
}

/** A model exposed by a configured LLM provider. */
export interface ProviderModelDto {
  id: string;
  label?: string;
  contextWindow?: number;
  maxOutput?: number;
  supportsTools?: boolean;
  supportsImages?: boolean;
  enabled?: boolean;
  price?: ProviderModelPriceDto;
}

/** Public provider config. Plaintext API keys never cross this boundary. */
export interface ProviderDto {
  id: string;
  kind: 'anthropic' | 'openai';
  label: string;
  baseUrl: string;
  models: ProviderModelDto[];
  hasApiKey: boolean;
  apiKeySource: 'file' | 'env' | null;
  builtin: boolean;
}

export interface ProvidersResponse {
  providers: ProviderDto[];
}

export interface ProviderResponse {
  ok: boolean;
  provider: ProviderDto;
}

export interface ProviderTestResponse {
  ok: true;
  status: number;
  latencyMs: number;
  modelCount: number | null;
}

/** Public metadata for an uploaded image attachment; bytes are fetched separately. */
export interface AttachmentDto {
  id: string;
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  bytes: number;
  width: number;
  height: number;
  sha256: string;
}

export interface ApiError {
  error: string;
  code?: string;
  message?: string;
}

export type ProductPermissionMode = 'ask' | 'acceptEdits' | 'bypass';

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
  /** `task_config` for the reusable AI authoring chat; null otherwise. */
  purpose?: string | null;
  /** Implementation session bound to a `kind='plan'` document. */
  planId?: string | null;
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
  /** Stable identity of the built-in definition; `null` = user workspace. */
  builtinKey?: string | null;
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

export interface PermissionGrantDto {
  toolName: string;
  createdAt: number;
}

export interface RunDto {
  id: string;
  sessionId: string;
  workspaceId: string | null;
  runtime: string;
  model: string | null;
  modelParameters: Record<string, string> | null;
  status: string;
  prompt: string;
  /** Image attachments admitted with this run (ids; fetch bytes by id). */
  attachmentIds: string[];
  startedAt: number;
  endedAt: number | null;
  exitCode: number | null;
  error: string | null;
  /** Set when the run was triggered by a scheduled task. */
  taskId?: string | null;
  /** How the run was started; older daemons omit it. */
  trigger?: 'user' | 'scheduled' | 'run_now' | 'peer';
  /** Permission mode actually used for this run (bypass for scheduled runs). */
  permissionMode?: string | null;
  /** The agent that produced this run; omitted by pre-agent daemons. */
  agentId?: string | null;
  /**
   * Timeline position of this run's committed answer (null while running or
   * when it produced no visible text). Clients use it to rebuild a room in the
   * same completion order the live reducer showed.
   */
  answerCommittedSeq?: number | null;
  /**
   * The turn this run belongs to, when it was a room task.
   *
   * Several runs share one turn (one per answering agent); clients use this to
   * draw the user's question once instead of once per answer.
   */
  turnId?: string | null;
  /** Command tasks: aggregated stdout/stderr (tail-capped) for the detail view. */
  output?: string | null;
}

/** ---- deploy ---- */

export type DeployChannel = 'alpha' | 'prod';

export type DeployTarget = 'auto' | 'daemon' | 'android' | 'desktop' | 'all';

export type DeployJobStatus = 'queued' | 'running' | 'succeeded' | 'failed';

export interface DeployJobDto {
  id: string;
  channel: DeployChannel;
  target: DeployTarget;
  status: DeployJobStatus;
  /** systemd transient unit name, e.g. paboot-deploy-... */
  unit: string;
  /** server-side log file path */
  logPath: string;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  exitCode: number | null;
  error: string | null;
}

export interface DeployRequest {
  channel: DeployChannel | 'test';
  target?: DeployTarget;
}

/** One SSE frame: `{ runId, seq, event }`. `seq` is the resume cursor. */
export interface SseFrame {
  runId: string;
  seq: number;
  event: NormalizedEvent;
  /**
   * Room-stream coordinates. Absent on a per-run stream (`/api/runs/:id/stream`),
   * present on the multiplexed one (`/api/sessions/:id/stream`), where they are
   * what lets a client resume with a single number.
   */
  roomSeq?: number;
  /** Which task produced this frame; room stream only. */
  taskId?: string | null;
  /** Which agent produced it; room stream only. */
  agentId?: string | null;
}

/**
 * The subset of a run a session watcher needs to append it to an open
 * transcript without re-reading the whole session.
 */
export interface SessionRunBrief {
  id: string;
  prompt: string;
  attachmentIds: string[];
  startedAt: number;
  status: string;
  /** Set for room tasks: the turn whose question this run answers. */
  turnId?: string | null;
  /** The agent that owns the run; absent on pre-agent daemons. */
  agentId?: string | null;
  /** The room task id, when this run answers a turn. */
  taskId?: string | null;
}

/**
 * A session-scoped hint stream (`GET /api/sessions/:id/events`), separate from
 * a run's event stream: these are not transcript events and are never
 * persisted. A client watching a session uses them to notice work started
 * elsewhere, and reconnects by taking the `state` snapshot as the truth.
 */
export type SessionEvent =
  | { type: 'state'; session: SessionDto }
  | { type: 'run_started'; sessionId: string; run: SessionRunBrief }
  | { type: 'run_finished'; sessionId: string; run: SessionRunBrief }
  | { type: 'session_updated'; sessionId: string; title: string | null }
  /** Cabinet status/round changed; drives meeting notifications. */
  | { type: 'panel_updated'; sessionId: string; panel: PanelSummaryDto }
  /** A member joined/left or the leader changed; refetch the roster. */
  | { type: 'members_changed'; sessionId: string };

export type PermissionDecision = 'allow' | 'deny';

/** UserInput uses the permission queue for pending/resolved lifecycle only.
 * Its toolInput has kind: questions|form|url|unsupported and provider fields.
 * Answers are returned directly to the provider; never persisted in SSE/history. */
export interface PermissionDecisionRequest {
  decision: PermissionDecision | 'allow_all';
  reason?: string;
  response?: unknown;
}

export type PermissionStatus = 'pending' | 'allowed' | 'denied' | 'timed_out';

export interface PermissionDto {
  id: string;
  runId: string;
  sessionId: string;
  toolName: string;
  toolInput: unknown;
  status: PermissionStatus;
  decisionReason: string | null;
  createdAt: number;
  decidedAt: number | null;
}

export type ChangeStatus = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflicted';

export interface ChangedFileDto {
  path: string;
  oldPath: string | null;
  status: ChangeStatus;
  staged: boolean;
  binary: boolean;
  isDirectory: boolean;
  additions: number | null;
  deletions: number | null;
}

export interface ChangesResponse {
  workspaceId: string;
  /** The workspace's primary dir, for display. */
  workspacePath: string;
  /** Directory tree actually inspected; equals `workspacePath` unless `root` was passed. */
  root: string;
  /** Every root of this workspace (primary first, then extra dirs); see `FilesResponse.roots`. */
  roots: string[];
  /** Browse-only bookmarks; not roots, grant nothing. See `WorkspaceDto.shortcutDirs`. */
  shortcutDirs: string[];
  isGitRepo: boolean;
  gitRoot: string | null;
  /** Git repos among `dir`'s direct children; only filled when `isGitRepo` is false. */
  repos: string[];
  files: ChangedFileDto[];
}

export interface DiffResponse {
  /** Directory tree the paths are relative to. */
  root: string;
  path: string;
  oldPath: string | null;
  status: ChangeStatus;
  binary: boolean;
  truncated: boolean;
  patch: string;
}

export type FileEntryType = 'file' | 'directory';

export interface FileEntryDto {
  name: string;
  path: string;
  type: FileEntryType;
  size: number | null;
  modifiedAt: number | null;
}

export interface FilesResponse {
  workspaceId: string;
  /** The workspace's primary dir, for display. */
  workspacePath: string;
  /** Directory tree actually listed; equals `workspacePath` unless `root` was passed. */
  root: string;
  /**
   * Every root of this workspace (primary first, then extra dirs). Echoed so a
   * client that renders a root switcher can refresh it alongside the listing it
   * already fetched, instead of polling workspace state on its own schedule.
   */
  roots: string[];
  /** Browse-only bookmarks; not roots, grant nothing. See `WorkspaceDto.shortcutDirs`. */
  shortcutDirs: string[];
  path: string;
  /**
   * Parent directory relative to `root`. `null` only when `path` is the root
   * itself; an empty string means the parent is the root (a top-level directory).
   */
  parent: string | null;
  entries: FileEntryDto[];
  nextCursor: string | null;
}

export interface FileContentDto {
  /** Directory tree this path is relative to. */
  root: string;
  path: string;
  size: number;
  binary: boolean;
  truncated: boolean;
  content: string;
}

/** ---- scheduled tasks ---- */

export type ScheduledTaskType = 'ai' | 'command';

export type ScheduledTaskSessionMode = 'existing' | 'new' | 'internal';

export type ScheduledTaskLastStatus =
  | 'never'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'interrupted'
  | 'skipped_busy'
  | 'skipped_missed';

export type SchedulePresetKind = 'daily' | 'weekdays' | 'weekly' | 'every_minutes' | 'every_hours';

/**
 * A structured preset as entered in a client. The daemon converts it to a cron
 * expression; clients never have to build cron strings themselves.
 */
export interface SchedulePresetInput {
  preset: SchedulePresetKind;
  /** `HH:MM` for daily/weekdays/weekly. */
  time?: string;
  /** Weekdays 0–6 (Sunday = 0) for weekly. */
  days?: number[];
  /** N for every_minutes / every_hours. */
  every?: number;
  /** IANA zone; defaults to the daemon's local zone. */
  timezone?: string;
}

/** Advanced callers (API/MCP) may provide a 5-field cron expression directly. */
export interface ScheduleCronInput {
  cron: string;
  timezone?: string;
}

export type ScheduleInput = SchedulePresetInput | ScheduleCronInput;

export interface ScheduleDto {
  cron: string;
  timezone: string;
  /** Present when the task was created from a structured preset. */
  preset: SchedulePresetInput | null;
  /** Human-readable summary generated by the daemon. */
  label: string;
}

export interface ScheduledTaskDto {
  id: string;
  name: string;
  type: ScheduledTaskType;
  sessionMode: ScheduledTaskSessionMode;
  sessionId: string | null;
  sessionTitle: string | null;
  workspaceId: string;
  runtime: string;
  prompt: string | null;
  command: string | null;
  permissionMode: string;
  schedule: ScheduleDto;
  nextRunAt: number | null;
  lastFireAt: number | null;
  lastRunAt: number | null;
  lastStatus: ScheduledTaskLastStatus;
  lastError: string | null;
  lastRunId: string | null;
  runCount: number;
  enabled: boolean;
  disabledReason: string | null;
  createdBy: 'user' | 'mcp';
  createdAt: number;
  updatedAt: number;
}

export interface ScheduledTasksResponse {
  tasks: ScheduledTaskDto[];
}

export interface ScheduledTaskDetailResponse {
  task: ScheduledTaskDto;
  runs: RunDto[];
}

export type ScheduledTaskTargetInput =
  | { mode: 'existing'; sessionId: string }
  | { mode: 'new'; workspaceId: string; runtime?: string; model?: string | null }
  | { mode: 'workspace'; workspaceId: string };

export interface CreateScheduledTaskRequest {
  name: string;
  type: ScheduledTaskType;
  prompt?: string;
  command?: string;
  target: ScheduledTaskTargetInput;
  schedule: ScheduleInput;
}

export interface UpdateScheduledTaskRequest {
  name?: string;
  prompt?: string;
  command?: string;
  schedule?: ScheduleInput;
  enabled?: boolean;
  target?: { mode: 'existing'; sessionId: string } | { mode: 'new' };
}

export interface RunNowResponse {
  ok: boolean;
  runId: string;
  sessionId: string;
}

/** `POST /api/scheduled-tasks/config-session` — the reusable AI authoring chat. */
export interface TaskConfigSessionResponse {
  ok: boolean;
  sessionId: string;
  /** The run that just started; absent when the session already had one. */
  runId: string | null;
  /** True when an existing run was already active, so no new prompt was sent. */
  busy: boolean;
}

/** ---- global todos ---- */

export type TodoStatus = 'open' | 'done';

export type TodoPriority = 'none' | 'low' | 'medium' | 'high';

/** Who created the item. Immutable; AI edits of a user todo keep `user`. */
export type TodoSource = 'user' | 'ai';

export interface TodoSubtaskDto {
  id: string;
  title: string;
  done: boolean;
}

/**
 * A global todo. Unlike a scheduled task it belongs to no workspace: the
 * `workspaceId` is only where it came from, and a deleted workspace leaves it
 * intact. `tags` and `subtasks` are embedded so clients render in one pass.
 */
export interface TodoDto {
  id: string;
  title: string;
  dueAt: number | null;
  priority: TodoPriority;
  status: TodoStatus;
  source: TodoSource;
  /** Origin workspace; `null` for an untagged (personal) todo. */
  workspaceId: string | null;
  /** The session an AI-created todo came from, when known. */
  sourceSessionId: string | null;
  tags: string[];
  subtasks: TodoSubtaskDto[];
  completedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface TodosResponse {
  todos: TodoDto[];
}

export interface TodoTagsResponse {
  tags: string[];
}

export interface CreateTodoRequest {
  title: string;
  /** Epoch ms; ISO strings are also accepted by the daemon. */
  dueAt?: number | string | null;
  priority?: TodoPriority;
  /** Defaults to untagged/personal for user-created todos. */
  workspaceId?: string | null;
  tags?: string[];
  subtasks?: string[];
}

export interface UpdateTodoRequest {
  title?: string;
  dueAt?: number | string | null;
  priority?: TodoPriority;
  status?: TodoStatus;
  workspaceId?: string | null;
  /** Replaces the whole tag list when present. */
  tags?: string[];
}

export interface CreateTodoSubtaskRequest {
  title: string;
}

export interface UpdateTodoSubtaskRequest {
  title?: string;
  done?: boolean;
}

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
  /**
   * Origin chat session (`/cabinet` from an existing conversation). Its recent
   * turns are added to the scout brief; it must live in the same workspace.
   */
  sourceSessionId?: string | null;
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

export interface SessionEndsResponse {
  primaryEndId: string | null;
  ends: Array<EndDto & { role: 'active' | 'reference' }>;
}

export interface EndDto {
  id: string;
  workspaceId: string;
  family: 'dev' | 'life';
  kind: string;
  name: string;
  status: string;
  roots: string[];
  createdAt: number;
  archivedAt: number | null;
  summary: string;
  notes: string;
}

export interface EndsResponse {
  ends: EndDto[];
}

export interface EndResponse {
  ok: boolean;
  end: EndDto;
}

export interface EndImpactDto {
  endId: string;
  status: string;
  /** Sessions pointing at this end explicitly (`sessions.end_id`). */
  explicitSessions: number;
  /** Sessions with no explicit end whose cwd falls under one of its roots. */
  cwdSessions: number;
  roots: number;
}

export interface EndImpactResponse {
  impact: EndImpactDto;
}

export interface EndSuggestionDto {
  path: string;
  reasons: string[];
}

export interface EndSuggestionsResponse {
  suggestions: EndSuggestionDto[];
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

// ─────────────────────────────────────────────────────────────────────────────
// Agent profiles（会话里的「助手」）
//
// 与 `AgentDto` 区分：那个是「后端插件的 runtime」（claude / codex），这个是「房间里
// 干活的那个助手」——有名字、简介、自己的目录与权限上限。一个 runtime 可以承载多个。
// ─────────────────────────────────────────────────────────────────────────────

/** `GET /api/workspaces/:id/agents` 的一项。**不含机制字段**（那是创建者视角）。 */
export interface AgentProfileDto {
  id: string;
  name: string;
  /** 空值已回退到 `name`，客户端可直接渲染。 */
  summary: string;
  avatar: string | null;
  kind: 'builtin' | 'runtime' | 'peer';
  /** 实际执行用哪个 backend：builtin / claude / codex / deepseek / peer。 */
  backend: string;
  /** 外部 CLI：群聊里只允许显式 @。 */
  heavy: boolean;
  enabled: boolean;
  /** 背后那个东西现在能不能跑（CLI 装了 / key 有 / 对端在线）。 */
  online: boolean;
  /** `enabled && online` —— 唯一能真正被 @ 起任务的状态。 */
  available: boolean;
  /**
   * Read-only helpers do not take the room's single write slot. Absent on older
   * daemons; treat unknown as writable when validating group membership.
   */
  readOnly?: boolean;
  /** Synthesized room leader ("默认"): shown in the roster, not an @ candidate. */
  isImplicit?: boolean;
}

export interface AgentProfilesResponse {
  agents: AgentProfileDto[];
}

/** `GET /api/agent-profiles/:id` —— 创建者视角，含机制字段。 */
export interface AgentProfileDetailDto extends AgentProfileDto {
  workspaceId: string;
  instructions: string;
  model: string | null;
  modelParameters: Record<string, string> | null;
  /** workspace 内的执行目录；`null` = 主目录。 */
  cwd: string | null;
  /** 附加可操作目录，每项都在 workspace 内。 */
  extraDirs: string[];
  readOnly: boolean;
  /** ask | acceptEdits | bypass —— 这个 agent 的权限上限。 */
  permissionCeiling: ProductPermissionMode;
  skills: string[] | null;
  /** Run budget override; `null` = the runtime's defaults. */
  budget: { maxSteps?: number; maxToolCalls?: number } | null;
  /** `kind='peer'`: the local connection id (one agent per connection). */
  peerId?: string | null;
  /** `kind='peer'`: the agent id on the other machine. */
  remoteAgentId?: string | null;
  version: number;
  isImplicit: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface AgentProfileDetailResponse {
  agent: AgentProfileDetailDto;
  maxSummaryChars: number;
}

/** `GET /api/sessions/:id/agents` 的一项：成员身份 + 是否已有对话。 */
export interface SessionAgentDto extends AgentProfileDto {
  role: 'leader' | 'member';
  /** 这个 agent 在本会话是否已有自己的上下文（「清空上下文」作用的对象）。 */
  hasContext: boolean;
  /** Live work in this room, if any. `null` = idle. */
  taskStatus?: 'queued' | 'running' | null;
  /** The queued/running task behind `taskStatus`, for `POST /api/tasks/:id/cancel`. */
  taskId?: string | null;
}

export interface SessionAgentsResponse {
  leaderId: string | null;
  agents: SessionAgentDto[];
  /** Room capacity, so clients grey out "add" instead of hardcoding the limit. */
  capacity?: { used: number; max: number };
}

/** `POST /api/sessions/:id/leader` — hand the default-answer role to a member. */
export interface SetSessionLeaderRequest {
  agentId: string;
}

export interface SetSessionLeaderResponse {
  ok: true;
  leaderId: string;
}

/** One open task owned by a member (`GET /sessions/:id/agents/:agentId`). */
export interface SessionAgentTaskDto {
  id: string;
  source: string;
  status: 'queued' | 'running';
  createdAt: number;
  startedAt: number | null;
  /** `now − (startedAt ?? createdAt)`: how long it has been queued or running. */
  elapsedMs: number;
}

/**
 * The assistant tab's expanded row: what this agent is doing, what it last
 * said, and where its conversation lives.
 *
 * Token usage and injection sizes are deliberately absent — paboot does not
 * track them per agent (an external CLI owns that conversation), and inventing
 * a number here would be worse than saying nothing.
 */
export interface SessionAgentDetailResponse {
  /** The same entry the roster returns for this member. */
  agent: SessionAgentDto;
  task: SessionAgentTaskDto | null;
  /** Most recent committed answer by this agent. */
  lastSpoke: { messageId: number; committedSeq: number; at: number } | null;
  context: {
    /** Thread cwd, else the agent's, else the session's. */
    cwd: string | null;
    backend: string | null;
    model: string | null;
    /** builtin only: paboot can count its native transcript. External CLIs: null. */
    messageCount: number | null;
    compactionCount: number | null;
    lastCompactedAt: number | null;
  };
}

/** A cross-machine contract as the owner's client reads/writes it. */
export interface PeerContractDto {
  agentId: string;
  publicName: string;
  summary: string;
  access: 'full' | 'custom';
  dirs: string[];
  approvalPolicy: 'relay' | 'local_prompt' | 'auto_deny';
  maxConcurrentRuns: number;
  quota: {
    runsPerHour: number;
    maxInputTokensPerRun: number;
    maxWallClockMs: number;
  };
  capture: boolean;
  protocolVersion: number;
  version: number;
}

export interface PeerExposedAgentDto {
  agentId: string;
  enabled: boolean;
  contract: PeerContractDto;
  /** True when at least one live guest token can address this agent. */
  hasTokens: boolean;
}

/** Anonymous `GET /api/peer/info`: identity + exposed agents, never paths. */
export interface PeerPublicAgentDto {
  agentId: string;
  publicName: string;
  summary: string;
  contractVersion: number;
}

export interface PeerInfoDto {
  serverId: string;
  protocolVersion: number;
  agents: PeerPublicAgentDto[];
}

/** `POST /api/agents/:id/exposed/invites`. */
export interface PeerInviteDto {
  url: string;
  agentIds: string[];
  expiresAt: number;
}

/** `POST /api/peer/redeem`: binds an invite token to an `in` peer. */
export interface PeerRedeemDto {
  peerId: string;
  agentIds: string[];
}

/** One remote agent this machine has joined, as the owner's client sees it. */
export interface PeerRemoteAgentDto {
  /** B-side local agent id (`kind='peer'`). */
  localAgentId: string;
  remoteAgentId: string;
  name: string;
  summary: string;
  enabled: boolean;
}

/** A machine we joined (`peers.direction='out'`). */
export interface PeerConnectionDto {
  id: string;
  label: string;
  baseUrl: string;
  online: boolean;
  lastSeenAt: number | null;
  agents: PeerRemoteAgentDto[];
}

/**
 * A hidden session a remote peer is driving on this machine (`purpose='peer'`).
 *
 * The exposing side is read-only: it may watch what a visitor is doing with the
 * shared agent but cannot inject turns. Not part of `GET /api/sessions`, which
 * keeps these hidden from the normal rail.
 */
export interface PeerSessionDto {
  id: string;
  workspaceId: string | null;
  title: string | null;
  agentId: string;
  agentName: string;
  peerId: string;
  /** Who connected: the visitor's label or stable server id. */
  peerLabel: string;
  threadKey: string;
  running: boolean;
  runningRunIds: string[];
  lastActiveAt: number;
  createdAt: number;
}

export interface PeerSessionsResponse {
  sessions: PeerSessionDto[];
}

/** Why an addressed agent did not get a task (`POST /turns` 202, `dropped`). */
export type TurnDropReason =
  | 'unknown'
  | 'disabled'
  | 'unavailable'
  | 'cross_workspace'
  | 'writable_agent_exists'
  | 'room_full';

/** One agent the user addressed that the turn could not route a task to. */
export interface TurnDroppedAgentDto {
  /** Agent id, or the raw `@` text when no such agent exists. */
  id: string;
  /** Display name to echo back; equals `id` for an unknown mention. */
  name: string;
  reason: TurnDropReason;
}

/** `POST /api/sessions/:id/turns` → 202. The answer itself arrives on the room stream. */
export interface CreateTurnResponse {
  turnId: string;
  /** Tasks actually created, in routing order. */
  addressed: { agentId: string; name: string; source: string }[];
  /**
   * Addressed agents that got no task. Clients should surface these: an `@`
   * that silently produces no answer reads as a broken mention.
   */
  dropped: TurnDroppedAgentDto[];
  tasks: { id: string; agentId: string; source: string; status: string }[];
}

/** `POST /api/workspaces/:id/agent-definition-draft` — AI 起草助手「定义」。 */
export interface AgentDefinitionDraftRequest {
  name: string;
  summary?: string;
  /** 是否把工作区的概要（端 / 知识标题 / 顶层目录）一起发给模型。 */
  includeWorkspace?: boolean;
}

export interface AgentDefinitionDraftResponse {
  instructions: string;
}

/** `POST /api/workspaces/:id/agent-draft` — AI 从一句描述起草整个助手。 */
export interface AgentDraftRequest {
  idea: string;
  includeWorkspace?: boolean;
}

export interface AgentDraftResponse {
  name: string;
  summary: string;
  instructions: string;
}

/** 新建 / 编辑 agent 的请求体；字段都可选，服务端只改传了的。 */
export interface AgentProfileRequest {
  name?: string;
  summary?: string;
  avatar?: string | null;
  kind?: 'builtin' | 'runtime' | 'peer';
  runtime?: string | null;
  instructions?: string;
  model?: string | null;
  cwd?: string | null;
  extraDirs?: string[];
  readOnly?: boolean;
  permissionCeiling?: ProductPermissionMode;
  /** Skill ids this agent may use; `null`/omitted = all discovered skills. */
  skills?: string[] | null;
  heavy?: boolean;
  enabled?: boolean;
}

// ---- MCP servers (user-managed) ----

export type McpServerTransport = 'stdio' | 'http' | 'sse';

/** List row: credential-bearing env/header *values* never appear here. */
export interface McpServerDto {
  id: string;
  name: string;
  transport: McpServerTransport;
  command: string | null;
  args: string[];
  envKeys: string[];
  url: string | null;
  headerKeys: string[];
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface McpServersResponse {
  servers: McpServerDto[];
}

/** Editor row: includes env/header values. */
export interface McpServerDetailDto extends McpServerDto {
  env: Record<string, string>;
  headers: Record<string, string>;
}

export interface McpServerResponse {
  server: McpServerDetailDto;
}

export interface McpServerRequest {
  name: string;
  transport: McpServerTransport;
  command?: string | null;
  args?: string[] | null;
  env?: Record<string, string> | null;
  url?: string | null;
  headers?: Record<string, string> | null;
  enabled?: boolean;
}

export interface McpServerToolDto {
  name: string;
  description: string;
}

export interface McpServerTestResponse {
  ok: boolean;
  tools: McpServerToolDto[];
  error?: string;
}

// ---- Skills (global user scope + per-workspace) ----

export type SkillScope = 'user' | 'workspace';

export interface SkillDto {
  id: string;
  name: string;
  description: string;
  whenToUse?: string;
  source: 'workspace' | 'user';
  scope: SkillScope;
  /** Set for workspace scope; `null` for global user skills. */
  workspaceId: string | null;
  /** Runtimes this skill is linked into; empty means paboot-only. */
  runtimes: SkillRuntime[];
}

export interface SkillsResponse {
  skills: SkillDto[];
}

export interface SkillFileDto {
  /** Path relative to the skill directory, e.g. `SKILL.md`, `references/x.md`. */
  path: string;
  size: number;
}

export interface SkillDetailDto extends SkillDto {
  body: string;
  allowedTools: string[];
  /** Everything in the bundle; `SKILL.md` included. */
  files: SkillFileDto[];
}

export interface SkillResponse {
  skill: SkillDetailDto;
}

/** A text file the caller wants written alongside `SKILL.md`. */
export interface SkillFileInput {
  path: string;
  content: string;
}

export interface UpsertSkillRequest {
  name?: string;
  description: string;
  whenToUse?: string;
  allowedTools?: string[];
  body: string;
  /** Optional supplementary files (`references/*.md`, `scripts/*`). */
  files?: SkillFileInput[];
}

// ---- Skills discovered in the runtimes' own directories ----

export type SkillRuntime = 'claude' | 'codex' | 'dsh';

export interface RuntimeSkillDto {
  runtime: SkillRuntime;
  id: string;
  name: string;
  description: string;
  whenToUse?: string;
  /** Absolute path of the directory / flat `.md` the runtime scans. */
  path: string;
  layout: 'dir' | 'file';
  symlink: boolean;
  /** Link created by paboot; delete it from the paboot list instead. */
  managedByPaboot: boolean;
}

export interface RuntimeSkillsResponse {
  skills: RuntimeSkillDto[];
}
