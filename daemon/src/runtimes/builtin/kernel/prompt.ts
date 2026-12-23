import type { LlmSystemPart } from '../../../llm/types.js';
import type { AgentContextAssembly } from '../context/assembly.js';

export const FINAL_STEP_WRAP_UP_NOTE =
  'Step/tool budget reached. Do not call any tools; provide a concise final answer summarizing completed work and anything remaining.';

export function withSummary(system: string, summary: string | null): string {
  if (!summary) return system;
  const block = `## Earlier conversation summary\n${summary}`;
  return system.trim() ? `${system}\n\n${block}` : block;
}

/**
 * Runtime context (environment / docs / knowledge / skills / memory index)
 * belongs to the system channel now, not to a user-role transcript message.
 */
export function withRuntimeContext(
  context: AgentContextAssembly,
  summary: string | null,
  extraNote: string | null = null,
): string {
  // Only fall back to `system.text` for legacy test mocks that populate `text`
  // without `stableText`/`tailText`; otherwise a tail-only prompt would duplicate `tailText`.
  const head = context.system.stableText || (context.system.tailText ? '' : context.system.text);
  const combined = [
    head,
    context.runtimeContext.text.trim(),
    context.system.tailText ?? '',
    context.system.dynamicText,
    extraNote ?? '',
  ]
    .filter((text) => text.trim().length > 0)
    .join('\n\n');
  return withSummary(combined, summary);
}

/**
 * Split system text into a cacheable stable block (policy + runtime context +
 * tail style rules) and a dynamic block (compaction summary / wrap-up notice).
 * Placing tail sections (e.g. reply style) after runtime context preserves the
 * full stable cache prefix while keeping them at the end for recency attention.
 */
export function buildSystemParts(
  context: AgentContextAssembly,
  summary: string | null,
  extraNote: string | null = null,
): LlmSystemPart[] {
  const parts: LlmSystemPart[] = [];
  const head = context.system.stableText || (context.system.tailText ? '' : context.system.text);
  const stable = [
    head,
    context.runtimeContext.text.trim(),
    context.system.tailText ?? '',
  ]
    .filter((text) => text.trim().length > 0)
    .join('\n\n');
  if (stable) parts.push({ text: stable, cache: true });
  const dynamic = [
    context.system.dynamicText,
    summary ? `## Earlier conversation summary\n${summary}` : '',
    extraNote ?? '',
  ]
    .filter((text) => text.trim().length > 0)
    .join('\n\n');
  if (dynamic) parts.push({ text: dynamic });
  return parts;
}

export function composeSystemPrompt(
  context: AgentContextAssembly,
  summary: string | null,
  finalStepWrapUp: boolean,
): { systemText: string; systemParts: LlmSystemPart[] } {
  const wrapUpNote = finalStepWrapUp ? FINAL_STEP_WRAP_UP_NOTE : null;
  return {
    systemText: withRuntimeContext(context, summary, wrapUpNote),
    systemParts: buildSystemParts(context, summary, wrapUpNote),
  };
}
