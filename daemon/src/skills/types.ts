/** One discovered skill, parsed from `<root>/<id>/SKILL.md`. */
export interface SkillManifest {
  id: string;
  name: string;
  description: string;
  whenToUse?: string;
  source: 'workspace' | 'user';
  path: string;
  version: string;
  allowedTools?: string[];
}

/** A directory holding one `<skill-id>/SKILL.md` per skill. */
export interface SkillRoot {
  source: 'workspace' | 'user';
  path: string;
}

export interface LoadedSkill extends SkillManifest {
  body: string;
}
