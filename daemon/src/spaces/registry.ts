import fs from 'node:fs';

import { SkillRegistry } from '../skills/registry.js';
import type { SpaceTemplateDto, SpaceUiManifestDto, WorkspaceTemplateMetaDto } from '../types/api/spaces.js';
import type { SpaceDefinition, SpaceUiManifest } from './types.js';

/**
 * Space definitions & templates loaded once at startup, keyed by `key`.
 *
 * The composition root builds it after loading `spaces/`; run, skill and route
 * code look up a workspace's bound template assets through it instead of
 * re-reading `space.json` from disk.
 */
export class SpaceRegistry {
  private readonly byKey = new Map<string, SpaceDefinition>();

  constructor(definitions: readonly SpaceDefinition[]) {
    for (const definition of definitions) this.byKey.set(definition.key, definition);
  }

  list(): SpaceDefinition[] {
    return [...this.byKey.values()];
  }

  listSingletons(): SpaceDefinition[] {
    return this.list().filter((def) => def.mode === 'singleton');
  }

  listReusable(): SpaceDefinition[] {
    return this.list().filter((def) => def.mode === 'reusable');
  }

  get(key: string | null | undefined): SpaceDefinition | undefined {
    return key ? this.byKey.get(key) : undefined;
  }

  /** The template's shipped command directory, or null when absent/unusable. */
  binFor(templateKey: string | null | undefined): string | null {
    const bin = this.get(templateKey)?.bin;
    if (!bin) return null;
    try {
      return fs.statSync(bin).isDirectory() ? bin : null;
    } catch {
      return null;
    }
  }

  /** The template's shipped read-only skills directory, or null when absent/unusable. */
  skillsDirFor(templateKey: string | null | undefined): string | null {
    const dir = this.get(templateKey)?.skillsDir;
    if (!dir) return null;
    try {
      return fs.statSync(dir).isDirectory() ? dir : null;
    } catch {
      return null;
    }
  }

  /** All usable read-only template skills directories across installed templates. */
  allSkillsDirs(): string[] {
    const dirs: string[] = [];
    for (const def of this.byKey.values()) {
      const dir = this.skillsDirFor(def.key);
      if (dir && !dirs.includes(dir)) dirs.push(dir);
    }
    return dirs;
  }

  /** Skill ids currently shipped inside a template's read-only `skills/` directory. */
  skillIdsFor(templateKey: string | null | undefined): string[] {
    const dir = this.skillsDirFor(templateKey);
    if (!dir) return [];
    return new SkillRegistry([{ source: 'template', path: dir }]).list().map((skill) => skill.id);
  }

  toTemplateDto(definition: SpaceDefinition): SpaceTemplateDto {
    const skillIds = this.skillIdsFor(definition.key);
    return {
      key: definition.key,
      name: definition.name,
      description: definition.description ?? '',
      mode: definition.mode,
      family: definition.family,
      order: definition.order,
      version: definition.version,
      hasBin: Boolean(this.binFor(definition.key)),
      hasSkills: skillIds.length > 0,
      skillIds,
      bots: (definition.bots ?? []).map((bot) => ({
        key: bot.key,
        name: bot.name,
        summary: bot.summary,
        ...(bot.avatar !== undefined ? { avatar: bot.avatar } : {}),
        readOnly: bot.readOnly === true,
      })),
      ...(definition.ui ? { ui: toUiDto(definition.ui) } : {}),
    };
  }

  toWorkspaceTemplateMeta(templateKey: string | null | undefined): WorkspaceTemplateMetaDto | null {
    const definition = this.get(templateKey);
    if (!definition) return null;
    return {
      key: definition.key,
      name: definition.name,
      description: definition.description ?? '',
      mode: definition.mode,
      version: definition.version,
      hasBin: Boolean(this.binFor(definition.key)),
      hasSkills: this.skillIdsFor(definition.key).length > 0,
      botCount: definition.bots?.length ?? 0,
      ...(definition.ui ? { ui: toUiDto(definition.ui) } : {}),
    };
  }
}

function toUiDto(ui: SpaceUiManifest): SpaceUiManifestDto {
  return {
    ...(ui.icon ? { icon: ui.icon } : {}),
    ...(ui.accent ? { accent: ui.accent } : {}),
    ...(ui.tagline ? { tagline: ui.tagline } : {}),
    ...(ui.modules ? { modules: [...ui.modules] } : {}),
    ...(ui.uiProfile ? { uiProfile: ui.uiProfile } : {}),
    ...(ui.quickActions ? { quickActions: ui.quickActions.map((action) => ({ ...action })) } : {}),
  };
}
