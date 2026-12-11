/** Database row types for workspaces, ends and workspace-scoped settings. */

export interface WorkspaceRow {
  id: string;
  name: string;
  path: string;
  is_default: number;
  /**
   * Compatibility mirror for old clients. New code reads `builtin_key`: a
   * non-null key marks a managed built-in space; `null` is a user workspace.
   */
  is_builtin: number;
  enabled: number;
  /** `dev` | `life`; ends must match it (DB trigger in `ends`). */
  family: string;
  /** Stable identity of the built-in definition that owns this row. */
  builtin_key: string | null;
  /** Whether this built-in space should hold the default over new user spaces. */
  builtin_hold_default: number;
  /** `off` | `portable` | `full`; only meaningful for life, ignored for dev. */
  profile_mode: string;
  /** dev only: whether life may read this workspace (default off). */
  life_readable: number;
  /** New-session defaults; `null` inherits the global default. */
  default_runtime: string | null;
  default_permission_mode: string | null;
  created_at: number;
  last_used_at: number;
}

/** 工作区里的端；P0 只落表与约束，端 CRUD 留到 S2/S3。 */
export interface EndRow {
  id: string;
  workspace_id: string;
  family: string;
  kind: string;
  name: string;
  /** draft | active | archived | deleted; the life end is always active. */
  status: string;
  created_at: number;
  archived_at: number | null;
  /** One-line description shown in the end index. */
  summary: string;
  /** Longer user notes; injected verbatim for the primary end. */
  notes: string;
}

export interface EndRootRow {
  end_id: string;
  path: string;
}

/** Per-workspace memory switches. Missing row = product defaults (life on, dev off). */
export interface MemorySettingsRow {
  workspace_id: string;
  enabled: number;
  injection_enabled: number;
  provider_override: string | null;
  updated_at: number;
}

export interface SettingRow {
  key: string;
  value: string;
  updated_at: number;
}
