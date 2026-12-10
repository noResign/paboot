import { execFileSync } from 'node:child_process';

/** Current HEAD of a workspace, or null when it is not a git repo / git is absent. */
export function workspaceHead(cwd: string): string | null {
  try {
    const out = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd,
      timeout: 1_000,
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    }).trim();
    return /^[0-9a-f]{7,64}$/i.test(out) ? out : null;
  } catch {
    return null;
  }
}
