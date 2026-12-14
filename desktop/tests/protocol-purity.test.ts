import fs from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bareSpecifiers, runtimeSpecifiers } from './specifiers';

const CONTRACT_ROOT = resolve(import.meta.dirname, '../../daemon/src/types');
const CONTRACT = resolve(CONTRACT_ROOT, 'api.ts');
const CONTRACT_DIR = resolve(CONTRACT_ROOT, 'api');

function contractFiles(): string[] {
  const modules = fs
    .readdirSync(CONTRACT_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => resolve(CONTRACT_DIR, entry.name))
    .sort();
  return [CONTRACT, ...modules];
}

describe('protocol contract purity', () => {
  it('is importable as types without pulling in Node or Express', () => {
    // The desktop app imports these types through `@noresign/paboot/protocol`.
    // The moment any contract module (the barrel or a domain file under
    // `types/api/`) gains a runtime import (node:*, express), consuming it
    // would drag server code into a client bundle. This is the one guard that
    // makes the type-only import safe.
    const specifiers = contractFiles().flatMap((file) => runtimeSpecifiers(file));
    expect(bareSpecifiers(specifiers)).toEqual([]);
  });
});
