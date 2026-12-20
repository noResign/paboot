import {
  configuredMemoryModel,
  resolveLlmModel,
  SETTING_MEMORY_MODEL,
  validateModelSelection,
  type ModelCatalogProvider,
  type ResolvedModelSelection,
} from '../llm/model-selection.js';

export { SETTING_MEMORY_MODEL, configuredMemoryModel };
export { validateModelSelection as normalizeMemoryModelSelection };
export type { ModelCatalogProvider as MemoryModelProvider };
export type { ResolvedModelSelection as MemoryModelSelection };

/**
 * Resolve the effective memory extraction model (`<provider>:<model>`).
 *
 * Delegates candidate filtering, matching, and adapter creation to the shared
 * `llm/model-selection.ts` layer. Empty/unset returns `null` (extraction disabled).
 */
export async function resolveMemoryModel(
  requested: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ResolvedModelSelection | null> {
  const modelId = requested?.trim();
  if (!modelId) return null;
  return resolveLlmModel({ modelId, env });
}
