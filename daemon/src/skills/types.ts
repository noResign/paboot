/** The runtimes paboot can link a skill into. */
export const SKILL_RUNTIMES = ['claude', 'codex', 'dsh', 'antigravity'] as const;
export type SkillRuntime = (typeof SKILL_RUNTIMES)[number];

/** One discovered skill, parsed from `<root>/<id>/SKILL.md`. */
export interface SkillManifest {
  id: string;
  name: string;
  description: string;
  whenToUse?: string;
  source: 'workspace' | 'template' | 'user';
  path: string;
  version: string;
  allowedTools?: string[];
}

/** A directory holding one `<skill-id>/SKILL.md` per skill. */
export interface SkillRoot {
  source: 'workspace' | 'template' | 'user';
  path: string;
}

export interface LoadedSkill extends SkillManifest {
  body: string;
}
