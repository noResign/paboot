import fs from 'node:fs/promises';

import { resolvePathAccess } from '../security/path-policy.js';
import type { ToolDescriptor } from '../types.js';
import { isRecord, looksBinary } from './file-utils.js';
import type { ToolCallContext, ToolImplementation, ToolResult } from './types.js';
import { ToolError } from './types.js';

const DEFAULT_MAX_FILE_BYTES = 8 * 1024 * 1024;

export interface EditToolOptions {
  maxFileBytes?: number;
  /** Editing requires the file to have been read this session. */
  wasRead?: (resolvedPath: string) => boolean;
  recordWrite?: (resolvedPath: string) => void;
}

interface SingleEdit {
  oldString: string;
  newString: string;
  replaceAll: boolean;
}

interface EditArgs {
  filePath: string;
  edits: SingleEdit[];
}

/** Exact-substring editor with tolerant line-ending/whitespace fallbacks and batch edits. */
export function createEditTool(options: EditToolOptions = {}): ToolImplementation {
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const descriptor: ToolDescriptor = {
    name: 'Edit',
    title: 'Edit',
    description:
      'Replace one or more strings in a text file. The file must be read first in this session. Pass old_string/new_string for a single edit, or edits[] to apply multiple edits atomically in one call. By default each old_string must match uniquely.',
    inputSchema: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Absolute or cwd-relative file path.' },
        old_string: { type: 'string', description: 'Exact text to replace (single-edit mode).' },
        new_string: { type: 'string', description: 'Replacement text (single-edit mode).' },
        replace_all: {
          type: 'boolean',
          description: 'Replace every occurrence instead of requiring a unique match.',
        },
        edits: {
          type: 'array',
          description: 'Multiple edits to apply sequentially and atomically to the same file.',
          items: {
            type: 'object',
            properties: {
              old_string: { type: 'string', description: 'Exact text to replace.' },
              new_string: { type: 'string', description: 'Replacement text.' },
              replace_all: {
                type: 'boolean',
                description: 'Replace every occurrence instead of requiring a unique match.',
              },
            },
            required: ['old_string', 'new_string'],
            additionalProperties: false,
          },
        },
      },
      required: ['file_path'],
      additionalProperties: false,
    },
    source: { kind: 'native', id: 'builtin' },
    sideEffect: 'write',
    concurrencySafe: false,
    timeoutMs: 30_000,
  };

  return {
    descriptor,
    async call(input: unknown, context: ToolCallContext): Promise<ToolResult> {
      const args = parseEditArgs(input);
      const access = resolvePathAccess({
        policy: context.agent.pathPolicy,
        cwd: context.agent.cwd,
        requestedPath: args.filePath,
        capability: 'write',
      });

      let stat;
      try {
        stat = await fs.stat(access.path);
      } catch {
        throw new ToolError(`file not found: ${args.filePath}`, 'edit_not_found');
      }
      if (!stat.isFile()) throw new ToolError(`not a file: ${args.filePath}`, 'edit_not_file');
      if (stat.size > maxFileBytes) {
        throw new ToolError(
          `file is too large to edit: ${stat.size} bytes (max ${maxFileBytes})`,
          'edit_too_large',
        );
      }
      if (options.wasRead && !options.wasRead(access.path)) {
        throw new ToolError(
          `read the file before editing it: ${args.filePath}`,
          'edit_requires_read',
        );
      }

      const buffer = await fs.readFile(access.path);
      if (looksBinary(buffer)) {
        throw new ToolError(`binary file cannot be edited: ${args.filePath}`, 'edit_binary');
      }
      const original = new TextDecoder('utf-8', { fatal: false }).decode(buffer);

      let current = original;
      let totalReplacements = 0;
      let firstChangedLine: number | null = null;
      let lastChangedLine: number | null = null;

      for (let i = 0; i < args.edits.length; i += 1) {
        const edit = args.edits[i]!;
        const applied = applySingleEdit(current, edit, args.edits.length > 1 ? i + 1 : null);
        current = applied.next;
        totalReplacements += applied.replaced;
        if (firstChangedLine === null || applied.startLine < firstChangedLine) {
          firstChangedLine = applied.startLine;
        }
        if (lastChangedLine === null || applied.endLine > lastChangedLine) {
          lastChangedLine = applied.endLine;
        }
      }

      if (Buffer.byteLength(current, 'utf8') > maxFileBytes) {
        throw new ToolError(`result exceeds the ${maxFileBytes}-byte limit`, 'edit_too_large');
      }

      await fs.writeFile(access.path, current, 'utf8');
      options.recordWrite?.(access.path);

      const header = `Edited ${access.path} (${totalReplacements} replacement${totalReplacements === 1 ? '' : 's'})`;
      const snippet =
        firstChangedLine !== null && lastChangedLine !== null
          ? renderEditSnippet(current, firstChangedLine, lastChangedLine)
          : '';
      return {
        content: snippet ? `${header}\n${snippet}` : header,
        isError: false,
        meta: { path: access.path, replacements: totalReplacements },
      };
    },
  };
}

function parseEditArgs(input: unknown): EditArgs {
  if (!isRecord(input)) throw new ToolError('Edit input must be an object', 'edit_invalid_input');
  const filePath = input['file_path'];
  if (typeof filePath !== 'string' || filePath.trim() === '') {
    throw new ToolError('file_path must be a non-empty string', 'edit_invalid_input');
  }
  const rawEdits = input['edits'];
  if (rawEdits !== undefined) {
    if (!Array.isArray(rawEdits) || rawEdits.length === 0) {
      throw new ToolError('edits must be a non-empty array', 'edit_invalid_input');
    }
    if (input['old_string'] !== undefined || input['new_string'] !== undefined) {
      throw new ToolError('specify either edits[] or old_string/new_string, not both', 'edit_invalid_input');
    }
    return {
      filePath,
      edits: rawEdits.map((entry, idx) => parseSingleEdit(entry, `edits[${idx}]`)),
    };
  }
  return {
    filePath,
    edits: [parseSingleEdit(input, '')],
  };
}

function parseSingleEdit(input: unknown, prefix: string): SingleEdit {
  const label = prefix ? `${prefix}.` : '';
  if (!isRecord(input)) throw new ToolError(`${prefix || 'Edit'} must be an object`, 'edit_invalid_input');
  const oldString = input['old_string'];
  if (typeof oldString !== 'string' || oldString === '') {
    throw new ToolError(`${label}old_string must be a non-empty string`, 'edit_invalid_input');
  }
  const newString = input['new_string'];
  if (typeof newString !== 'string') {
    throw new ToolError(`${label}new_string must be a string`, 'edit_invalid_input');
  }
  if (oldString === newString) {
    throw new ToolError(`${label}old_string and new_string are identical`, 'edit_no_change');
  }
  const replaceAll = input['replace_all'];
  if (replaceAll !== undefined && typeof replaceAll !== 'boolean') {
    throw new ToolError(`${label}replace_all must be a boolean`, 'edit_invalid_input');
  }
  return { oldString, newString, replaceAll: replaceAll === true };
}

function applySingleEdit(
  text: string,
  edit: SingleEdit,
  editIndex: number | null,
): { next: string; replaced: number; startLine: number; endLine: number } {
  const prefix = editIndex !== null ? `edit #${editIndex}: ` : '';

  // Pass 1: exact substring match on the raw file text.
  const exactOffsets = findAllOffsets(text, edit.oldString);
  if (exactOffsets.length > 0) {
    if (exactOffsets.length > 1 && !edit.replaceAll) {
      const lines = exactOffsets.slice(0, 8).map((o) => lineNumberAt(text, o)).join(', ');
      throw new ToolError(
        `${prefix}old_string matches ${exactOffsets.length} places (lines ${lines}); provide more context or set replace_all`,
        'edit_multiple_matches',
      );
    }
    const startLine = lineNumberAt(text, exactOffsets[0]!);
    const next = edit.replaceAll
      ? text.split(edit.oldString).join(edit.newString)
      : text.slice(0, exactOffsets[0]!) + edit.newString + text.slice(exactOffsets[0]! + edit.oldString.length);
    const endLine = startLine + Math.max(0, edit.newString.split(/\r?\n/).length - 1);
    return { next, replaced: edit.replaceAll ? exactOffsets.length : 1, startLine, endLine };
  }

  // Pass 2: CRLF/LF-normalized match mapped back to exact raw byte ranges so
  // untouched lines keep their original line endings even in mixed-EOL files.
  const normOld = edit.oldString.replace(/\r\n/g, '\n');
  const normNew = edit.newString.replace(/\r\n/g, '\n');
  const eolMatches = findNormalizedRanges(text, normOld, edit.oldString.includes('\r'));
  if (eolMatches.length > 0) {
    return applyRanges(text, eolMatches, normNew, edit.replaceAll, prefix);
  }

  // Pass 3: line-level trailing-whitespace-tolerant match directly on raw line
  // offsets (preserves indentation, supports replace_all, never rewrites other lines).
  const lineMatches = matchByLines(text, normOld, (line) => line.trimEnd());
  if (lineMatches.length > 0) {
    return applyRanges(text, lineMatches, normNew, edit.replaceAll, prefix);
  }

  // No match: give the model the closest candidate lines so it can recover in one step.
  const hints = findClosestLines(text, normOld);
  const hintBlock = hints.length > 0 ? `\nClosest lines in file:\n${hints.join('\n')}` : '';
  throw new ToolError(`${prefix}old_string was not found${hintBlock}`, 'edit_not_found');
}

interface MatchRange {
  startIdx: number;
  endIdx: number;
  startLine: number;
}

function applyRanges(
  text: string,
  matches: readonly MatchRange[],
  normNew: string,
  replaceAll: boolean,
  prefix: string,
): { next: string; replaced: number; startLine: number; endLine: number } {
  if (matches.length > 1 && !replaceAll) {
    const lines = matches.slice(0, 8).map((m) => m.startLine).join(', ');
    throw new ToolError(
      `${prefix}old_string matches ${matches.length} places (lines ${lines}); provide more context or set replace_all`,
      'edit_multiple_matches',
    );
  }
  const targets = replaceAll ? matches : [matches[0]!];
  const newLines = normNew.split('\n').length;
  let next = text;
  // Apply from back to front so earlier offsets stay valid.
  let lineDeltaBeforeLast = 0;
  for (let i = targets.length - 1; i >= 0; i -= 1) {
    const { startIdx, endIdx } = targets[i]!;
    const slice = text.slice(startIdx, endIdx);
    const localEol = detectLocalEol(text, slice, startIdx, endIdx);
    const replacement = localEol === '\r\n' ? normNew.replace(/\n/g, '\r\n') : normNew;
    next = next.slice(0, startIdx) + replacement + next.slice(endIdx);
    if (i < targets.length - 1) {
      const oldLines = slice.replace(/\r\n/g, '\n').split('\n').length;
      lineDeltaBeforeLast += newLines - oldLines;
    }
  }
  const startLine = targets[0]!.startLine;
  const lastTarget = targets[targets.length - 1]!;
  const endLine = lastTarget.startLine + lineDeltaBeforeLast + Math.max(0, newLines - 1);
  return { next, replaced: targets.length, startLine, endLine };
}

/** Pick CRLF only when the matched slice (or its immediately adjoining EOL) uses CRLF. */
function detectLocalEol(fullText: string, slice: string, startIdx: number, endIdx: number): '\r\n' | '\n' {
  if (slice.includes('\r\n')) return '\r\n';
  if (slice.includes('\n')) return '\n';
  if (fullText.slice(endIdx, endIdx + 2) === '\r\n') return '\r\n';
  if (startIdx >= 2 && fullText.slice(startIdx - 2, startIdx) === '\r\n') return '\r\n';
  return '\n';
}

function findNormalizedRanges(
  rawText: string,
  normNeedle: string,
  oldHadCr: boolean,
): MatchRange[] {
  if (normNeedle.length === 0) return [];
  // Build LF-normalized string along with each normalized index's raw offset.
  let normText = '';
  const rawOffsets: number[] = [];
  for (let i = 0; i < rawText.length; i += 1) {
    if (rawText.charCodeAt(i) === 13 && rawText.charCodeAt(i + 1) === 10) {
      normText += '\n';
      rawOffsets.push(i);
      i += 1;
    } else {
      normText += rawText[i]!;
      rawOffsets.push(i);
    }
  }
  rawOffsets.push(rawText.length);

  if (normText === rawText && !oldHadCr) return [];

  const matches: MatchRange[] = [];
  let pos = normText.indexOf(normNeedle);
  let lineCursor = 0;
  let currentLine = 1;
  while (pos !== -1) {
    while (lineCursor < pos) {
      if (normText.charCodeAt(lineCursor) === 10) currentLine += 1;
      lineCursor += 1;
    }
    const startIdx = rawOffsets[pos]!;
    const endIdx = rawOffsets[pos + normNeedle.length]!;
    matches.push({ startIdx, endIdx, startLine: currentLine });
    pos = normText.indexOf(normNeedle, pos + normNeedle.length);
  }
  return matches;
}

function findAllOffsets(text: string, needle: string): number[] {
  const offsets: number[] = [];
  let index = text.indexOf(needle);
  while (index !== -1) {
    offsets.push(index);
    index = text.indexOf(needle, index + needle.length);
  }
  return offsets;
}

function lineNumberAt(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

interface RawLine {
  content: string;
  start: number;
  end: number;
  /** End offset including the trailing EOL (`\r\n` or `\n`), or `end` on the final line. */
  endWithEol: number;
}

function splitRawLines(text: string): RawLine[] {
  const lines: RawLine[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      const end = i > start && text.charCodeAt(i - 1) === 13 ? i - 1 : i;
      lines.push({ content: text.slice(start, end), start, end, endWithEol: i + 1 });
      start = i + 1;
    }
  }
  lines.push({ content: text.slice(start), start, end: text.length, endWithEol: text.length });
  return lines;
}

function matchByLines(
  rawText: string,
  normNeedle: string,
  normalize: (line: string) => string,
): MatchRange[] {
  const hasTrailingNewline = normNeedle.endsWith('\n');
  const trimmedNeedle = hasTrailingNewline ? normNeedle.slice(0, -1) : normNeedle;
  if (trimmedNeedle.length === 0) return [];
  const needleLines = trimmedNeedle.split('\n');
  const normNeedleLines = needleLines.map(normalize);
  const lines = splitRawLines(rawText);
  const matches: MatchRange[] = [];
  let i = 0;
  while (i <= lines.length - needleLines.length) {
    let ok = true;
    for (let j = 0; j < needleLines.length; j += 1) {
      if (normalize(lines[i + j]!.content) !== normNeedleLines[j]) {
        ok = false;
        break;
      }
    }
    if (ok) {
      const first = lines[i]!;
      const last = lines[i + needleLines.length - 1]!;
      if (hasTrailingNewline && last.endWithEol === last.end) {
        // Needle demanded a trailing newline, but this line is EOF without one.
        i += 1;
        continue;
      }
      matches.push({
        startIdx: first.start,
        endIdx: hasTrailingNewline ? last.endWithEol : last.end,
        startLine: i + 1,
      });
      i += needleLines.length;
    } else {
      i += 1;
    }
  }
  return matches;
}

function findClosestLines(text: string, needle: string): string[] {
  const anchor = needle
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length >= 4);
  if (!anchor) return [];
  const probe = anchor.toLowerCase();
  const tokens = probe.split(/\W+/).filter((t) => t.length >= 3);
  const lines = text.split(/\r?\n/);
  const scored: Array<{ lineNo: number; score: number; text: string }> = [];
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i]!;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    let score = 0;
    if (lower.includes(probe) || probe.includes(lower)) {
      score = 100;
    } else if (tokens.length > 0) {
      let hits = 0;
      for (const token of tokens) {
        if (lower.includes(token)) hits += 1;
      }
      score = Math.round((hits / tokens.length) * 60);
    }
    if (score >= 40) {
      scored.push({ lineNo: i + 1, score, text: raw.slice(0, 140) });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.lineNo - b.lineNo);
  return scored.slice(0, 3).map((item) => `  L${item.lineNo}: ${item.text}`);
}

function renderEditSnippet(text: string, startLine: number, endLine: number): string {
  const lines = text.split(/\r?\n/);
  const from = Math.max(1, startLine - 1);
  const to = Math.min(lines.length, Math.min(endLine + 1, from + 11));
  const out: string[] = [];
  for (let lineNo = from; lineNo <= to; lineNo += 1) {
    out.push(`${String(lineNo).padStart(6, ' ')}→${(lines[lineNo - 1] ?? '').slice(0, 200)}`);
  }
  return out.join('\n');
}
