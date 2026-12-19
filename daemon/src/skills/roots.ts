import path from 'node:path';

import type { SkillRoot } from './types.js';

/** The two management scopes; also the source dirs runtime links point at. */
export type SkillScope =
  | { kind: 'user'; dataDir: string }
  | { kind: 'workspace'; workspacePath: string };

/**
 * Skill roots, highest precedence first:
 *   1. Workspace `.paboot/skills` (project-specific overrides)
 *   2. Bound space template read-only `skills/` (zero-copy, live updates)
 *   3. Global user skills under `<dataDir>/skills`
 */
export function skillRootsFor(input: {
  workspacePath: string | null;
  templateSkillsDir?: string | null;
  dataDir: string;
}): SkillRoot[] {
  const roots: SkillRoot[] = [];
  if (input.workspacePath) {
    roots.push({ source: 'workspace', path: path.join(input.workspacePath, '.paboot', 'skills') });
  }
  if (input.templateSkillsDir) {
    roots.push({ source: 'template', path: input.templateSkillsDir });
  }
  roots.push({ source: 'user', path: path.join(input.dataDir, 'skills') });
  return roots;
}

/** Directory managed by the skill CRUD API for one scope. */
export function skillScopeDir(scope: SkillScope): string {
  return scope.kind === 'user'
    ? path.join(scope.dataDir, 'skills')
    : path.join(scope.workspacePath, '.paboot', 'skills');
}
