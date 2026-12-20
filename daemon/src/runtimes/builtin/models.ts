import type { ProviderModel } from '../../llm/catalog.js';
import { loadProviders, type ResolvedProvider } from '../../llm/credentials.js';
import {
  collectUsableCandidates,
  configuredDefaultModel,
  instantiateCandidate,
  matchUsableCandidate,
  SETTING_DEFAULT_MODEL,
} from '../../llm/model-selection.js';
import type { LlmProvider } from '../../llm/types.js';
import type { ModelSnapshot } from './types.js';

export { SETTING_DEFAULT_MODEL, configuredDefaultModel };

export class BuiltinModelError extends Error {
  constructor(
    message: string,
    readonly code: 'no_provider' | 'model_not_found' | 'no_api_key',
  ) {
    super(message);
    this.name = 'BuiltinModelError';
  }
}

export interface ResolvedBuiltinModel {
  modelId: string;
  provider: LlmProvider;
  providerConfig: ResolvedProvider;
  model: string;
  modelConfig: ProviderModel;
  snapshot: ModelSnapshot;
}

/** Resolve the session/request model to a live provider adapter and capabilities. */
export async function resolveBuiltinModel(
  requestedModel: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  defaultModel?: string | null,
): Promise<ResolvedBuiltinModel> {
  const { providers } = await loadProviders({ env });
  const candidates = collectUsableCandidates(providers);
  if (candidates.length === 0) {
    throw new BuiltinModelError('no configured provider with an API key and model', 'no_provider');
  }

  const selected = requestedModel
    ? matchUsableCandidate(candidates, requestedModel)
    : ((defaultModel ? matchUsableCandidate(candidates, defaultModel) : null) ?? candidates[0] ?? null);

  if (!selected) {
    throw new BuiltinModelError(`model is not configured: ${requestedModel ?? '(default)'}`, 'model_not_found');
  }
  const resolved = instantiateCandidate(selected);
  if (!resolved) {
    throw new BuiltinModelError(`provider cannot be initialized: ${selected.provider.id}`, 'no_api_key');
  }
  return {
    modelId: resolved.modelId,
    provider: resolved.provider,
    providerConfig: resolved.providerConfig,
    model: resolved.model,
    modelConfig: resolved.modelConfig,
    snapshot: {
      provider: resolved.providerId,
      model: resolved.model,
      supportsTools: resolved.modelConfig.supportsTools ?? true,
      supportsImages: resolved.modelConfig.supportsImages ?? false,
      ...(resolved.modelConfig.contextWindow === undefined ? {} : { contextWindow: resolved.modelConfig.contextWindow }),
      ...(resolved.modelConfig.maxOutput === undefined ? {} : { maxOutput: resolved.modelConfig.maxOutput }),
      ...(resolved.modelConfig.price === undefined ? {} : { price: resolved.modelConfig.price }),
    },
  };
}
