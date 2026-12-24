import type { NormalizedEvent } from '../types/api.js';
import type { ProductPermissionMode } from '../permissions/permission-mode.js';
import type { ManagedRun } from './active-runs.js';
import type { RunOutcome } from './engine.js';
import type { RuntimeImageInput, ToolServerSpec } from './types.js';

/**
 * One run's inputs, resolved by the chat route without knowing which runtime it
 * is. How these map onto a provider (argv vs. RPC, who picks the native session
 * id) stays inside the driver.
 */
export interface RuntimeDriverRequest {
  runId: string;
  sessionId: string;
  /**
   * Opaque agent id for runtimes that keep their own per-agent state.
   *
   * Only the in-process builtin runtime uses it, to key its transcript threads
   * by agent so two agents in one session do not read each other's history.
   * Deliberately a bare string: `runtimes/` must not depend on the agent domain,
   * and a fourth runtime should not have to learn what an agent is.
   */
  agentId?: string;
  /**
   * The agent is a read-only member of its room.
   *
   * Runtimes that can enforce it must remove write capabilities entirely
   * (builtin: no Write/Edit/Bash; Codex: `sandboxPolicy: readOnly`). Runtimes
   * that cannot enforce it should treat this as advice — the caller also
   * tightens them to approval mode.
   */
  readOnly?: boolean;
  /** Read live from the run row; becomes true after remote content is consumed. */
  isUntrustedInput?: () => boolean;
  /** Peer read access with no platform sandbox: do not mount Bash. */
  disableShell?: boolean;
  /** Restrict read/list operations to the run roots instead of local reads. */
  readRootsOnly?: boolean;
  /** Reject common credential filenames even when they sit inside a granted root. */
  protectSensitiveFiles?: boolean;
  /**
   * Skill ids this agent may use; undefined means every discovered skill.
   * A bare string list for the same reason `agentId` is bare: runtimes must
   * not depend on the agent domain.
   */
  agentSkills?: string[];
  /**
   * The agent's persona/instructions. A driver decides where it belongs:
   * builtin renders it as a stable system section; argv/RPC runtimes keep
   * receiving it through the caller's prompt prelude / systemContext.
   */
  agentInstructions?: string;
  /** Built-in system role (`space_manager` = workspace steward in builtin). */
  agentSystemRole?: 'space_manager';
  /** Space-manager tool scope for auto-woken review turns (`orchestrate_only` disables config/destructive mutations). */
  spaceAdminMode?: 'full' | 'orchestrate_only' | 'read_only';
  /** Autonomous follow-up round depth for space-manager delegation chains (0 for direct user turns). */
  delegationDepth?: number;
  /** Shared chain identifier bounding total delegations across autonomous review rounds for one user turn. */
  delegationChainId?: string;
  prompt: string;
  /**
   * The user's message without any per-turn context injected by the service.
   * Runtimes that derive a session title from the prompt use this so injected
   * blocks (recall, room timeline) never leak into the title.
   */
  rawPrompt?: string;
  cwd: string;
  model?: string;
  /** Generic model knobs (e.g. reasoningEffort) passed through to the runtime. */
  modelParameters?: Record<string, string>;
  permissionMode: ProductPermissionMode;
  /**
   * The knowledge plan this run referenced, if any. Opaque to the driver: the
   * builtin runtime uses it to inject plan context, matching the block external
   * runtimes receive through `systemContext`.
   */
  planId?: string;
  /** Native session/thread id to resume, if the session already has one. */
  resumeNativeSessionId?: string;
  /**
   * Record the session's native id once the provider confirms the conversation
   * exists: Claude only after its init event, Codex/DeepSeek when the provider
   * reports the thread/session id. Calling it earlier would persist an id that
   * a failed start never created.
   */
  onNativeSessionId: (id: string) => void;
  /** Workspace dirs beyond `cwd` this run may touch. */
  extraDirs?: string[];
  /**
   * Workspace-scoped `.paboot` subdirectories this local run may reference in
   * non-destructive Bash commands under `auto` mode (omitted for peer runs).
   */
  allowedPabootRoots?: string[];
  /** The run's cwd is inside the daemon data dir; Bash `..` requires approval. */
  daemonOwnedCwd?: boolean;
  /**
   * Paths this run must never touch, even under the `local` profile.
   * Peer runs set this to the daemon data dir.
   */
  denyRoots?: string[];
  /** Peer runs only: synchronous access boundary before ordinary approvals. */
  peerToolPolicy?: (toolName: string, toolInput: unknown) => 'allow' | 'deny';
  /** Image attachments admitted for this prompt. */
  attachmentIds?: string[];
  /** The same attachments resolved to disk rows, ready for the runtime. */
  images?: RuntimeImageInput[];
  /**
   * Native system-prompt context for runtimes that support one; the driver may
   * ignore it and rely on the caller's prompt prelude instead.
   */
  systemContext?: string;
  /**
   * Stable room instructions for this run (roster, routing/reply rules, peer
   * boundary). External runtimes already receive the same text through
   * `systemContext` / the first-message prelude; builtin has no
   * `systemContext` channel, so it gets the raw block here to render as room
   * context in its own system prompt.
   */
  roomSystem?: string;
  /** MCP servers this run may use. The service assembles them once per run. */
  toolServers?: ToolServerSpec[];
  /**
   * Environment for the spawned runtime. Set only when a built-in space ships
   * commands (PATH gets its bin dir appended); absent = inherit the daemon's.
   * Scoped to this process, so it vanishes when the run exits.
   */
  env?: NodeJS.ProcessEnv;
  onEvent: (ev: NormalizedEvent) => void;
}

/**
 * The per-runtime execution seam. argv-driven runtimes (Claude) and RPC-driven
 * runtimes (Codex) each provide one; the chat route selects a driver by runtime
 * id and calls `start`, and never branches on the runtime name itself.
 */
export interface RuntimeDriver {
  id: string;
  /**
   * Whether the runtime must be probed for availability before starting. False
   * for internal drivers (the command runner) that have no external CLI.
   */
  requiresDetection?: boolean;
  /**
   * Internal drivers are not exposed through `/api/chat`; only the daemon
   * itself (scheduled command tasks) starts them.
   */
  internal?: boolean;
  start(req: RuntimeDriverRequest): ManagedRun<RunOutcome>;
  /**
   * Permanently remove the runtime's own record of a conversation (Claude
   * transcript files, Codex thread, ACP session) after paboot deleted the
   * session that owned it. Optional: a runtime with no sanctioned way to
   * delete simply leaves it alone. Must be idempotent (an already-missing
   * conversation is success) and must only touch the runtime's own store.
   */
  deleteNativeSession?(ref: NativeSessionRef): Promise<NativeSessionDeleteResult>;
}

/** One runtime conversation that belonged to a deleted paboot session. */
export interface NativeSessionRef {
  nativeSessionId: string;
  /** Working directory the conversation ran in; some runtimes key storage by it. */
  cwd: string;
}

/**
 * `deleted`: removed for good. `archived`: the runtime only offers a soft
 * delete. `unsupported`: this runtime version exposes no delete; left as is.
 */
export type NativeSessionDeleteResult = 'deleted' | 'archived' | 'unsupported';
