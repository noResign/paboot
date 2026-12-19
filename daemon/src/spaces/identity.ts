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
 * Effective space key bound to a workspace: an explicit reusable `template_key`
 * takes precedence over a singleton `builtin_key`.
 */
export function workspaceSpaceKey(
  workspace: Pick<WorkspaceRow, 'template_key' | 'builtin_key'>,
): string | null {
  return workspace.template_key ?? workspace.builtin_key ?? null;
}
