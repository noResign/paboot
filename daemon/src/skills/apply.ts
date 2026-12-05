import fs from 'node:fs';
import path from 'node:path';

import { log } from '../platform/log.js';
import { isInside, linkTarget, realOrNull, removeLink } from './fs-safety.js';
import { SkillRegistry, SKILL_ID_PATTERN } from './registry.js';
import { skillScopeDir, type SkillScope } from './roots.js';
import { readSkillRuntimes } from './sync-targets.js';

/** Where each runtime keeps its config root (skills live in `<root>/skills`). */
export interface RuntimeHomes {
  claude: string;
  codex: string;
  dsh: string;
}

export interface SkillApplyResult {
  /** Runtime names whose skill directory now points at the paboot source. */
  applied: string[];
  /** Non-fatal conflicts (existing user content, IO errors). */
  warnings: string[];
}

export interface RuntimeSkillRoot {
  runtime: 'claude' | 'codex' | 'dsh';
  dir: string;
}

/**
 * Skills are authored and edited in paboot (`~/.paboot/skills` or
 * `<workspace>/.paboot/skills`), then linked into each runtime's own discovery
 * root so the runtime sees them natively:
 *
 * - global skill  → `<runtimeHome>/skills/<id>`
 * - workspace one → `<workspace>/.<runtime>/skills/<id>`
 *
 * Symlinks (junctions on Windows) keep edits in paboot authoritative; only
 * directories that resolve back into the paboot scope are ever replaced or
 * removed, so an unrelated user skill with the same id is left untouched.
 */
export function runtimeSkillRoots(scope: SkillScope, homes: RuntimeHomes): RuntimeSkillRoot[] {
  const roots =
    scope.kind === 'user'
      ? { claude: homes.claude, codex: homes.codex, dsh: homes.dsh }
      : {
          claude: path.join(scope.workspacePath, '.claude'),
          codex: path.join(scope.workspacePath, '.codex'),
          dsh: path.join(scope.workspacePath, '.dsh'),
        };
  return [
    { runtime: 'claude', dir: path.join(roots.claude, 'skills') },
    { runtime: 'codex', dir: path.join(roots.codex, 'skills') },
    { runtime: 'dsh', dir: path.join(roots.dsh, 'skills') },
  ];
}

export function applySkill(
  scope: SkillScope,
  id: string,
  homes: RuntimeHomes,
): SkillApplyResult {
  const result: SkillApplyResult = { applied: [], warnings: [] };
  if (!SKILL_ID_PATTERN.test(id)) return result;

  const scopeDir = skillScopeDir(scope);
  const source = path.join(scopeDir, id);
  if (!fs.existsSync(path.join(source, 'SKILL.md'))) return result;
  const realScope = realOrNull(scopeDir);
  if (realScope === null) return result;
  const realSource = fs.realpathSync(source);
  const enabled = new Set(readSkillRuntimes(scope, id));

  for (const target of runtimeSkillRoots(scope, homes)) {
    const link = path.join(target.dir, id);
    if (!enabled.has(target.runtime)) {
      removeManagedLink(link, realScope);
      continue;
    }
    try {
      let stat: fs.Stats | null = null;
      try {
        stat = fs.lstatSync(link);
      } catch {
        stat = null;
      }
      if (stat) {
        if (!stat.isSymbolicLink()) {
          result.warnings.push(`${target.runtime}: ${link} exists and is not managed by paboot`);
          continue;
        }
        const current = realOrNull(link);
        if (current === realSource) {
          result.applied.push(target.runtime);
          continue;
        }
        // A broken link, or one pointing into our own scope (an older id/path):
        // safe to replace. A link pointing anywhere else belongs to the user.
        const targetPath = current ?? linkTarget(link);
        if (targetPath === null || !isInside(realScope, targetPath)) {
          result.warnings.push(`${target.runtime}: ${link} points outside paboot and was left alone`);
          continue;
        }
        removeLink(link);
      }
      fs.mkdirSync(target.dir, { recursive: true });
      fs.symlinkSync(realSource, link, process.platform === 'win32' ? 'junction' : 'dir');
      result.applied.push(target.runtime);
    } catch (err) {
      result.warnings.push(
        `${target.runtime}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return result;
}

/** Remove one link only when it is a symlink resolving back into this scope. */
function removeManagedLink(link: string, realScope: string): void {
  try {
    const stat = fs.lstatSync(link);
    if (!stat.isSymbolicLink()) return;
    const targetPath = realOrNull(link) ?? linkTarget(link);
    if (targetPath === null || !isInside(realScope, targetPath)) return;
    removeLink(link);
  } catch {
    // Missing link is fine.
  }
}

/** Remove only links that resolve back into this scope; real dirs are left alone. */
export function unapplySkill(scope: SkillScope, id: string, homes: RuntimeHomes): void {
  if (!SKILL_ID_PATTERN.test(id)) return;
  const scopeDir = skillScopeDir(scope);
  const realScope = realOrNull(scopeDir);
  if (realScope === null) return;
  for (const target of runtimeSkillRoots(scope, homes)) {
    removeManagedLink(path.join(target.dir, id), realScope);
  }
}

/**
 * Apply every existing skill of one scope and drop stale links whose source
 * disappeared outside the API. Best-effort: individual failures are logged.
 */
export function syncScope(scope: SkillScope, homes: RuntimeHomes): void {
  const scopeDir = skillScopeDir(scope);
  const registry = new SkillRegistry([
    { source: scope.kind === 'workspace' ? 'workspace' : 'user', path: scopeDir },
  ]);
  const valid = new Set(registry.list().map((skill) => skill.id));
  for (const id of valid) {
    const { warnings } = applySkill(scope, id, homes);
    for (const warning of warnings) log.warn(`skill ${id}: ${warning}`);
  }

  const realScope = realOrNull(scopeDir);
  if (realScope === null) return;
  for (const target of runtimeSkillRoots(scope, homes)) {
    let entries: string[];
    try {
      entries = fs.readdirSync(target.dir);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (valid.has(entry) || !SKILL_ID_PATTERN.test(entry)) continue;
      const link = path.join(target.dir, entry);
      try {
        if (!fs.lstatSync(link).isSymbolicLink()) continue;
        const targetPath = realOrNull(link) ?? linkTarget(link);
        if (targetPath === null || !isInside(realScope, targetPath)) continue;
        removeLink(link);
      } catch {
        // Ignore races / already gone.
      }
    }
  }
}

export function syncAllSkills(input: {
  dataDir: string;
  workspacePaths: readonly string[];
  homes: RuntimeHomes;
}): void {
  syncScope({ kind: 'user', dataDir: input.dataDir }, input.homes);
  for (const workspacePath of input.workspacePaths) {
    syncScope({ kind: 'workspace', workspacePath }, input.homes);
  }
}
