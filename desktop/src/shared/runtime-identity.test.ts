import { describe, expect, it } from 'vitest';
import { sortRuntimes } from './runtime-identity';

describe('sortRuntimes', () => {
  it('puts builtin first and preserves the registry order for the rest', () => {
    const items = [
      { id: 'claude' },
      { id: 'codex' },
      { id: 'builtin' },
      { id: 'deepseek' },
      { id: 'antigravity' },
    ];
    expect(sortRuntimes(items).map((item) => item.id)).toEqual([
      'builtin',
      'claude',
      'codex',
      'deepseek',
      'antigravity',
    ]);
  });

  it('returns a new array and leaves a builtin-less list unchanged', () => {
    const items = [{ id: 'codex' }, { id: 'claude' }];
    const sorted = sortRuntimes(items);
    expect(sorted.map((item) => item.id)).toEqual(['codex', 'claude']);
    expect(sorted).not.toBe(items);
    expect(items.map((item) => item.id)).toEqual(['codex', 'claude']);
  });
});
