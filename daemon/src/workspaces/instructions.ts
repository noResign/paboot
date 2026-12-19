import fs from 'node:fs';
import path from 'node:path';
import type { WorkspaceInstructionFile, WorkspaceInstructionsDto } from '../types/api.js';
import { resolveWorkspaceCwd } from './workspace.js';
import { canonicalizeExistingDirectory, WorkspaceValidationError } from './workspace-service.js';

export const INSTRUCTION_FILES: readonly WorkspaceInstructionFile[] = ['CLAUDE.md', 'AGENTS.md'];
export const MAX_INSTRUCTION_BYTES = 256 * 1024;

export interface LoadedInstructionFile {
  name: WorkspaceInstructionFile;
  content: string;
  updatedAt: number;
}

function normalizeForComparison(text: string): string {
  return text.replace(/\r\n/g, '\n').trimEnd();
}

function resolveContainedTarget(realRoot: string, name: WorkspaceInstructionFile, forWrite: boolean): string | null {
  const candidate = path.join(realRoot, name);
  let lstat: fs.Stats;
  try {
    lstat = fs.lstatSync(candidate);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return forWrite ? candidate : null;
    }
    throw new WorkspaceValidationError(`cannot access ${name}`, 'file_not_accessible');
  }

  if (lstat.isSymbolicLink()) {
    let realTarget: string;
    try {
      realTarget = fs.realpathSync(candidate);
    } catch {
      if (forWrite) {
        const linkTarget = path.resolve(realRoot, fs.readlinkSync(candidate));
        if (resolveWorkspaceCwd(linkTarget, realRoot) === null) {
          throw new WorkspaceValidationError(`${name} points outside the workspace`, 'path_outside_workspace');
        }
        throw new WorkspaceValidationError(`${name} is a broken symbolic link`, 'broken_symlink');
      }
      return null;
    }
    if (resolveWorkspaceCwd(realTarget, realRoot) === null) {
      if (forWrite) {
        throw new WorkspaceValidationError(`${name} points outside the workspace`, 'path_outside_workspace');
      }
      return null;
    }
    let targetStat: fs.Stats;
    try {
      targetStat = fs.statSync(realTarget);
    } catch {
      return null;
    }
    if (!targetStat.isFile()) {
      if (forWrite) {
        throw new WorkspaceValidationError(`${name} is not a regular file`, 'not_a_file');
      }
      return null;
    }
    return realTarget;
  }

  if (!lstat.isFile()) {
    if (forWrite) {
      throw new WorkspaceValidationError(`${name} is not a regular file`, 'not_a_file');
    }
    return null;
  }

  return candidate;
}

export interface InstructionFileHead {
  name: WorkspaceInstructionFile;
  prefix: string;
}

/**
 * Read only the leading `maxBytes` (default 2 KB) of each canonical instruction
 * file present at the workspace root. Used by lightweight presence / stub checks
 * so external runs never read entire multi-hundred-KB docs and oversized files
 * still resolve accurately without throwing `file_too_large`.
 */
export function readWorkspaceInstructionHeads(
  workspacePath: string,
  maxBytes = 2048,
): InstructionFileHead[] {
  const realRoot = canonicalizeExistingDirectory(workspacePath);
  const out: InstructionFileHead[] = [];

  for (const name of INSTRUCTION_FILES) {
    const resolved = resolveContainedTarget(realRoot, name, false);
    if (!resolved) continue;
    let fd: number | null = null;
    try {
      fd = fs.openSync(resolved, 'r');
      const buf = Buffer.alloc(maxBytes);
      const bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0);
      out.push({
        name,
        prefix: buf.subarray(0, bytesRead).toString('utf8'),
      });
    } catch {
      continue;
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore close errors
        }
      }
    }
  }

  return out;
}

/**
 * Read every canonical instruction file (`CLAUDE.md`, `AGENTS.md`) currently
 * present at the workspace root.
 */
export function readWorkspaceInstructionFiles(workspacePath: string): LoadedInstructionFile[] {
  const realRoot = canonicalizeExistingDirectory(workspacePath);
  const loaded: LoadedInstructionFile[] = [];

  for (const name of INSTRUCTION_FILES) {
    const resolved = resolveContainedTarget(realRoot, name, false);
    if (!resolved) continue;
    let stat: fs.Stats;
    try {
      stat = fs.statSync(resolved);
    } catch {
      continue;
    }
    if (stat.size > MAX_INSTRUCTION_BYTES) {
      throw new WorkspaceValidationError(
        `${name} exceeds the ${MAX_INSTRUCTION_BYTES / 1024} KB limit`,
        'file_too_large',
      );
    }
    const content = fs.readFileSync(resolved, 'utf8');
    loaded.push({
      name,
      content,
      updatedAt: Math.round(stat.mtimeMs),
    });
  }

  return loaded;
}

/**
 * Read the workspace's root instruction files (`CLAUDE.md` and `AGENTS.md`).
 *
 * Strictly uses the canonical filenames recognized by Claude Code, Codex,
 * DeepSeek, and paboot's built-in runtime (no legacy singular `AGENT.md`).
 */
export function readWorkspaceInstructions(workspacePath: string): WorkspaceInstructionsDto {
  const loaded = readWorkspaceInstructionFiles(workspacePath);

  const files = loaded.map((item) => item.name);
  if (loaded.length === 0) {
    return {
      files: [],
      source: null,
      content: '',
      updatedAt: null,
      diverged: false,
    };
  }

  // Prefer CLAUDE.md unless it is empty/whitespace and AGENTS.md has content.
  const primary = loaded.find((item) => item.content.trim().length > 0) ?? loaded[0];
  const diverged =
    loaded.length === 2 &&
    normalizeForComparison(loaded[0].content) !== normalizeForComparison(loaded[1].content);

  return {
    files,
    source: primary.name,
    content: primary.content,
    updatedAt: primary.updatedAt,
    diverged,
  };
}

/**
 * Write the same workspace introduction Markdown to both `CLAUDE.md` and
 * `AGENTS.md` directly in the workspace primary directory.
 */
export function writeWorkspaceInstructions(workspacePath: string, content: unknown): WorkspaceInstructionsDto {
  if (typeof content !== 'string') {
    throw new WorkspaceValidationError('content must be a string', 'invalid_content');
  }
  if (Buffer.byteLength(content, 'utf8') > MAX_INSTRUCTION_BYTES) {
    throw new WorkspaceValidationError(
      `content exceeds the ${MAX_INSTRUCTION_BYTES / 1024} KB limit`,
      'content_too_large',
    );
  }

  const realRoot = canonicalizeExistingDirectory(workspacePath);
  // Pre-validate both targets before writing either so a failure on the second
  // file never leaves the workspace half-updated.
  const targets = INSTRUCTION_FILES.map((name) => resolveContainedTarget(realRoot, name, true) as string);
  for (const target of targets) {
    fs.writeFileSync(target, content, 'utf8');
  }

  return readWorkspaceInstructions(realRoot);
}
