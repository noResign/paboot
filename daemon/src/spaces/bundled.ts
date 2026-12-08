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

function packageRoot(start: string): string {
  let current = start;
  for (;;) {
    if (fs.existsSync(path.join(current, 'package.json'))) return current;
    const parent = path.dirname(current);
    if (parent === current) throw new Error(`daemon package root not found from ${start}`);
    current = parent;
  }
}
