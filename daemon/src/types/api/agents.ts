// Transport contract types: agents.
// Re-exported through `types/api.ts`; keep existing imports on that path.

import type { ProductPermissionMode } from './common.js';

// ─────────────────────────────────────────────────────────────────────────────
// Agent profiles（会话里的「助手」）
//
// 与 `AgentDto` 区分：那个是「后端插件的 runtime」（claude / codex），这个是「房间里
// 干活的那个助手」——有名字、简介、自己的目录与权限上限。一个 runtime 可以承载多个。
// ─────────────────────────────────────────────────────────────────────────────

export type AgentSystemRole = 'space_manager';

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
  /** `kind='peer'`: access level advertised by the remote daemon. */
  peerAccess?: 'read' | 'write' | null;
  /** Per-Bot 1:1 chat auto-pruning window (days); `null` = keep forever. */
  historyRetentionDays?: number | null;
  /** Synthesized room leader ("默认"): shown in the roster, not an @ candidate. */
  isImplicit?: boolean;
  /** Set when seeded from a space template's preset bot definition. */
  templateBotKey?: string | null;
  /** Built-in system role (`space_manager` = per-workspace built-in steward). */
  systemRole?: AgentSystemRole | null;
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
  /** readOnly | auto | bypass —— 这个 agent 的权限上限。 */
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
  access: 'read' | 'write';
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
  access: 'read' | 'write';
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
  peerAccess: 'read' | 'write' | null;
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
  /** Legacy code returned by older daemons that enforced a single writable Bot per room. */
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
  /** Per-Bot 1:1 chat auto-pruning window (days); `null` = keep forever. */
  historyRetentionDays?: number | null;
  heavy?: boolean;
  enabled?: boolean;
}
