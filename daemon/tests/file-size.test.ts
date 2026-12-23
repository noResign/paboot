import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const daemonRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceRoot = path.join(daemonRoot, 'src');

// Graded thresholds instead of a single hard cap: refactors often need a
// temporary intermediate state above 800 lines, and failing immediately pushes
// people into meaningless helper moves just to green the check. 801-1000 warns
// without blocking; above 1000 is a hard failure.
const SOFT_LIMIT = 800;
const HARD_LIMIT = 1000;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

describe('source file size', () => {
  it(`hard-fails above ${HARD_LIMIT} lines and warns above ${SOFT_LIMIT} lines`, () => {
    const oversized = sourceFiles(sourceRoot)
      .map((file) => ({
        file: path.relative(sourceRoot, file),
        lines: fs.readFileSync(file, 'utf8').split('\n').length,
      }))
      .filter((entry) => entry.lines > SOFT_LIMIT)
      .sort((a, b) => b.lines - a.lines);

    const warned = oversized.filter((entry) => entry.lines <= HARD_LIMIT);
    const failed = oversized.filter((entry) => entry.lines > HARD_LIMIT);

    if (warned.length > 0) {
      const details = warned
        .map(
          (entry) =>
            `  - ${entry.file}: ${entry.lines} lines (+${entry.lines - SOFT_LIMIT} over ${SOFT_LIMIT})`,
        )
        .join('\n');
      console.warn(
        `[file-size] ${warned.length} file(s) exceed the ${SOFT_LIMIT}-line soft limit ` +
          `but are below the ${HARD_LIMIT}-line hard limit; this does not block, ` +
          `but please evaluate extracting modules or registering the exception:\n${details}`,
      );
    }

    expect(failed.map((entry) => `${entry.file}: ${entry.lines} lines`)).toEqual([]);
  });
});
