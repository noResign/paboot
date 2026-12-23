import type { ModelPrice } from '../../../llm/catalog.js';
import type { Usage } from '../../../llm/types.js';

/** Cost for one model step from the catalog price, or null when unknown. */
export function costOfUsage(usage: Usage, price: ModelPrice | undefined): number | null {
  if (!price) return null;
  const inputTokens =
    usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0);
  return (
    (inputTokens * price.inputPerMTok + usage.outputTokens * price.outputPerMTok) /
    1_000_000
  );
}

/** The wire `usage` blob other runtimes already emit (snake_case). */
export function wireUsage(usage: Usage): Record<string, number> {
  return {
    input_tokens: usage.inputTokens,
    output_tokens: usage.outputTokens,
    ...(usage.cacheReadTokens === undefined
      ? {}
      : { cache_read_input_tokens: usage.cacheReadTokens }),
    ...(usage.cacheWriteTokens === undefined
      ? {}
      : { cache_creation_input_tokens: usage.cacheWriteTokens }),
  };
}
