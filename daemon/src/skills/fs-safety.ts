import fs from 'node:fs';
import path from 'node:path';

export function realOrNull(value: string): string | null {
  try {
    return fs.realpathSync(value);
  } catch {
    return null;
  }
}

/**
 * Where a symlink points, resolved relative to its own directory. Works for
 * broken links too, which `realpath` cannot resolve.
 */
export function linkTarget(link: string): string | null {
  try {
    return path.resolve(path.dirname(link), fs.readlinkSync(link));
  } catch {
    return null;
  }
}

export function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

/**
 * Removing a directory link differs by platform: Windows junctions created with
 * `symlink(..., 'junction')` reject `unlink` and must be removed with `rmdir`.
 * We only ever create directory links, so the platform switch is safe.
 */
export function removeLink(link: string): void {
  if (process.platform === 'win32') fs.rmdirSync(link);
  else fs.unlinkSync(link);
}
