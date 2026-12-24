import type { WorkspaceDto } from '../../../../shared/contract';

export type KnowledgeLinkWorkspace = Pick<WorkspaceDto, 'id' | 'path'> & {
  builtinKey?: string | null;
};

const REPO_INSTRUCTION_FILES = new Set(['CLAUDE.md', 'AGENTS.md']);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isAbsoluteLike(posix: string): boolean {
  return posix.startsWith('/') || /^[A-Za-z]:\//.test(posix);
}

function trimTrailingSlash(posix: string): string {
  return posix.length > 1 ? posix.replace(/\/+$/, '') : posix;
}

/** Strip `file://`, URL fragments (`#L10-L20`) and `:line[:col]` suffixes; null for non-file URLs. */
function cleanReference(raw: string): string | null {
  let value = raw.trim().replace(/^[`'"<]+|[`'">]+$/g, '');
  if (!value) return null;
  if (/^file:\/\//i.test(value)) {
    value = value.replace(/^file:\/\//i, '');
    try {
      value = decodeURIComponent(value);
    } catch {
      return null;
    }
    // `file:///C:/x` → `/C:/x` → `C:/x`
    if (/^\/[A-Za-z]:[\\/]/.test(value)) value = value.slice(1);
  } else if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(value) || /^(?:mailto|javascript|data):/i.test(value)) {
    return null;
  }
  value = value.replace(/#.*$/, '').replace(/:\d+(?::\d+)?$/, '');
  return value.replace(/\\/g, '/');
}

/** Returns a safe relative POSIX path (no `..`, no hidden segments, `.md` only). */
function safeRelative(rel: string): string | null {
  const parts = rel.split('/').filter((part) => part !== '' && part !== '.');
  if (parts.length === 0) return null;
  if (parts.some((part) => part === '..' || part.startsWith('.'))) return null;
  const joined = parts.join('/');
  return /\.md$/i.test(joined) ? joined : null;
}

/**
 * Map a path/link printed by a Bot (absolute knowledge path, `~/...`,
 * `file://...`, optionally with `#L..` / `:line`) to a document path relative
 * to the current workspace's knowledge root, or `null` when it does not point
 * into this workspace's knowledge.
 *
 * Mirrors the daemon layout (`knowledge/store.ts#createKnowledgeStore`):
 * - user workspaces keep knowledge in `<dataDir>/workspaces/<id>/`
 * - built-in spaces keep knowledge inside their own `path`
 * - repo `CLAUDE.md` / `AGENTS.md` at the workspace root open the overview doc
 */
export function resolveKnowledgeLink(raw: string, workspace: KnowledgeLinkWorkspace): string | null {
  const cleaned = cleanReference(raw);
  if (!cleaned) return null;

  const wsPath = trimTrailingSlash(workspace.path.replace(/\\/g, '/'));
  let candidate = cleaned;
  if (candidate.startsWith('~/')) {
    // Infer the host home from the daemon-owned path (`<home>/.paboot/...`).
    const pabootIdx = wsPath.indexOf('/.paboot/');
    candidate = pabootIdx > 0 ? `${wsPath.slice(0, pabootIdx)}${candidate.slice(1)}` : candidate;
  }
  if (!isAbsoluteLike(candidate) && !candidate.startsWith('~/')) return null;

  const userRoot = new RegExp(`(?:^|/)workspaces/${escapeRegExp(workspace.id)}/(.+)$`);
  const userMatch = userRoot.exec(candidate);
  if (userMatch?.[1]) return safeRelative(userMatch[1]);

  const caseInsensitive = /^[A-Za-z]:\//.test(wsPath);
  const hay = caseInsensitive ? candidate.toLowerCase() : candidate;
  const prefix = `${caseInsensitive ? wsPath.toLowerCase() : wsPath}/`;
  if (!wsPath || !hay.startsWith(prefix)) return null;
  const rel = safeRelative(candidate.slice(prefix.length));
  if (!rel) return null;
  if (workspace.builtinKey) return rel;
  return REPO_INSTRUCTION_FILES.has(rel) ? rel : null;
}
