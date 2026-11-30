import type {
  RuntimeContextCollectContext,
  RuntimeContextContribution,
  RuntimeContextSource,
} from '../runtime-context.js';
import { renderSkillsCatalog } from '../../../skills/catalog.js';
import type { SkillRegistry } from '../../../skills/registry.js';

export interface SkillsCatalogOptions {
  /** Per-skill description/when-to-use cap in the progressive-disclosure catalog. */
  descriptionMaxChars?: number;
}

/** Progressive-disclosure catalog: names/descriptions only, never skill bodies. */
export class SkillsCatalogContextSource implements RuntimeContextSource {
  readonly id = 'skills-catalog';
  private readonly descriptionMaxChars: number | undefined;

  constructor(
    private readonly registry: SkillRegistry,
    options: SkillsCatalogOptions = {},
  ) {
    this.descriptionMaxChars = options.descriptionMaxChars;
  }

  collect(context: RuntimeContextCollectContext): RuntimeContextContribution[] {
    const content = renderSkillsCatalog(this.registry.list(), {
      ...(this.descriptionMaxChars === undefined ? {} : { descriptionMaxChars: this.descriptionMaxChars }),
      ...(context.profile.allowedSkills === undefined
        ? {}
        : { allowedSkills: context.profile.allowedSkills }),
    });
    if (!content) return [];
    return [
      {
        source: this.id,
        kind: 'skill-catalog',
        stability: 'dynamic',
        trust: 'workspace',
        priority: 20,
        content,
      },
    ];
  }
}
