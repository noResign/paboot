/** Database row types for workspaces and workspace-scoped settings. */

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
  /** `dev` | `life`; drives memory and personal-space defaults. */
  family: string;
  /** Stable identity of the singleton built-in space; `null` for user/template instances. */
  builtin_key: string | null;
  /** Whether this built-in space should hold the default over new user spaces. */
  builtin_hold_default: number;
  /** Bound space template key (non-unique; 1 template -> N workspaces). */
  template_key?: string | null;
  /** Template version last applied to this workspace. */
  template_version?: string | null;
  /** 1 when the primary cwd is a daemon-managed multi-repo container directory. */
  is_managed_cwd?: number;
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
