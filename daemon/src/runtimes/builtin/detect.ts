import type { ProviderModel } from '../../llm/catalog.js';
import { loadProviders, type ResolvedProvider } from '../../llm/credentials.js';
import { collectUsableCandidates } from '../../llm/model-selection.js';
import type { ModelOption, ModelParameter, RuntimeCapabilities, RuntimeDetection } from '../types.js';

export const BUILTIN_RUNTIME_ID = 'builtin';
export const BUILTIN_RUNTIME_NAME = 'Builtin';

const BUILTIN_REASONING_EFFORT: ModelParameter = {
  id: 'reasoningEffort',
  label: 'Reasoning effort',
  values: [
    { id: 'low', label: 'Low' },
    { id: 'medium', label: 'Medium' },
    { id: 'high', label: 'High' },
    { id: 'xhigh', label: 'Extra High' },
  ],
};

const BUILTIN_CAPABILITIES: RuntimeCapabilities = {
  partialMessages: true,
  inputStreamJson: false,
  resume: true,
  sessionId: false,
  addDir: false,
  permissionHook: false,
  effort: true,
  mcpConfig: false,
  nativeSystemPrompt: true,
  imageInput: true,
};

/** Qualified model ids exposed to clients, e.g. `anthropic:claude-sonnet-4-6`. */
export function builtinModelOptions(
  providers: readonly ResolvedProvider[],
  defaultModel?: string | null,
): ModelOption[] {
  const entries = collectUsableCandidates(providers);
  if (entries.length === 0) return [];
  const preferred = defaultModel?.trim() || null;
  let defaultIndex = preferred
    ? entries.findIndex((entry) =>
        preferred.includes(':') ? entry.id === preferred : entry.model.id === preferred,
      )
    : -1;
  if (defaultIndex < 0) defaultIndex = 0;
  return entries.map((entry, index) =>
    modelOption(entry.provider, entry.model, entry.id, index === defaultIndex),
  );
}

function modelOption(
  provider: ResolvedProvider,
  model: ProviderModel,
  id: string,
  isDefault: boolean,
): ModelOption {
  const providerLabel = provider.label?.trim() || provider.id;
  return {
    id,
    label: model.label ?? model.id,
    providerLabel,
    parameters: [BUILTIN_REASONING_EFFORT],
    ...(model.supportsImages === undefined ? {} : { supportsImages: model.supportsImages }),
    ...(isDefault ? { isDefault: true } : {}),
  };
}

/**
 * The builtin runtime is provider-backed rather than executable-backed. It is
 * available only when at least one configured provider has a credential and at
 * least one enabled model. No key means explicit unavailability, never a
 * silent fallback.
 */
export async function detectBuiltin(
  env: NodeJS.ProcessEnv = process.env,
  defaultModel?: string | null,
): Promise<RuntimeDetection> {
  try {
    const { providers, warnings } = await loadProviders({ env });
    const authed = providers.some((provider) => provider.apiKey !== null);
    const models = builtinModelOptions(providers, defaultModel);
    const available = models.length > 0;
    let error: string | null = null;
    if (!authed) {
      error = 'no LLM provider configured; set ANTHROPIC_API_KEY, OPENAI_API_KEY, or DEEPSEEK_API_KEY';
    } else if (!available) {
      error = 'configured LLM provider has no enabled models';
    } else if (warnings.length > 0) {
      error = warnings.join('; ');
    }
    return {
      id: BUILTIN_RUNTIME_ID,
      name: BUILTIN_RUNTIME_NAME,
      bin: BUILTIN_RUNTIME_ID,
      available,
      version: null,
      authed,
      capabilities: BUILTIN_CAPABILITIES,
      models,
      error,
    };
  } catch (error) {
    return {
      id: BUILTIN_RUNTIME_ID,
      name: BUILTIN_RUNTIME_NAME,
      bin: BUILTIN_RUNTIME_ID,
      available: false,
      version: null,
      authed: false,
      capabilities: BUILTIN_CAPABILITIES,
      models: [],
      error: `failed to load LLM providers: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export async function listBuiltinModels(
  env: NodeJS.ProcessEnv = process.env,
  defaultModel?: string | null,
): Promise<ModelOption[]> {
  return (await detectBuiltin(env, defaultModel)).models;
}
