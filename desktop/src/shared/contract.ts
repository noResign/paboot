/**
 * The transport contract, re-exported from the daemon package's `./protocol`
 * subpath. This is the *only* place the daemon's wire types enter the desktop
 * app, and it is intentionally type-only: the import is erased at build time so
 * no daemon (or Node/Express) code ever reaches either bundle.
 *
 * Copying these types instead of importing them is forbidden — drift here is
 * the failure mode we care most about. See tests/protocol-purity.test.ts.
 */
export type * from '@noresign/paboot/protocol';

import type { ProductPermissionMode, RunDto, SessionDto, WorkspaceDto } from '@noresign/paboot/protocol';

// `HealthDto` is part of the protocol now (`daemon/src/types/api.ts`) and reaches
// here through the re-export above — declaring it again would be a copy.

export interface AgentDto {
  id: string;
  name: string;
  bin: string;
  available: boolean;
}

export interface AgentsResponse {
  agents: AgentDto[];
}

export interface ModelParameterValueDto {
  id: string;
  label: string;
}

/** A knob a model accepts (e.g. reasoning effort), described by the daemon. */
export interface ModelParameterDto {
  id: string;
  label: string;
  values: ModelParameterValueDto[];
  defaultId?: string;
}

/** `GET /api/agents/:id/models` — the models one runtime offers. */
export interface ModelOptionDto {
  id: string;
  label: string;
  /** Display name of the upstream provider (e.g. "Anthropic", "DeepSeek", custom gateway). */
  providerLabel?: string;
  parameters?: ModelParameterDto[];
  /** False when the model cannot accept image input. */
  supportsImages?: boolean;
  /** True when the runtime marks this model as its default. */
  isDefault?: boolean;
}

export interface AgentModelsResponse {
  models: ModelOptionDto[];
}

/** `PATCH /api/sessions/:id/model` — applies from the next run onward. */
export interface UpdateSessionModelResponse {
  ok: boolean;
  effective: 'next_run';
  session: SessionDto;
}

export interface SessionsResponse {
  sessions: SessionDto[];
}

export interface WorkspacesResponse {
  workspaces: WorkspaceDto[];
}

/** `POST` / `PATCH /api/workspaces[/:id]` — the daemon echoes the stored row. */
export interface WorkspaceResponse {
  ok: boolean;
  workspace: WorkspaceDto;
}

/** `POST` / `DELETE /api/workspaces/:id/dirs` — the full list after the change. */
export interface WorkspaceDirsResponse {
  ok: boolean;
  dirs: string[];
}

/** `POST` / `DELETE /api/workspaces/:id/shortcuts` — files-tab bookmarks. Unlike
 *  `dirs`, they grant the agent nothing; they are just extra roots to browse. */
export interface WorkspaceShortcutsResponse {
  ok: boolean;
  shortcutDirs: string[];
}

/** `DELETE /api/workspaces/:id` — how many sessions the cascade took with it. */
export interface DeleteWorkspaceResponse {
  ok: boolean;
  id: string;
  deletedSessions: number;
}

export interface DirectoryEntryDto {
  name: string;
  path: string;
  /** Already a workspace: the picker tags it, and blocks "choose this folder" when creating. */
  isWorkspace: boolean;
}

/** `GET /api/fs/directories` — one level of a tree, folders only. */
export interface DirectoriesResponse {
  path: string;
  /** null at the filesystem root (`/`, or a Windows drive root). */
  parent: string | null;
  entries: DirectoryEntryDto[];
  /**
   * Drive roots of the **daemon's** host (`C:\`, `D:\`, …). Absent from older
   * daemons and empty off Windows; nothing above a drive root exists, so this
   * is the only way to cross drives in a picker rooted at the user's home.
   */
  drives?: string[];
}

/** Platform-wide agent reply style (`reply_style` setting). */
export type ReplyStyleMode = 'off' | 'brief' | 'detailed' | 'custom';

/** `GET/PATCH /api/config` — daemon-side defaults. */
export interface ConfigResponse {
  /** Applied to a new session whose request omits `permissionMode`. */
  defaultPermissionMode: ProductPermissionMode;
  /** Daemon-wide security posture (`local` on a personal machine). */
  securityProfile: 'local' | 'server-strict';
  /** Whether the active profile honors `permissionMode=bypass`. */
  bypassAllowed: boolean;
  defaultWorkspaceId: string | null;
  /** `<provider>:<model>` used as default for Builtin runs and AI Bot/panel drafting; null = first configured. */
  defaultModel?: string | null;
  /** `<provider>:<model>` used for background memory extraction; null = disabled. */
  memoryModel: string | null;
  /** Reply style for every runtime/agent; older daemons omit it (treat as `brief`). */
  replyStyle?: { mode: ReplyStyleMode; custom: string | null };
  workspaces: Array<{ id: string; name: string; path: string; isDefault: boolean; enabled: boolean }>;
  server: { host: string; port: number; dataDir: string; tls: boolean; restartRequired: string[] };
}

/**
 * `GET /api/sessions/:id`. `messages` are raw DB rows in snake_case — the one
 * place in the contract that lies. Adapters keep that shape out of the store;
 * see store/chat/history.ts (M1 step 7).
 */
export interface SessionDetailResponse {
  session: SessionDto;
  /** Session-wide max room_seq; keeps reconnect cursors accurate across truncated run traces. */
  roomSeq?: number;
  messages: unknown[];
  runs: RunDto[];
  /** True when older committed messages exist before this window (omitted by older daemons). */
  hasMore?: boolean;
  /** `committed_seq` cursor for loading the previous page via `GET /api/sessions/:id/messages`. */
  nextBeforeSeq?: number | null;
}
