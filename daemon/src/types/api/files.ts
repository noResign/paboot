// Transport contract types: files.
// Re-exported through `types/api.ts`; keep existing imports on that path.

export type ChangeStatus = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflicted';

export interface ChangedFileDto {
  path: string;
  oldPath: string | null;
  status: ChangeStatus;
  staged: boolean;
  binary: boolean;
  isDirectory: boolean;
  additions: number | null;
  deletions: number | null;
}

export interface ChangesResponse {
  workspaceId: string;
  /** The workspace's primary dir, for display. */
  workspacePath: string;
  /** Directory tree actually inspected; equals `workspacePath` unless `root` was passed. */
  root: string;
  /** Every root of this workspace (primary first, then extra dirs); see `FilesResponse.roots`. */
  roots: string[];
  /** Browse-only bookmarks; not roots, grant nothing. See `WorkspaceDto.shortcutDirs`. */
  shortcutDirs: string[];
  isGitRepo: boolean;
  gitRoot: string | null;
  /** Git repos among `dir`'s direct children; only filled when `isGitRepo` is false. */
  repos: string[];
  files: ChangedFileDto[];
}

export interface DiffResponse {
  /** Directory tree the paths are relative to. */
  root: string;
  path: string;
  oldPath: string | null;
  status: ChangeStatus;
  binary: boolean;
  truncated: boolean;
  patch: string;
}

export type FileEntryType = 'file' | 'directory';

export interface FileEntryDto {
  name: string;
  path: string;
  type: FileEntryType;
  size: number | null;
  modifiedAt: number | null;
}

export interface FilesResponse {
  workspaceId: string;
  /** The workspace's primary dir, for display. */
  workspacePath: string;
  /** Directory tree actually listed; equals `workspacePath` unless `root` was passed. */
  root: string;
  /**
   * Every root of this workspace (primary first, then extra dirs). Echoed so a
   * client that renders a root switcher can refresh it alongside the listing it
   * already fetched, instead of polling workspace state on its own schedule.
   */
  roots: string[];
  /** Browse-only bookmarks; not roots, grant nothing. See `WorkspaceDto.shortcutDirs`. */
  shortcutDirs: string[];
  path: string;
  /**
   * Parent directory relative to `root`. `null` only when `path` is the root
   * itself; an empty string means the parent is the root (a top-level directory).
   */
  parent: string | null;
  entries: FileEntryDto[];
  nextCursor: string | null;
}

export interface FileContentDto {
  /** Directory tree this path is relative to. */
  root: string;
  path: string;
  size: number;
  binary: boolean;
  truncated: boolean;
  content: string;
}
