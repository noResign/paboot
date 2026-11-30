import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { isInside } from './fs-safety.js';
import { SkillRegistry, SKILL_ID_PATTERN } from './registry.js';
import { skillScopeDir, type SkillScope } from './roots.js';
import type { LoadedSkill, SkillManifest } from './types.js';

const MAX_SKILL_FILE_BYTES = 256 * 1024;

export type { SkillScope } from './roots.js';

export type SkillErrorCode =
  | 'invalid_skill_id'
  | 'invalid_skill'
  | 'skill_not_found'
  | 'skill_too_large'
  | 'skill_io'
  | 'invalid_skill_runtime'
  | 'skill_managed_by_paboot'
  | 'skill_exists'
  | 'invalid_skill_zip';

export class SkillError extends Error {
  constructor(
    message: string,
    readonly code: SkillErrorCode,
    readonly status: number,
  ) {
    super(message);
    this.name = 'SkillError';
  }
}

export interface SkillFileInput {
  /** `references/<name>.md` or `scripts/<name>.<ext>`; no nesting, no `..`. */
  path: string;
  content: string;
}

export interface SkillWriteInput {
  name?: string;
  description: string;
  whenToUse?: string;
  allowedTools?: string[];
  body: string;
  /** Supplementary text files to write next to SKILL.md. */
  files?: SkillFileInput[];
}

const BUNDLE_FILE_RE = /^(references|scripts)\/[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
const MAX_BUNDLE_FILES = 64;
const MAX_BUNDLE_FILE_BYTES = 256 * 1024;
const MAX_BUNDLE_TOTAL_BYTES = 2 * 1024 * 1024;

function registryFor(scope: SkillScope): SkillRegistry {
  return new SkillRegistry([
    { source: scope.kind === 'workspace' ? 'workspace' : 'user', path: skillScopeDir(scope) },
  ]);
}

export function listSkills(scope: SkillScope): SkillManifest[] {
  return registryFor(scope).list();
}

export function getSkill(scope: SkillScope, id: string): LoadedSkill | null {
  return registryFor(scope).load(id);
}

/**
 * Create or replace `<scope>/<id>/SKILL.md`. Writes atomically (temp + rename)
 * and never follows a symlinked skill directory outside the managed root.
 */
export function upsertSkill(scope: SkillScope, id: string, input: SkillWriteInput): LoadedSkill {
  assertSkillId(id);
  const root = skillScopeDir(scope);
  fs.mkdirSync(root, { recursive: true });
  if (fs.lstatSync(root).isSymbolicLink()) {
    throw new SkillError('skill root is a symlink', 'skill_io', 500);
  }
  const dir = path.join(root, id);
  let dirStat: fs.Stats | null = null;
  try {
    dirStat = fs.lstatSync(dir);
  } catch {
    dirStat = null;
  }
  if (dirStat?.isSymbolicLink()) {
    throw new SkillError('skill directory is a symlink', 'skill_io', 400);
  }
  if (dirStat && !dirStat.isDirectory()) {
    throw new SkillError('skill path exists and is not a directory', 'skill_io', 400);
  }
  fs.mkdirSync(dir, { recursive: true });

  const target = path.join(dir, 'SKILL.md');
  try {
    if (fs.lstatSync(target).isSymbolicLink()) {
      throw new SkillError('SKILL.md is a symlink', 'skill_io', 400);
    }
  } catch (err) {
    if (err instanceof SkillError) throw err;
    // ENOENT is expected for a new skill.
  }

  // Preserve frontmatter keys this editor does not manage (version, metadata,
  // …), so editing an imported bundle does not strip third-party metadata.
  const existingRaw = readTextIfFile(target);
  const content = renderSkillDocument(id, input, existingRaw ?? undefined);
  if (Buffer.byteLength(content, 'utf8') > MAX_SKILL_FILE_BYTES) {
    throw new SkillError(`skill exceeds ${MAX_SKILL_FILE_BYTES} bytes`, 'skill_too_large', 413);
  }

  // Validate supporting files before touching SKILL.md: a bad bundle must not
  // leave the skill half-updated.
  const preparedFiles = input.files ? prepareBundleFiles(dir, input.files) : null;

  const tmp = path.join(dir, `.SKILL.md.${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, target);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // best effort
    }
    throw new SkillError(
      `failed to write skill: ${err instanceof Error ? err.message : String(err)}`,
      'skill_io',
      500,
    );
  }

  if (preparedFiles) commitBundleFiles(preparedFiles);

  const saved = registryFor(scope).load(id);
  if (!saved) throw new SkillError('skill was written but cannot be parsed', 'skill_io', 500);
  return saved;
}

function readTextIfFile(file: string): string | null {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > MAX_SKILL_FILE_BYTES) return null;
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

interface PreparedBundleFile {
  relative: string;
  target: string;
  content: string;
}

function prepareBundleFiles(
  dir: string,
  files: readonly SkillFileInput[],
): PreparedBundleFile[] {
  if (files.length > MAX_BUNDLE_FILES) {
    throw new SkillError(`too many bundle files (max ${MAX_BUNDLE_FILES})`, 'invalid_skill', 400);
  }
  let total = 0;
  const prepared = files.map((file) => {
    const relative = file.path.trim().replace(/\\/g, '/');
    if (!BUNDLE_FILE_RE.test(relative)) {
      throw new SkillError(`unsupported bundle path: ${file.path}`, 'invalid_skill', 400);
    }
    const bytes = Buffer.byteLength(file.content, 'utf8');
    if (bytes > MAX_BUNDLE_FILE_BYTES) {
      throw new SkillError(`${relative} is too large`, 'skill_too_large', 413);
    }
    total += bytes;
    const target = path.join(dir, relative);
    if (!isInside(dir, target)) {
      throw new SkillError('bundle path escapes the skill directory', 'invalid_skill', 400);
    }
    assertNotSymlink(path.dirname(target), `${file.path} parent`);
    assertNotSymlink(target, file.path);
    return { relative, target, content: file.content };
  });
  if (total > MAX_BUNDLE_TOTAL_BYTES) {
    throw new SkillError('bundle files are too large in total', 'skill_too_large', 413);
  }
  return prepared;
}

function commitBundleFiles(files: readonly PreparedBundleFile[]): void {
  for (const file of files) {
    fs.mkdirSync(path.dirname(file.target), { recursive: true });
    fs.writeFileSync(file.target, file.content, 'utf8');
  }
}

function assertNotSymlink(target: string, label: string): void {
  try {
    if (fs.lstatSync(target).isSymbolicLink()) {
      throw new SkillError(`${label} is a symlink`, 'skill_io', 400);
    }
  } catch (err) {
    if (err instanceof SkillError) throw err;
    // ENOENT: nothing there yet.
  }
}

/** Everything under the skill directory, for the detail view. */
export function listSkillFiles(scope: SkillScope, id: string): Array<{ path: string; size: number }> {
  assertSkillId(id);
  const dir = path.join(skillScopeDir(scope), id);
  const out: Array<{ path: string; size: number }> = [];
  const walk = (current: string, prefix: string, depth: number): void => {
    if (depth > 4 || out.length >= 500) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.')) continue;
      const absolute = path.join(current, entry.name);
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(absolute, relative, depth + 1);
      } else if (entry.isFile()) {
        try {
          out.push({ path: relative, size: fs.statSync(absolute).size });
        } catch {
          // vanished between readdir and stat
        }
      }
    }
  };
  walk(dir, '', 0);
  return out;
}

export function deleteSkill(scope: SkillScope, id: string): boolean {
  assertSkillId(id);
  const dir = path.join(skillScopeDir(scope), id);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(dir);
  } catch {
    return false;
  }
  if (stat.isSymbolicLink()) {
    throw new SkillError('skill directory is a symlink', 'skill_io', 400);
  }
  if (!stat.isDirectory()) return false;
  fs.rmSync(dir, { recursive: true, force: true });
  return true;
}

function assertSkillId(id: string): void {
  if (!SKILL_ID_PATTERN.test(id)) {
    throw new SkillError(
      'skill id must match ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$',
      'invalid_skill_id',
      400,
    );
  }
}

function renderSkillDocument(
  id: string,
  input: SkillWriteInput,
  existingRaw?: string,
): string {
  const description = singleLine(input.description);
  if (!description) {
    throw new SkillError('description is required', 'invalid_skill', 400);
  }
  const body = input.body.trim();
  if (!body) throw new SkillError('body is required', 'invalid_skill', 400);

  const name = singleLine(input.name ?? '') || id;
  const lines = ['---', `name: ${name}`, `description: ${description}`];

  const managed = new Set(['name', 'description']);
  const whenToUse = singleLine(input.whenToUse ?? '');
  if (input.whenToUse !== undefined) managed.add('when-to-use');
  if (whenToUse) lines.push(`when-to-use: ${whenToUse}`);
  if (input.allowedTools !== undefined) managed.add('allowed-tools');
  const allowedTools = (input.allowedTools ?? []).map(singleLine).filter(Boolean);
  if (allowedTools.length > 0) lines.push(`allowed-tools: ${allowedTools.join(', ')}`);

  if (existingRaw) {
    for (const line of preservedFrontmatterLines(existingRaw, managed)) lines.push(line);
  }
  lines.push('---', '', body, '');
  return lines.join('\n');
}

/**
 * Keep every frontmatter line this editor does not own (version, metadata,
 * nested requires, …). Managed keys are dropped together with their indented
 * continuation lines so a YAML block list cannot leave orphans behind.
 */
function preservedFrontmatterLines(raw: string, managed: ReadonlySet<string>): string[] {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw);
  if (!match) return [];
  const kept: string[] = [];
  let skipping = false;
  for (const line of match[1]!.split(/\r?\n/)) {
    const top = /^([A-Za-z0-9_-]+)\s*:/.exec(line);
    if (top) {
      const key = top[1]!.toLowerCase().replace(/_/g, '-');
      skipping =
        managed.has(key) ||
        (key === 'whentouse' && managed.has('when-to-use')) ||
        (key === 'allowedtools' && managed.has('allowed-tools'));
      if (skipping) continue;
      kept.push(line);
      continue;
    }
    if (skipping) {
      if (/^\s/.test(line)) continue;
      skipping = false;
    }
    kept.push(line);
  }
  while (kept.length > 0 && kept[kept.length - 1]!.trim() === '') kept.pop();
  return kept;
}

/** Header fields are one line each; collapse whitespace so a stray newline cannot inject keys. */
function singleLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}
