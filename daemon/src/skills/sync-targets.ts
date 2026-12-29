import fs from 'node:fs';
import path from 'node:path';

import { isInside, realOrNull } from './fs-safety.js';
import { SKILL_ID_PATTERN } from './registry.js';
import { skillScopeDir, type SkillScope } from './roots.js';
import { SkillError } from './service.js';

import { SKILL_RUNTIMES, type SkillRuntime } from './types.js';

export type SkillTargetRuntime = SkillRuntime;

export const SKILL_TARGET_RUNTIMES: readonly SkillTargetRuntime[] = SKILL_RUNTIMES;

/** Sidecar inside the skill directory; a dotfile so bundle listing ignores it. */
const SYNC_FILE = '.runtime-sync.json';

function syncFilePath(scope: SkillScope, id: string): string {
  return path.join(skillScopeDir(scope), id, SYNC_FILE);
}

const VALID_RUNTIMES = new Set<string>(SKILL_TARGET_RUNTIMES);

function normalize(value: unknown): SkillTargetRuntime[] {
  if (!Array.isArray(value)) return [...SKILL_TARGET_RUNTIMES];
  const seen = new Set<SkillTargetRuntime>();
  for (const item of value) {
    if (typeof item === 'string' && VALID_RUNTIMES.has(item)) {
      seen.add(item as SkillTargetRuntime);
    }
  }
  return SKILL_TARGET_RUNTIMES.filter((runtime) => seen.has(runtime));
}

/**
 * Runtimes this skill is linked into. No sidecar (the default) means all
 * supported runtimes; an explicit empty list means "paboot only" and is preserved.
 */
export function readSkillRuntimes(scope: SkillScope, id: string): SkillTargetRuntime[] {
  if (!SKILL_ID_PATTERN.test(id)) return [];
  let raw: string;
  try {
    raw = fs.readFileSync(syncFilePath(scope, id), 'utf8');
  } catch {
    return [...SKILL_TARGET_RUNTIMES];
  }
  try {
    const parsed = JSON.parse(raw) as { runtimes?: unknown };
    return normalize(parsed.runtimes);
  } catch {
    return [...SKILL_TARGET_RUNTIMES];
  }
}

export function writeSkillRuntimes(
  scope: SkillScope,
  id: string,
  runtimes: readonly unknown[],
): SkillTargetRuntime[] {
  if (!SKILL_ID_PATTERN.test(id)) {
    throw new SkillError(
      'skill id must match ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$',
      'invalid_skill_id',
      400,
    );
  }
  const scopeDir = skillScopeDir(scope);
  const dir = path.join(scopeDir, id);
  const file = path.join(dir, SYNC_FILE);
  if (!isInside(scopeDir, file)) {
    throw new SkillError('unsafe skill path', 'skill_io', 400);
  }
  assertNotSymlink(scopeDir, 'skill root');
  assertNotSymlink(dir, 'skill directory');
  assertNotSymlink(file, 'skill sync file');
  const normalized = normalize(runtimes);
  fs.mkdirSync(dir, { recursive: true });
  const realScope = realOrNull(scopeDir);
  const realDir = realOrNull(dir);
  if (realScope === null || realDir === null || !isInside(realScope, realDir)) {
    throw new SkillError('skill directory escapes the scope', 'skill_io', 400);
  }
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ runtimes: normalized }, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
  return normalized;
}

function assertNotSymlink(target: string, label: string): void {
  try {
    if (fs.lstatSync(target).isSymbolicLink()) {
      throw new SkillError(`${label} is a symlink`, 'skill_io', 400);
    }
  } catch (err) {
    if (err instanceof SkillError) throw err;
    // ENOENT: nothing to guard yet.
  }
}
