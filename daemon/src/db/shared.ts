/** Setting key: the `env` / `cwd` startup workspace has already been seeded once. */
export const SEEDED_WORKSPACE_KEY = 'workspace_seeded';

/** Thrown when code tries to delete a managed built-in space. */
export class WorkspaceBuiltinLockedError extends Error {
  constructor(readonly workspaceId: string) {
    super(`built-in workspace cannot be deleted: ${workspaceId}`);
    this.name = 'WorkspaceBuiltinLockedError';
  }
}

/** Setting key: the multi-agent shadow backfill has completed for this database. */
export const MULTI_AGENT_BACKFILL_KEY = 'multi_agent_backfill_v1';

/**
 * Implicit agents are keyed by (workspace, runtime) and given a deterministic
 * id so re-running the backfill is a no-op and P1 can address them without a
 * name lookup. They are the "there was only ever one agent" stand-in that P0
 * hangs existing sessions off.
 */
export function implicitAgentId(workspaceId: string, runtime: string): string {
  return `implicit:${workspaceId}:${runtime}`;
}
