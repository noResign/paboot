import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { isInside, linkTarget, realOrNull, removeLink } from './fs-safety.js';

/** Dotfile placed inside a paboot-copied skill directory so sync/scan recognize ownership. */
export const MANAGED_COPY_MARKER = '.paboot-managed.json';

export interface ManagedCopyMarker {
  managedBy: 'paboot';
  kind: 'template-copy';
  source: string;
  fingerprint: string;
}

function isManagedSource(sourcePath: string | null, realRoots: readonly string[]): boolean {
  if (sourcePath === null) return false;
  return realRoots.some((root) => isInside(root, sourcePath));
}

/** Read and validate `.paboot-managed.json` inside a real (non-symlink) directory. */
export function readManagedCopyMarker(dir: string): ManagedCopyMarker | null {
  let dirStat: fs.Stats;
  try {
    dirStat = fs.lstatSync(dir);
  } catch {
    return null;
  }
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return null;

  const markerPath = path.join(dir, MANAGED_COPY_MARKER);
  let markerStat: fs.Stats;
  try {
    markerStat = fs.lstatSync(markerPath);
  } catch {
    return null;
  }
  if (!markerStat.isFile() || markerStat.isSymbolicLink()) return null;

  try {
    const parsed = JSON.parse(fs.readFileSync(markerPath, 'utf8')) as Partial<ManagedCopyMarker>;
    if (
      parsed.managedBy !== 'paboot' ||
      parsed.kind !== 'template-copy' ||
      typeof parsed.source !== 'string' ||
      typeof parsed.fingerprint !== 'string' ||
      !parsed.source ||
      !parsed.fingerprint
    ) {
      return null;
    }
    return {
      managedBy: 'paboot',
      kind: 'template-copy',
      source: parsed.source,
      fingerprint: parsed.fingerprint,
    };
  } catch {
    return null;
  }
}

/** True iff `dir` is a real directory copied and owned by paboot under `realManagedRoots`. */
export function isManagedCopyDir(dir: string, realManagedRoots: readonly string[]): boolean {
  if (realManagedRoots.length === 0) return false;
  const marker = readManagedCopyMarker(dir);
  return marker !== null && isManagedSource(marker.source, realManagedRoots);
}

interface SourceFileEntry {
  relPosix: string;
  relPath: string;
  realPath: string;
  mode: number;
}

function collectSourceFiles(
  realSource: string,
  currentDir: string,
  relPrefix: string,
  out: SourceFileEntry[],
): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  for (const entry of entries) {
    if (!entry.name || entry.name.startsWith('.')) continue;
    const abs = path.join(currentDir, entry.name);
    const resolved = realOrNull(abs);
    if (!resolved || !isInside(realSource, resolved)) continue;

    let stat: fs.Stats;
    try {
      stat = fs.statSync(resolved);
    } catch {
      continue;
    }
    const relPath = relPrefix ? path.join(relPrefix, entry.name) : entry.name;
    if (stat.isDirectory()) {
      collectSourceFiles(realSource, resolved, relPath, out);
    } else if (stat.isFile()) {
      out.push({
        relPosix: relPath.split(path.sep).join('/'),
        relPath,
        realPath: resolved,
        mode: stat.mode,
      });
    }
  }
}

function fingerprintFiles(files: readonly SourceFileEntry[]): string {
  const hash = crypto.createHash('sha256');
  for (const file of files) {
    hash.update(file.relPosix);
    hash.update('\0');
    hash.update(fs.readFileSync(file.realPath));
    hash.update('\0');
  }
  return hash.digest('hex');
}

function writeCopyTree(files: readonly SourceFileEntry[], destDir: string): void {
  fs.mkdirSync(destDir, { recursive: true });
  for (const file of files) {
    const target = path.join(destDir, file.relPath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(file.realPath, target);
    if (process.platform !== 'win32') {
      try {
        fs.chmodSync(target, file.mode & 0o777);
      } catch {
        // Best-effort permission preservation.
      }
    }
  }
}

/**
 * Materialize a read-only template skill as a real managed directory copy.
 * Used for runtimes (Antigravity `agy acp`) whose workspace discovery rejects
 * symlinks resolving outside the workspace boundary.
 *
 * - Smoothly replaces an existing paboot-managed symlink pointing into `managedRoots`.
 * - Skips disk writes when an existing managed copy matches both source & fingerprint.
 * - Never overwrites user-owned directories or foreign symlinks.
 */
export function syncManagedCopy(input: {
  sourceDir: string;
  destDir: string;
  managedRoots: readonly string[];
}): 'unchanged' | 'updated' | 'skipped' {
  const realSource = realOrNull(input.sourceDir);
  if (!realSource) return 'skipped';

  const files: SourceFileEntry[] = [];
  collectSourceFiles(realSource, realSource, '', files);
  const fingerprint = fingerprintFiles(files);

  let stat: fs.Stats | null = null;
  try {
    stat = fs.lstatSync(input.destDir);
  } catch {
    stat = null;
  }

  let replaceKind: 'none' | 'symlink' | 'dir' = 'none';
  if (stat) {
    if (stat.isSymbolicLink()) {
      const targetPath = realOrNull(input.destDir) ?? linkTarget(input.destDir);
      if (!isManagedSource(targetPath, input.managedRoots)) return 'skipped';
      replaceKind = 'symlink';
    } else if (stat.isDirectory()) {
      const marker = readManagedCopyMarker(input.destDir);
      if (!marker || !isManagedSource(marker.source, input.managedRoots)) return 'skipped';
      if (marker.source === realSource && marker.fingerprint === fingerprint) {
        return 'unchanged';
      }
      replaceKind = 'dir';
    } else {
      return 'skipped';
    }
  }

  const parentDir = path.dirname(input.destDir);
  const baseName = path.basename(input.destDir);
  fs.mkdirSync(parentDir, { recursive: true });
  const tmpDir = path.join(
    parentDir,
    `.${baseName}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`,
  );
  try {
    writeCopyTree(files, tmpDir);
    const marker: ManagedCopyMarker = {
      managedBy: 'paboot',
      kind: 'template-copy',
      source: realSource,
      fingerprint,
    };
    fs.writeFileSync(
      path.join(tmpDir, MANAGED_COPY_MARKER),
      `${JSON.stringify(marker, null, 2)}\n`,
      'utf8',
    );

    if (replaceKind === 'symlink') {
      removeLink(input.destDir);
    } else if (replaceKind === 'dir') {
      fs.rmSync(input.destDir, { recursive: true, force: true });
    }
    fs.renameSync(tmpDir, input.destDir);
    return 'updated';
  } catch (err) {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup failures.
    }
    throw err;
  }
}

/** Remove `dir` only when it is a verified paboot-managed copy under `managedRoots`. */
export function removeManagedCopyDir(dir: string, managedRoots: readonly string[]): boolean {
  if (!isManagedCopyDir(dir, managedRoots)) return false;
  fs.rmSync(dir, { recursive: true, force: true });
  return true;
}
