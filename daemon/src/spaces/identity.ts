import type { WorkspaceRow } from '../db/db.js';

/** Managed built-in space: undeletable, seeded and owned by a definition. */
export function isBuiltinSpace(workspace: Pick<WorkspaceRow, 'builtin_key'>): boolean {
  return Boolean(workspace.builtin_key);
}

/**
 * Personal-space semantics (label, welcome page, hidden home dir, life-only
 * cards). This is the `family` axis, deliberately not `builtin_key`: a future
 * built-in dev space must keep its dev behaviour.
 */
export function isPersonalSpace(workspace: Pick<WorkspaceRow, 'family'>): boolean {
  return workspace.family === 'life';
}

/**
 * Workspaces whose primary `cwd` is owned by the daemon (built-in singleton
 * spaces under `<dataDir>/spaces/` or managed multi-repo containers under
 * `<dataDir>/managed/`). Safe for linking read-only template skills into
 * runtime discovery roots without leaving untracked dot-dirs in user git repos.
 */
export function isDaemonOwnedWorkspace(
  workspace: Pick<WorkspaceRow, 'builtin_key' | 'is_managed_cwd'>,
): boolean {
  return workspace.is_managed_cwd === 1 || Boolean(workspace.builtin_key);
}

/**
 * Effective space key bound to a workspace: an explicit reusable `template_key`
 * takes precedence over a singleton `builtin_key`.
 */
export function workspaceSpaceKey(
  workspace: Pick<WorkspaceRow, 'template_key' | 'builtin_key'>,
): string | null {
  return workspace.template_key ?? workspace.builtin_key ?? null;
}
