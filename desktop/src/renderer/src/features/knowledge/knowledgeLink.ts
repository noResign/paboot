import type { WorkspaceDto } from '../../../../shared/contract';

export type KnowledgeLinkWorkspace = Pick<WorkspaceDto, 'id' | 'path'> & {
  builtinKey?: string | null;
  dirs?: readonly string[];
};

export interface WorkspaceFileLink {
  /** Matched extra root from `workspace.dirs`, or `null` for `workspace.path`. */
  root: string | null;
  /** Safe POSIX path relative to `root` (or `workspace.path`). */
  path: string;
  /** Optional 1-indexed start line from `#L10` / `#L10-L20` / `:10`. */
  line?: number;
  /** Optional 1-indexed inclusive end line from `#L10-L20`. */
  endLine?: number;
}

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

interface ParsedReference {
  path: string;
  line?: number;
  endLine?: number;
}

function parsePositiveInt(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

/** Strip `file://`, URL fragments (`#L10-L20`) and `:line[:col]` suffixes; null for non-file URLs. */
function parseReference(raw: string): ParsedReference | null {
  let value = raw.trim().replace(/^[`'"<]+|[`'">]+$/g, '');
  if (!value) return null;
  if (/^file:\/\//i.test(value)) {
    value = value.replace(/^file:\/\//i, '');
    // Separate fragment before decoding so `#L10-L20` stays intact.
    const hashIdx = value.indexOf('#');
    const pathPart = hashIdx >= 0 ? value.slice(0, hashIdx) : value;
    const hashPart = hashIdx >= 0 ? value.slice(hashIdx + 1) : '';
    let decoded: string;
    try {
      decoded = decodeURIComponent(pathPart);
    } catch {
      return null;
    }
    // `file:///C:/x` → `/C:/x` → `C:/x`
    if (/^\/[A-Za-z]:[\\/]/.test(decoded)) decoded = decoded.slice(1);
    const lineRange = /^L(\d+)(?:-L?(\d+))?$/i.exec(hashPart);
    let line = parsePositiveInt(lineRange?.[1]);
    let endLine = parsePositiveInt(lineRange?.[2]);
    const colonLine = /:(\d+)(?::\d+)?$/.exec(decoded);
    if (colonLine) {
      if (line === undefined) line = parsePositiveInt(colonLine[1]);
      decoded = decoded.slice(0, colonLine.index);
    }
    if (line !== undefined && endLine !== undefined && endLine < line) {
      endLine = line;
    }
    return {
      path: decoded.replace(/\\/g, '/'),
      ...(line !== undefined ? { line } : {}),
      ...(endLine !== undefined ? { endLine } : {}),
    };
  }
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(value) || /^(?:mailto|javascript|data):/i.test(value)) {
    return null;
  }
  let line: number | undefined;
  let endLine: number | undefined;
  const hashIdx = value.indexOf('#');
  if (hashIdx >= 0) {
    const hashPart = value.slice(hashIdx + 1);
    const lineRange = /^L(\d+)(?:-L?(\d+))?$/i.exec(hashPart);
    line = parsePositiveInt(lineRange?.[1]);
    endLine = parsePositiveInt(lineRange?.[2]);
    value = value.slice(0, hashIdx);
  }
  const colonLine = /:(\d+)(?::\d+)?$/.exec(value);
  if (colonLine) {
    if (line === undefined) line = parsePositiveInt(colonLine[1]);
    value = value.slice(0, colonLine.index);
  }
  if (line !== undefined && endLine !== undefined && endLine < line) {
    endLine = line;
  }
  return {
    path: value.replace(/\\/g, '/'),
    ...(line !== undefined ? { line } : {}),
    ...(endLine !== undefined ? { endLine } : {}),
  };
}

/** Returns a safe relative POSIX path (no `..`, no hidden segments, `.md` only). */
function safeRelative(rel: string): string | null {
  const parts = rel.split('/').filter((part) => part !== '' && part !== '.');
  if (parts.length === 0) return null;
  if (parts.some((part) => part === '..' || part.startsWith('.'))) return null;
  const joined = parts.join('/');
  return /\.md$/i.test(joined) ? joined : null;
}

/** Returns a safe relative POSIX file path (no `..`; allows dotfiles/dotdirs like `.claude/`). */
function safeWorkspaceRelative(rel: string): string | null {
  const parts = rel.split('/').filter((part) => part !== '' && part !== '.');
  if (parts.length === 0) return null;
  if (parts.some((part) => part === '..')) return null;
  return parts.join('/');
}

function expandCandidateHome(candidate: string, workspacePath: string): string {
  if (!candidate.startsWith('~/')) return candidate;
  // Infer the host home from a known `<home>/.paboot/...` or `/Users/<user>/...` or `/home/<user>/...` workspace path.
  const pabootIdx = workspacePath.indexOf('/.paboot/');
  if (pabootIdx > 0) return `${workspacePath.slice(0, pabootIdx)}${candidate.slice(1)}`;
  const homeMatch = /^(\/(?:Users|home)\/[^/]+)\//.exec(workspacePath);
  if (homeMatch?.[1]) return `${homeMatch[1]}${candidate.slice(1)}`;
  return candidate;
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
  const parsed = parseReference(raw);
  if (!parsed) return null;

  const wsPath = trimTrailingSlash(workspace.path.replace(/\\/g, '/'));
  const candidate = expandCandidateHome(parsed.path, wsPath);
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

/**
 * Map an absolute or `file://` path printed by a Bot (optionally with
 * `#L10-L20` or `:10`) to a file inside the current workspace (`workspace.path`
 * or one of `workspace.dirs`), so clicking it opens the in-app file viewer.
 *
 * When multiple roots match (nested directories), the longest prefix wins.
 */
export function resolveWorkspaceFileLink(
  raw: string,
  workspace: KnowledgeLinkWorkspace,
): WorkspaceFileLink | null {
  const parsed = parseReference(raw);
  if (!parsed) return null;

  const primaryPosix = trimTrailingSlash(workspace.path.replace(/\\/g, '/'));
  const candidate = expandCandidateHome(parsed.path, primaryPosix);
  if (!isAbsoluteLike(candidate)) return null;
  // Directory links ending with `/` cannot be opened in the file content viewer.
  if (candidate.endsWith('/')) return null;

  const roots: Array<{ raw: string | null; posix: string }> = [];
  if (primaryPosix) roots.push({ raw: null, posix: primaryPosix });
  for (const dir of workspace.dirs ?? []) {
    const posix = trimTrailingSlash(dir.replace(/\\/g, '/'));
    if (!posix || posix === primaryPosix) continue;
    roots.push({ raw: dir, posix });
  }
  // Longest root first so a nested extra dir wins over its parent.
  roots.sort((a, b) => b.posix.length - a.posix.length);

  for (const root of roots) {
    const caseInsensitive = /^[A-Za-z]:\//.test(root.posix);
    const hay = caseInsensitive ? candidate.toLowerCase() : candidate;
    const prefix = `${caseInsensitive ? root.posix.toLowerCase() : root.posix}/`;
    if (!hay.startsWith(prefix)) continue;
    const rel = safeWorkspaceRelative(candidate.slice(prefix.length));
    if (!rel) return null;
    return {
      root: root.raw,
      path: rel,
      ...(parsed.line !== undefined ? { line: parsed.line } : {}),
      ...(parsed.endLine !== undefined ? { endLine: parsed.endLine } : {}),
    };
  }
  return null;
}
