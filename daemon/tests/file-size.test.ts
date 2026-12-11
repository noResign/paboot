import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const daemonRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceRoot = path.join(daemonRoot, 'src');
const LIMIT = 800;
const ALLOWED = new Set([path.join(sourceRoot, 'types', 'api.ts')]);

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
  it(`keeps every source file at or below ${LIMIT} lines`, () => {
    const oversized = sourceFiles(sourceRoot)
      .filter((file) => !ALLOWED.has(file))
      .map((file) => ({
        file: path.relative(sourceRoot, file),
        lines: fs.readFileSync(file, 'utf8').split('\n').length,
      }))
      .filter((entry) => entry.lines > LIMIT)
      .sort((a, b) => b.lines - a.lines);

    expect(oversized).toEqual([]);
  });
});
