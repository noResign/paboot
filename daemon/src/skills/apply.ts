import fs from 'node:fs';
import path from 'node:path';

import { log } from '../platform/log.js';
import { isInside, linkTarget, realOrNull, removeLink } from './fs-safety.js';
import { isManagedCopyDir, removeManagedCopyDir, syncManagedCopy } from './managed-copy.js';
import { SkillRegistry, SKILL_ID_PATTERN } from './registry.js';
import { skillScopeDir, type SkillScope } from './roots.js';
import { readSkillRuntimes } from './sync-targets.js';
import type { SkillRuntime } from './types.js';

/** Where each runtime keeps its config root (skills live in `<root>/skills`). */
export interface RuntimeHomes {
  claude: string;
  codex: string;
  dsh: string;
  antigravity: string;
}

export interface SkillApplyResult {
  /** Runtime names whose skill directory now points at the paboot source. */
  applied: string[];
  /** Non-fatal conflicts (existing user content, IO errors). */
  warnings: string[];
}

export interface RuntimeSkillRoot {
  runtime: SkillRuntime;
  dir: string;
}

/**
 * Skills are authored and edited in paboot (`~/.paboot/skills` or
 * `<workspace>/.paboot/skills`), then linked into each runtime's own discovery
 * root so the runtime sees them natively:
 *
 * - global skill  → `<runtimeHome>/skills/<id>` (Antigravity: `~/.gemini/config/skills/<id>`)
 * - workspace one → `<workspace>/.<runtime>/skills/<id>` (Antigravity: `<workspace>/.agents/skills/<id>`)
 *
 * Symlinks (junctions on Windows) keep edits in paboot authoritative; only
 * directories that resolve back into the paboot scope are ever replaced or
 * removed, so an unrelated user skill with the same id is left untouched.
 */
export function runtimeSkillRoots(scope: SkillScope, homes: RuntimeHomes): RuntimeSkillRoot[] {
  const roots =
    scope.kind === 'user'
      ? {
          claude: homes.claude,
          codex: homes.codex,
          dsh: homes.dsh,
          antigravity: homes.antigravity,
        }
      : {
          claude: path.join(scope.workspacePath, '.claude'),
          codex: path.join(scope.workspacePath, '.codex'),
          dsh: path.join(scope.workspacePath, '.dsh'),
          antigravity: path.join(scope.workspacePath, '.agents'),
        };
  return [
    { runtime: 'claude', dir: path.join(roots.claude, 'skills') },
    { runtime: 'codex', dir: path.join(roots.codex, 'skills') },
    { runtime: 'dsh', dir: path.join(roots.dsh, 'skills') },
    { runtime: 'antigravity', dir: path.join(roots.antigravity, 'skills') },
  ];
}

function resolveManagedRoots(extraManagedRoots?: readonly string[]): string[] {
  if (!extraManagedRoots || extraManagedRoots.length === 0) return [];
  const out: string[] = [];
  for (const root of extraManagedRoots) {
    const real = realOrNull(root);
    if (real && !out.includes(real)) out.push(real);
  }
  return out;
}

function isManagedTarget(targetPath: string | null, realRoots: readonly string[]): boolean {
  if (targetPath === null) return false;
  return realRoots.some((root) => isInside(root, targetPath));
}

export function applySkill(
  scope: SkillScope,
  id: string,
  homes: RuntimeHomes,
  extraManagedRoots?: readonly string[],
): SkillApplyResult {
  const result: SkillApplyResult = { applied: [], warnings: [] };
  if (!SKILL_ID_PATTERN.test(id)) return result;

  const scopeDir = skillScopeDir(scope);
  const source = path.join(scopeDir, id);
  if (!fs.existsSync(path.join(source, 'SKILL.md'))) return result;
  const realScope = realOrNull(scopeDir);
  if (realScope === null) return result;
  const managedRoots = [realScope, ...resolveManagedRoots(extraManagedRoots)];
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
        if (stat.isSymbolicLink()) {
          const current = realOrNull(link);
          if (current === realSource) {
            result.applied.push(target.runtime);
            continue;
          }
          // A broken link, or one pointing into our own scope or a template skill
          // root: safe to replace. A link pointing anywhere else belongs to the user.
          const targetPath = current ?? linkTarget(link);
          if (!isManagedTarget(targetPath, managedRoots)) {
            result.warnings.push(`${target.runtime}: ${link} points outside paboot and was left alone`);
            continue;
          }
          removeLink(link);
        } else if (isManagedCopyDir(link, managedRoots)) {
          // A previous template-copy managed by paboot (e.g. Antigravity `.agents/skills/<id>`)
          // is now overridden by a workspace skill: replace it safely.
          fs.rmSync(link, { recursive: true, force: true });
        } else {
          result.warnings.push(`${target.runtime}: ${link} exists and is not managed by paboot`);
          continue;
        }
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
export function syncScope(
  scope: SkillScope,
  homes: RuntimeHomes,
  extraManagedRoots?: readonly string[],
): void {
  const scopeDir = skillScopeDir(scope);
  const registry = new SkillRegistry([
    { source: scope.kind === 'workspace' ? 'workspace' : 'user', path: scopeDir },
  ]);
  const valid = new Set(registry.list().map((skill) => skill.id));
  for (const id of valid) {
    const { warnings } = applySkill(scope, id, homes, extraManagedRoots);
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
  extraManagedRoots?: readonly string[];
}): void {
  syncScope({ kind: 'user', dataDir: input.dataDir }, input.homes, input.extraManagedRoots);
  for (const workspacePath of input.workspacePaths) {
    syncScope({ kind: 'workspace', workspacePath }, input.homes, input.extraManagedRoots);
  }
}

/**
 * Materialize read-only template skills into Claude / Codex / DSH / Antigravity
 * skill roots for daemon-owned workspaces (`managedCwd: true` multi-repo containers
 * and built-in `builtin_key` singleton spaces). Never called for user git
 * repositories so we never leave untracked dot-dirs in user repos.
 *
 * Claude / Codex / DSH use symlinks; Antigravity (`agy acp`) ignores workspace
 * symlinks resolving outside the workspace root, so `.agents/skills/<id>` uses
 * a managed real-directory copy stamped with `.paboot-managed.json`.
 */
export function syncTemplateSkills(input: {
  workspacePath: string;
  templateSkillsDir: string | null;
  knownTemplateRoots: readonly string[];
  homes: RuntimeHomes;
}): void {
  const scope: SkillScope = { kind: 'workspace', workspacePath: input.workspacePath };
  const overrideIds = new Set(
    new SkillRegistry([{ source: 'workspace', path: skillScopeDir(scope) }])
      .list()
      .map((skill) => skill.id),
  );
  const activeSkills = input.templateSkillsDir
    ? new SkillRegistry([{ source: 'template', path: input.templateSkillsDir }])
        .list()
        .filter((skill) => !overrideIds.has(skill.id))
    : [];
  const activeMap = new Map(activeSkills.map((skill) => [skill.id, path.dirname(skill.path)]));
  const managedTemplateRoots = resolveManagedRoots([
    ...input.knownTemplateRoots,
    ...(input.templateSkillsDir ? [input.templateSkillsDir] : []),
  ]);

  for (const target of runtimeSkillRoots(scope, input.homes)) {
    const useManagedCopy = target.runtime === 'antigravity';

    // 1. Ensure active template skills are materialized.
    for (const [id, sourceDir] of activeMap) {
      if (!SKILL_ID_PATTERN.test(id)) continue;
      const realSource = realOrNull(sourceDir);
      if (!realSource) continue;
      const link = path.join(target.dir, id);
      try {
        if (useManagedCopy) {
          syncManagedCopy({
            sourceDir: realSource,
            destDir: link,
            managedRoots: managedTemplateRoots,
          });
          continue;
        }
        let stat: fs.Stats | null = null;
        try {
          stat = fs.lstatSync(link);
        } catch {
          stat = null;
        }
        if (stat) {
          if (!stat.isSymbolicLink()) continue;
          const current = realOrNull(link);
          if (current === realSource) continue;
          const targetPath = current ?? linkTarget(link);
          if (!isManagedTarget(targetPath, managedTemplateRoots)) continue;
          removeLink(link);
        }
        fs.mkdirSync(target.dir, { recursive: true });
        fs.symlinkSync(realSource, link, process.platform === 'win32' ? 'junction' : 'dir');
      } catch (err) {
        log.warn(`template skill ${id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // 2. Remove stale template entries (unbound, switched template, or overridden).
    if (managedTemplateRoots.length === 0) continue;
    let entries: string[];
    try {
      entries = fs.readdirSync(target.dir);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (activeMap.has(entry) || !SKILL_ID_PATTERN.test(entry)) continue;
      const link = path.join(target.dir, entry);
      try {
        const stat = fs.lstatSync(link);
        if (stat.isSymbolicLink()) {
          const targetPath = realOrNull(link) ?? linkTarget(link);
          if (!isManagedTarget(targetPath, managedTemplateRoots)) continue;
          removeLink(link);
        } else if (useManagedCopy && stat.isDirectory()) {
          removeManagedCopyDir(link, managedTemplateRoots);
        }
      } catch {
        // Ignore races / already gone.
      }
    }
  }
}
