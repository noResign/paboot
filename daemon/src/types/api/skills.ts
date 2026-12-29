// Transport contract types: skills.
// Re-exported through `types/api.ts`; keep existing imports on that path.
// ---- Skills (global user scope + per-workspace) ----

export type SkillScope = 'user' | 'workspace';

export interface SkillDto {
  id: string;
  name: string;
  description: string;
  whenToUse?: string;
  source: 'workspace' | 'template' | 'user';
  scope: SkillScope;
  /** Set for workspace scope; `null` for global user skills. */
  workspaceId: string | null;
  /** Runtimes this skill is linked into; empty means paboot-only. */
  runtimes: SkillRuntime[];
}

export interface SkillsResponse {
  skills: SkillDto[];
}

export interface SkillFileDto {
  /** Path relative to the skill directory, e.g. `SKILL.md`, `references/x.md`. */
  path: string;
  size: number;
}

export interface SkillDetailDto extends SkillDto {
  body: string;
  allowedTools: string[];
  /** Everything in the bundle; `SKILL.md` included. */
  files: SkillFileDto[];
}

export interface SkillResponse {
  skill: SkillDetailDto;
}

/** A text file the caller wants written alongside `SKILL.md`. */
export interface SkillFileInput {
  path: string;
  content: string;
}

export interface UpsertSkillRequest {
  name?: string;
  description: string;
  whenToUse?: string;
  allowedTools?: string[];
  body: string;
  /** Optional supplementary files (`references/*.md`, `scripts/*`). */
  files?: SkillFileInput[];
}

// ---- Skills discovered in the runtimes' own directories ----

export type SkillRuntime = 'claude' | 'codex' | 'dsh' | 'antigravity';

export interface RuntimeSkillDto {
  runtime: SkillRuntime;
  id: string;
  name: string;
  description: string;
  whenToUse?: string;
  /** Absolute path of the directory / flat `.md` the runtime scans. */
  path: string;
  layout: 'dir' | 'file';
  symlink: boolean;
  /** Link created by paboot; delete it from the paboot list instead. */
  managedByPaboot: boolean;
}

export interface RuntimeSkillsResponse {
  skills: RuntimeSkillDto[];
}
