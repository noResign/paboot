import fs from 'node:fs';
import path from 'node:path';

import { runtimeSkillRoots, type RuntimeHomes } from './apply.js';
import { isInside, linkTarget, realOrNull, removeLink } from './fs-safety.js';
import { isManagedCopyDir } from './managed-copy.js';
import { parseSkillDocument, SKILL_ID_PATTERN } from './registry.js';
import { skillScopeDir, type SkillScope } from './roots.js';
import { SkillError } from './service.js';
import { SKILL_RUNTIMES, type SkillRuntime } from './types.js';

export type { SkillRuntime } from './types.js';

export interface RuntimeSkillEntry {
  runtime: SkillRuntime;
  id: string;
  name: string;
  description: string;
  whenToUse?: string;
  /** Directory or flat `<id>.md` inside the runtime's skills root. */
  path: string;
  layout: 'dir' | 'file';
  symlink: boolean;
  /** Link created by paboot; delete it from the paboot list, not here. */
  managedByPaboot: boolean;
}

const MAX_FILE_BYTES = 256 * 1024;
const MAX_ENTRIES = 1_000;
const RUNTIMES: readonly SkillRuntime[] = SKILL_RUNTIMES;

interface ParsedEntry {
  id: string;
  name: string;
  description: string;
  whenToUse?: string;
  layout: 'dir' | 'file';
}

function readEntry(abs: string, entryName: string): ParsedEntry | null {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(abs); // follows symlinks
  } catch {
    return null;
  }

  if (stat.isDirectory()) {
    if (!SKILL_ID_PATTERN.test(entryName)) return null;
    return parseFile(path.join(abs, 'SKILL.md'), entryName, 'dir');
  }
  if (!stat.isFile() || !entryName.toLowerCase().endsWith('.md')) return null;
  const id = entryName.slice(0, -3);
  if (!SKILL_ID_PATTERN.test(id)) return null;
  return parseFile(abs, id, 'file');
}

function parseFile(file: string, id: string, layout: 'dir' | 'file'): ParsedEntry | null {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null;
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const parsed = parseSkillDocument(raw);
  if (!parsed) return null;
  return {
    id,
    name: parsed.name || id,
    description: parsed.description,
    ...(parsed.whenToUse ? { whenToUse: parsed.whenToUse } : {}),
    layout,
  };
}

function resolveManagedRoots(scope: SkillScope, extraManagedRoots?: readonly string[]): string[] {
  const roots: string[] = [];
  const scopeReal = realOrNull(skillScopeDir(scope));
  if (scopeReal) roots.push(scopeReal);
  for (const dir of extraManagedRoots ?? []) {
    const real = realOrNull(dir);
    if (real && !roots.includes(real)) roots.push(real);
  }
  return roots;
}

/**
 * Every skill each runtime would discover in its own root, including skills
 * installed by other tools. paboot-created links are flagged so the UI can
 * refuse to delete them here (they would just be recreated on the next sync).
 */
export function listRuntimeSkills(
  scope: SkillScope,
  homes: RuntimeHomes,
  extraManagedRoots?: readonly string[],
): RuntimeSkillEntry[] {
  const managedRoots = resolveManagedRoots(scope, extraManagedRoots);
  const out: RuntimeSkillEntry[] = [];

  for (const root of runtimeSkillRoots(scope, homes)) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries.slice(0, MAX_ENTRIES)) {
      if (!entry.name || entry.name.startsWith('.')) continue;
      const abs = path.join(root.dir, entry.name);
      const parsed = readEntry(abs, entry.name);
      if (!parsed) continue;
      const isSymlink = entry.isSymbolicLink();
      const resolved = isSymlink ? (realOrNull(abs) ?? linkTarget(abs)) : null;
      const managedByPaboot = isSymlink
        ? resolved !== null && managedRoots.some((managed) => isInside(managed, resolved))
        : isManagedCopyDir(abs, managedRoots);
      out.push({
        runtime: root.runtime,
        id: parsed.id,
        name: parsed.name,
        description: parsed.description,
        ...(parsed.whenToUse ? { whenToUse: parsed.whenToUse } : {}),
        path: abs,
        layout: parsed.layout,
        symlink: isSymlink,
        managedByPaboot,
      });
    }
  }

  return out.sort(
    (a, b) => a.runtime.localeCompare(b.runtime) || a.id.localeCompare(b.id),
  );
}

/**
 * Remove one runtime-discovered skill. Symlinks are unlinked (the target is
 * untouched); paboot-managed links are refused so they are not resurrected on
 * the next sync; real directories are removed recursively.
 */
export function deleteRuntimeSkill(
  scope: SkillScope,
  homes: RuntimeHomes,
  runtime: SkillRuntime,
  id: string,
  extraManagedRoots?: readonly string[],
): void {
  if (!RUNTIMES.includes(runtime)) {
    throw new SkillError(`unknown runtime: ${String(runtime)}`, 'invalid_skill_runtime', 400);
  }
  if (!SKILL_ID_PATTERN.test(id)) {
    throw new SkillError('invalid skill id', 'invalid_skill_id', 400);
  }
  const root = runtimeSkillRoots(scope, homes).find((item) => item.runtime === runtime)?.dir;
  if (!root) throw new SkillError('unknown runtime', 'invalid_skill_runtime', 400);

  const candidates = [path.join(root, id), path.join(root, `${id}.md`)];
  const target = candidates.find((candidate) => {
    try {
      fs.lstatSync(candidate);
      return true;
    } catch {
      return false;
    }
  });
  if (!target) {
    throw new SkillError(`skill not found: ${id}`, 'skill_not_found', 404);
  }

  const stat = fs.lstatSync(target);
  if (stat.isSymbolicLink()) {
    const managedRoots = resolveManagedRoots(scope, extraManagedRoots);
    const resolved = realOrNull(target) ?? linkTarget(target);
    if (resolved !== null && managedRoots.some((managed) => isInside(managed, resolved))) {
      throw new SkillError(
        'this skill is linked by paboot; delete it from the paboot list instead',
        'skill_managed_by_paboot',
        409,
      );
    }
    removeLink(target);
    return;
  }
  if (stat.isDirectory()) {
    const managedRoots = resolveManagedRoots(scope, extraManagedRoots);
    if (isManagedCopyDir(target, managedRoots)) {
      throw new SkillError(
        'this skill is managed by paboot; delete it from the paboot list instead',
        'skill_managed_by_paboot',
        409,
      );
    }
    fs.rmSync(target, { recursive: true, force: true });
    return;
  }
  fs.unlinkSync(target);
}
