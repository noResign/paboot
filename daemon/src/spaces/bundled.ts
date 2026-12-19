import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Read-only space definitions shipped with the daemon package.
 *
 * Resolve from the nearest package.json so this works from source (`src/`),
 * compiled modules (`dist/spaces/`) and the single-file desktop bundle
 * (`dist/index.js`).
 */
export const BUNDLED_SPACES_DIR = path.join(packageRoot(path.dirname(fileURLToPath(import.meta.url))), 'spaces');

/**
 * Additional space definition directories outside the bundled package:
 * 1. `PABOOT_EXTRA_SPACES_DIRS` (OS path-delimiter separated, e.g. `:` or `;`),
 *    for enterprise or locally developed private spaces.
 * 2. `<dataDir>/custom-spaces`, a drop-in folder under the daemon data root.
 */
export function extraSpaceDirs(dataDir: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const dirs: string[] = [];
  const raw = env['PABOOT_EXTRA_SPACES_DIRS'] ?? '';
  for (const part of raw.split(path.delimiter)) {
    const trimmed = part.trim();
    if (trimmed && !dirs.includes(trimmed)) dirs.push(trimmed);
  }
  const customDir = path.join(dataDir, 'custom-spaces');
  if (!dirs.includes(customDir)) dirs.push(customDir);
  return dirs;
}

function packageRoot(start: string): string {
  let current = start;
  for (;;) {
    if (fs.existsSync(path.join(current, 'package.json'))) return current;
    const parent = path.dirname(current);
    if (parent === current) throw new Error(`daemon package root not found from ${start}`);
    current = parent;
  }
}
