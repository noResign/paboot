import fs from 'node:fs';
import path from 'node:path';
import type { Db, WorkspaceRow } from '../db/db.js';
import { expandHome } from '../platform/paths.js';
import { resolveWorkspaceCwd } from './workspace.js';

export class WorkspaceValidationError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

/** Canonical absolute path for an existing directory. */
export function canonicalizeExistingDirectory(raw: string): string {
  const abs = path.resolve(expandHome(raw));
  let real: string;
  try {
    real = fs.realpathSync(abs);
  } catch {
    throw new WorkspaceValidationError(`directory not found: ${raw}`, 'directory_not_found');
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(real);
  } catch {
    throw new WorkspaceValidationError(`directory not accessible: ${raw}`, 'directory_not_accessible');
  }
  if (!stat.isDirectory()) {
    throw new WorkspaceValidationError(`not a directory: ${raw}`, 'not_a_directory');
  }
  return real;
}

export function workspaceContains(workspacePath: string, candidate: string): boolean {
  return resolveWorkspaceCwd(candidate, workspacePath) !== null;
}

/** Every root a session in this workspace may touch: primary first, then extra dirs. */
export function workspaceRoots(db: Db, workspace: WorkspaceRow): string[] {
  return [workspace.path, ...db.workspaces.listWorkspaceDirs(workspace.id)];
}

/**
 * Workspace-scoped `.paboot` subdirectories that a local session in this
 * workspace may reference in non-destructive Bash commands under `auto` mode
 * without tripping the daemon-internals guard:
 * - its own knowledge root (`<dataDir>/workspaces/<id>`, or built-in space root)
 * - its own built-in space / managed multi-repo cwd (`<dataDir>/spaces/...` or `<dataDir>/managed/...`)
 * - its own project-local skills directory (`<workspace.path>/.paboot/skills`)
 *
 * Peer runs must NEVER receive these exemptions.
 */
export function workspaceAllowedPabootRoots(input: {
  workspace: Pick<WorkspaceRow, 'id' | 'path' | 'builtin_key' | 'is_managed_cwd'>;
  knowledgeRoot: string | null;
}): string[] {
  const roots: string[] = [];
  const pushUnique = (dir: string | null | undefined): void => {
    if (dir && !roots.includes(dir)) roots.push(dir);
  };
  pushUnique(input.knowledgeRoot);
  if (input.workspace.builtin_key || input.workspace.is_managed_cwd === 1) {
    pushUnique(input.workspace.path);
  }
  if (input.workspace.path) {
    pushUnique(path.join(input.workspace.path, '.paboot', 'skills'));
  }
  return roots;
}

/**
 * True when a run's cwd lives inside the daemon data dir (built-in spaces,
 * managed multi-repo containers). Relative `..` from there can reach daemon
 * internals without spelling `.paboot`, so Bash `..` is approval-gated.
 */
export function isDaemonOwnedCwd(dataDir: string | null | undefined, cwd: string | null | undefined): boolean {
  if (typeof dataDir !== 'string' || dataDir === '') return false;
  return typeof cwd === 'string' && cwd !== '' && workspaceContains(dataDir, cwd);
}

/** True when `candidate` is inside any of the workspace's roots. */
export function workspaceContainsAny(roots: readonly string[], candidate: string): boolean {
  return roots.some((root) => workspaceContains(root, candidate));
}

/**
 * realpath + drop entries that vanished or stopped being directories, so a
 * deleted extra dir degrades to "the agent simply can't see it" instead of
 * failing the spawn. Used when building `--add-dir`; never written back to the
 * stored config, so a temporarily-unmounted dir isn't silently forgotten.
 */
export function existingDirs(paths: string[]): string[] {
  const alive: string[] = [];
  for (const p of paths) {
    try {
      const real = fs.realpathSync(p);
      if (fs.statSync(real).isDirectory()) alive.push(real);
    } catch {
      // gone between approval and spawn
    }
  }
  return alive;
}

export function resolveWorkspaceForRequest(db: Db, workspaceId?: string): WorkspaceRow | null {
  if (workspaceId) {
    const ws = db.workspaces.getWorkspace(workspaceId);
    return ws && ws.enabled === 1 ? ws : null;
  }
  return db.workspaces.getDefaultWorkspace() ?? db.workspaces.listWorkspaces().find((w) => w.enabled === 1) ?? null;
}
