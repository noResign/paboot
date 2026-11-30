import fs from 'node:fs';
import path from 'node:path';

import type { SkillManifest } from './types.js';

const DEFAULT_DESCRIPTION_MAX_CHARS = 500;

export interface SkillsCatalogRenderOptions {
  /** Per-skill description/when-to-use cap in the progressive-disclosure catalog. */
  descriptionMaxChars?: number;
  /** Skill ids visible to this agent; undefined = all. */
  allowedSkills?: readonly string[];
  /** Tool name the model should call to load a body (builtin vs MCP-namespaced). */
  toolHint?: string;
}

/**
 * Render the progressive-disclosure catalog: ids/descriptions only, never
 * skill bodies. External runtimes discover the linked SKILL.md files natively;
 * this renderer feeds the builtin runtime's context source.
 */
export function renderSkillsCatalog(
  skills: readonly SkillManifest[],
  options: SkillsCatalogRenderOptions = {},
): string | null {
  const allowed = options.allowedSkills;
  const visible = skills.filter((skill) => allowed === undefined || allowed.includes(skill.id));
  if (visible.length === 0) return null;
  const descriptionMaxChars = options.descriptionMaxChars ?? DEFAULT_DESCRIPTION_MAX_CHARS;
  const tool = options.toolHint ?? 'load_skill';

  const lines = [
    '## Available skills',
    `Load a skill with the \`${tool}\` tool when its description matches the task. Skill bodies are not loaded by default.`,
  ];
  for (const skill of visible) {
    const description = capText(skill.description, descriptionMaxChars);
    const when = skill.whenToUse
      ? ` when: ${capText(skill.whenToUse, descriptionMaxChars)}`
      : '';
    lines.push(`- ${skill.id} — ${skill.name}: ${description}${when} [${skill.source}]`);
  }
  return lines.join('\n');
}

/** Format one loaded skill for a tool result (builtin `load_skill`). */
export function renderLoadedSkill(skill: import('./types.js').LoadedSkill): string {
  const directory = path.dirname(skill.path);
  const parts = [
    `# Skill: ${skill.name}`,
    `id: ${skill.id}`,
    `source: ${skill.source}`,
    `version: ${skill.version}`,
    `directory: ${directory}`,
  ];
  if (skill.whenToUse) parts.push(`when to use: ${skill.whenToUse}`);
  if (skill.allowedTools && skill.allowedTools.length > 0) {
    parts.push(`allowed tools (advisory): ${skill.allowedTools.join(', ')}`);
  }
  const bundled = bundlePaths(directory);
  if (bundled.length > 0) {
    parts.push(
      `bundled files (relative to directory): ${bundled.slice(0, 100).join(', ')}`,
      'Open them with absolute paths under the directory above; links in the body are relative to it.',
    );
  }
  parts.push('', skill.body);
  return parts.join('\n').trim();
}

/** Bounded file listing so the model knows which resources came with the skill. */
function bundlePaths(directory: string): string[] {
  const out: string[] = [];
  const walk = (current: string, prefix: string, depth: number): void => {
    if (depth > 3 || out.length >= 100) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.')) continue;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (relative === 'SKILL.md') continue;
      if (entry.isDirectory()) {
        walk(path.join(current, entry.name), relative, depth + 1);
      } else if (entry.isFile()) {
        out.push(relative);
      }
    }
  };
  walk(directory, '', 0);
  return out;
}

function capText(value: string, maxChars: number): string {
  const chars = Array.from(value);
  if (chars.length <= maxChars) return value;
  return `${chars.slice(0, Math.max(0, maxChars - 1)).join('')}…`;
}
