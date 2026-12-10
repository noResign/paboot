/**
 * Minimal line diff for plan versions.
 *
 * Plan documents are markdown and small enough for an LCS table; the cap keeps
 * a pathological 10k-line plan from allocating hundreds of MB. Beyond the cap
 * we degrade to "whole document replaced", which is honest and still renders.
 */

export type DiffOpType = ' ' | '-' | '+';

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** Lines carry their own prefix, so the client only styles by first char. */
  lines: string[];
}

export interface LineDiff {
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
}

const MAX_CELLS = 4_000_000;
const CONTEXT = 3;

function toLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function diffOps(a: string[], b: string[]): { type: DiffOpType; text: string }[] {
  const n = a.length;
  const m = b.length;
  if (n === 0) return b.map((text) => ({ type: '+' as const, text }));
  if (m === 0) return a.map((text) => ({ type: '-' as const, text }));
  if (n * m > MAX_CELLS) {
    return [
      ...a.map((text) => ({ type: '-' as const, text })),
      ...b.map((text) => ({ type: '+' as const, text })),
    ];
  }

  const stride = m + 1;
  const dp = new Int32Array((n + 1) * stride);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i * stride + j] =
        a[i] === b[j]
          ? dp[(i + 1) * stride + j + 1]! + 1
          : Math.max(dp[(i + 1) * stride + j]!, dp[i * stride + j + 1]!);
    }
  }
  const ops: { type: DiffOpType; text: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ type: ' ', text: a[i]! });
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + j + 1]!) {
      ops.push({ type: '-', text: a[i]! });
      i += 1;
    } else {
      ops.push({ type: '+', text: b[j]! });
      j += 1;
    }
  }
  while (i < n) ops.push({ type: '-', text: a[i++]! });
  while (j < m) ops.push({ type: '+', text: b[j++]! });
  return ops;
}

export function diffLines(oldText: string, newText: string): LineDiff {
  const ops = diffOps(toLines(oldText), toLines(newText));
  const additions = ops.filter((op) => op.type === '+').length;
  const deletions = ops.filter((op) => op.type === '-').length;
  if (additions === 0 && deletions === 0) return { additions: 0, deletions: 0, hunks: [] };

  // Starts for every op, so a hunk's header can be computed from the slice.
  const oldBefore = new Array<number>(ops.length);
  const newBefore = new Array<number>(ops.length);
  let oldNo = 1;
  let newNo = 1;
  for (let index = 0; index < ops.length; index += 1) {
    oldBefore[index] = oldNo;
    newBefore[index] = newNo;
    const op = ops[index]!;
    if (op.type !== '+') oldNo += 1;
    if (op.type !== '-') newNo += 1;
  }

  const changeIndices: number[] = [];
  for (let index = 0; index < ops.length; index += 1) {
    if (ops[index]!.type !== ' ') changeIndices.push(index);
  }
  if (changeIndices.length === 0) return { additions: 0, deletions: 0, hunks: [] };

  const groups: Array<[number, number]> = [];
  let start = changeIndices[0]!;
  let end = start;
  for (let index = 1; index < changeIndices.length; index += 1) {
    const next = changeIndices[index]!;
    if (next - end <= CONTEXT * 2) {
      end = next;
    } else {
      groups.push([start, end]);
      start = next;
      end = next;
    }
  }
  groups.push([start, end]);

  const hunks: DiffHunk[] = [];
  for (const [first, last] of groups) {
    const from = Math.max(0, first - CONTEXT);
    const to = Math.min(ops.length - 1, last + CONTEXT);
    let oldLines = 0;
    let newLines = 0;
    const lines: string[] = [];
    for (let index = from; index <= to; index += 1) {
      const op = ops[index]!;
      lines.push(`${op.type}${op.text}`);
      if (op.type !== '+') oldLines += 1;
      if (op.type !== '-') newLines += 1;
    }
    const oldStart = oldBefore[from]!;
    const newStart = newBefore[from]!;
    hunks.push({
      oldStart: oldLines === 0 ? Math.max(0, oldStart - 1) : oldStart,
      oldLines,
      newStart: newLines === 0 ? Math.max(0, newStart - 1) : newStart,
      newLines,
      lines,
    });
  }
  return { additions, deletions, hunks };
}
