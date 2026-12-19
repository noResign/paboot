import type { QuickPromptDto } from '../../../../shared/contract';

/** Display title for a quick-prompt pill: explicit label or clipped content snippet. */
export function quickPromptTitle(prompt: Pick<QuickPromptDto, 'label' | 'content'>): string {
  const label = prompt.label.trim();
  if (label) return label;
  const flat = prompt.content.replace(/\s+/g, ' ').trim();
  return flat.length > 16 ? `${flat.slice(0, 16)}…` : flat;
}
