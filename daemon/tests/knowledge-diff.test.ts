import { describe, expect, it } from 'vitest';
import { diffLines } from '../src/knowledge/diff';
import { parsePlanProgress, togglePlanTask } from '../src/knowledge/progress';

describe('diffLines', () => {
  it('returns no hunks for identical content', () => {
    const diff = diffLines('# Plan\n\n- one\n', '# Plan\n\n- one\n');
    expect(diff).toEqual({ additions: 0, deletions: 0, hunks: [] });
  });

  it('reports a changed line with context', () => {
    const diff = diffLines('a\nb\nc\n', 'a\nB\nc\n');
    expect(diff.additions).toBe(1);
    expect(diff.deletions).toBe(1);
    expect(diff.hunks).toHaveLength(1);
    expect(diff.hunks[0]!.lines).toContain('-b');
    expect(diff.hunks[0]!.lines).toContain('+B');
    expect(diff.hunks[0]!.lines).toContain(' a');
    expect(diff.hunks[0]!.lines).toContain(' c');
  });

  it('handles pure insertions and deletions', () => {
    const added = diffLines('a\nc\n', 'a\nb\nc\n');
    expect(added.additions).toBe(1);
    expect(added.deletions).toBe(0);
    expect(added.hunks[0]!.lines).toContain('+b');

    const removed = diffLines('a\nb\nc\n', 'a\nc\n');
    expect(removed.deletions).toBe(1);
    expect(removed.hunks[0]!.lines).toContain('-b');
  });

  it('diffs CJK lines without mangling them', () => {
    const diff = diffLines('第一行\n第二行\n', '第一行\n第二行改\n');
    expect(diff.hunks[0]!.lines).toContain('-第二行');
    expect(diff.hunks[0]!.lines).toContain('+第二行改');
  });

  it('treats a trailing newline as presentation, not a line', () => {
    expect(diffLines('a\nb', 'a\nb\n').hunks).toEqual([]);
  });
});

describe('plan progress', () => {
  it('parses checkbox stages', () => {
    const progress = parsePlanProgress('- [ ] one\n  - [x] two\n* [X] three\n- plain');
    expect(progress).not.toBeNull();
    expect(progress!.done).toBe(2);
    expect(progress!.total).toBe(3);
    expect(progress!.tasks.map((task) => task.text)).toEqual(['one', 'two', 'three']);
  });

  it('toggles only the requested stage', () => {
    const body = '- [ ] one\n- [ ] two';
    const next = togglePlanTask(body, 1, true);
    expect(next).toBe('- [ ] one\n- [x] two');
    expect(togglePlanTask(body, 5, true)).toBeNull();
    expect(togglePlanTask(body, 0, false)).toBe(body);
  });

  it('ignores task syntax inside fenced code blocks', () => {
    const body = [
      '- [ ] real',
      '',
      '```md',
      '- [ ] example only',
      '```',
      '',
      '~~~~',
      '- [x] tilde example',
      '~~~~',
      '- [ ] last',
    ].join('\n');
    const progress = parsePlanProgress(body);
    expect(progress?.tasks.map((task) => task.text)).toEqual(['real', 'last']);
    expect(togglePlanTask(body, 1, true)).toContain('- [x] last');
    expect(togglePlanTask(body, 1, true)).toContain('- [ ] example only');
  });
});
