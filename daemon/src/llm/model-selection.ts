import { formatModelId, parseModelId, type ProviderModel } from './catalog.js';
import { loadProviders, type ResolvedProvider } from './credentials.js';
import { createLlmProvider } from './providers.js';
import { LlmError, type LlmProvider } from './types.js';

/**
 * Semantic model roles shared across the daemon.
 *
 * - `default`: Builtin default dialogue, AI Bot/panel drafting, background
 *   session titles, and future general-purpose AI helpers.
 * - `memory`: Personal-space background memory extraction (defaults to the
 *   first usable model on initial setup, can be pointed to a cheaper/local
 *   model, or explicitly disabled).
 */
export type ModelSlot = 'default' | 'memory';

/** Main-DB setting keys for the two global model slots. */
export const SETTING_DEFAULT_MODEL = 'default_model';
export const SETTING_MEMORY_MODEL = 'memory_model';

/**
 * Persisted in `settings['memory_model']` when the user explicitly clears the
 * memory model — or when a previously configured memory model is invalidated by
 * a provider change — so subsequent provider edits do not silently re-enable
 * background extraction behind the user's back.
 */
export const MEMORY_MODEL_DISABLED_SENTINEL = 'off';

export interface ModelCatalogProvider {
  id: string;
  label?: string;
  hasApiKey: boolean;
  models: ReadonlyArray<Pick<ProviderModel, 'id' | 'label' | 'enabled'>>;
}

export interface UsableModelEntry {
  id: string;
  providerId: string;
  providerLabel: string;
  modelId: string;
  modelLabel: string;
}

export interface UsableProviderCandidate {
  provider: ResolvedProvider;
  model: ProviderModel;
  id: string;
}

export interface ResolvedModelSelection {
  provider: LlmProvider;
  providerId: string;
  model: string;
  modelId: string;
  /** Provider metadata used for diagnostics; never contains the API key. */
  providerConfig: ResolvedProvider;
  modelConfig: ProviderModel;
}

export interface ModelSettingsStore {
  getSetting(key: string): string | null;
  setSetting(key: string, value: string): void;
  deleteSetting(key: string): void;
}

export interface SyncModelDefaultsOptions {
  envMemoryModel?: string | null;
}

export interface SyncModelDefaultsResult {
  defaultModel: string | null;
  memoryModel: string | null;
  defaultModelChanged: boolean;
  memoryModelChanged: boolean;
}

export interface ResolveLlmModelOptions {
  /** Role slot to consult when `modelId` is omitted. Defaults to `'default'`. */
  slot?: ModelSlot;
  /** Explicit model id (`<provider>:<model>` or bare model id). */
  modelId?: string | null;
  /** Settings getter (typically `(key) => ctx.db.misc.getSetting(key)`). */
  getSetting?: (key: string) => string | null;
  /** Optional `PABOOT_MEMORY_MODEL` env fallback for the `memory` slot. */
  envMemoryModel?: string | null;
  /** Process env passed to `loadProviders`. Defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /**
   * When `slot === 'default'` and no explicit/configured model matches, fall
   * back to the first usable candidate. Defaults to `true` for `default` and
   * `false` for `memory`.
   */
  allowFallback?: boolean;
}

/** Read the persisted global default model (`<provider>:<model>`), or null. */
export function configuredDefaultModel(
  getSetting: (key: string) => string | null,
): string | null {
  const stored = getSetting(SETTING_DEFAULT_MODEL)?.trim();
  return stored ? stored : null;
}

/**
 * Effective memory model: the settings-table choice wins, then the env fallback
 * (`PABOOT_MEMORY_MODEL`) for headless deployments.
 *
 * Returns `null` when explicitly disabled (`'off'`) or unset with no fallback.
 */
export function configuredMemoryModel(
  getSetting: (key: string) => string | null,
  envFallback?: string | null,
): string | null {
  const stored = getSetting(SETTING_MEMORY_MODEL)?.trim();
  if (stored === MEMORY_MODEL_DISABLED_SENTINEL) return null;
  if (stored) return stored;
  const envValue = envFallback?.trim();
  return envValue ? envValue : null;
}

/**
 * Persist an explicit user change to `memory_model` from `/api/config`.
 *
 * Clearing with no `PABOOT_MEMORY_MODEL` env fallback writes the `'off'`
 * sentinel so later provider edits respect the user's choice to disable memory
 * extraction. When an env fallback exists, deleting the setting lets the env
 * fallback take over (headless deployment contract).
 */
export function writeMemoryModelSetting(
  store: ModelSettingsStore,
  value: string | null,
  envFallback?: string | null,
): void {
  if (value !== null) {
    store.setSetting(SETTING_MEMORY_MODEL, value);
    return;
  }
  if (envFallback?.trim()) {
    store.deleteSetting(SETTING_MEMORY_MODEL);
  } else {
    store.setSetting(SETTING_MEMORY_MODEL, MEMORY_MODEL_DISABLED_SENTINEL);
  }
}

/** Enumerate all enabled models belonging to providers with an API key. */
export function listUsableProviderModels(
  providers: readonly ModelCatalogProvider[],
): UsableModelEntry[] {
  const entries: UsableModelEntry[] = [];
  for (const provider of providers) {
    if (!provider.hasApiKey) continue;
    const providerLabel = provider.label?.trim() || provider.id;
    for (const model of provider.models) {
      if (model.enabled === false) continue;
      entries.push({
        id: formatModelId(provider.id, model.id),
        providerId: provider.id,
        providerLabel,
        modelId: model.id,
        modelLabel: model.label?.trim() || model.id,
      });
    }
  }
  return entries;
}

/**
 * Validate a `<provider>:<model>` selection against the public provider
 * catalog. Returns the canonical id or null. Never throws on malformed input so
 * HTTP handlers can return clean 400 responses.
 */
export function validateModelSelection(
  value: string,
  providers: readonly ModelCatalogProvider[],
): string | null {
  if (!value.includes(':')) return null;
  let parsed: { provider: string; model: string };
  try {
    parsed = parseModelId(value);
  } catch (err) {
    if (err instanceof LlmError) return null;
    throw err;
  }
  const provider = providers.find((item) => item.id === parsed.provider);
  if (!provider || !provider.hasApiKey) return null;
  const model = provider.models.find((item) => item.id === parsed.model);
  if (!model || model.enabled === false) return null;
  return formatModelId(provider.id, model.id);
}

/**
 * Keep `default_model` and `memory_model` consistent after startup or any
 * provider create / edit / delete / refresh:
 *
 * - First usable model automatically populates both `default_model` and
 *   `memory_model` when they have not been set yet.
 * - If `default_model` becomes invalid (provider deleted, key cleared, model
 *   disabled), it advances to the first remaining usable model (or is cleared
 *   when none remain).
 * - If `memory_model` was explicitly disabled (`'off'`), it stays disabled.
 *   If it points to an invalidated model, the stale setting is cleared.
 */
const HEAVY_MEMORY_MODEL_PATTERN = /(?:reasoner|opus|\bo1\b|\bo3\b|thinking)/i;

/**
 * Prefer a lighter non-reasoning model when auto-initializing `memory_model`
 * so background consolidation avoids burning heavy/expensive reasoning tokens.
 */
function pickInitialMemoryModel(usable: readonly UsableModelEntry[]): string | null {
  if (usable.length === 0) return null;
  const light = usable.find(
    (entry) =>
      !HEAVY_MEMORY_MODEL_PATTERN.test(entry.modelId) &&
      !HEAVY_MEMORY_MODEL_PATTERN.test(entry.modelLabel),
  );
  return (light ?? usable[0]!).id;
}

export function syncModelDefaults(
  store: ModelSettingsStore,
  providers: readonly ModelCatalogProvider[],
  options: SyncModelDefaultsOptions = {},
): SyncModelDefaultsResult {
  const usable = listUsableProviderModels(providers);
  const firstUsable = usable[0]?.id ?? null;
  const preferredMemory = pickInitialMemoryModel(usable);

  // 1. Default model slot
  const prevDefault = store.getSetting(SETTING_DEFAULT_MODEL)?.trim() || null;
  let nextDefault: string | null = prevDefault;
  if (prevDefault && validateModelSelection(prevDefault, providers) !== null) {
    nextDefault = prevDefault;
  } else {
    nextDefault = firstUsable;
  }
  let defaultModelChanged = false;
  if (nextDefault !== prevDefault) {
    if (nextDefault === null) store.deleteSetting(SETTING_DEFAULT_MODEL);
    else store.setSetting(SETTING_DEFAULT_MODEL, nextDefault);
    defaultModelChanged = true;
  }

  // 2. Memory model slot
  const rawMemory = store.getSetting(SETTING_MEMORY_MODEL)?.trim() || null;
  const envMemory = options.envMemoryModel?.trim() || null;
  let nextRawMemory: string | null = rawMemory;
  if (rawMemory === MEMORY_MODEL_DISABLED_SENTINEL) {
    nextRawMemory = MEMORY_MODEL_DISABLED_SENTINEL;
  } else if (rawMemory) {
    if (validateModelSelection(rawMemory, providers) === null) {
      // Persist the disabled sentinel (when no env fallback exists) so a later
      // edit to an unrelated provider never silently re-enables extraction.
      nextRawMemory = envMemory ? null : MEMORY_MODEL_DISABLED_SENTINEL;
    }
  } else if (!envMemory && preferredMemory) {
    nextRawMemory = preferredMemory;
  }

  let memoryModelChanged = false;
  if (nextRawMemory !== rawMemory) {
    if (nextRawMemory === null) store.deleteSetting(SETTING_MEMORY_MODEL);
    else store.setSetting(SETTING_MEMORY_MODEL, nextRawMemory);
    memoryModelChanged = true;
  }

  return {
    defaultModel: nextDefault,
    memoryModel:
      nextRawMemory === MEMORY_MODEL_DISABLED_SENTINEL ? null : (nextRawMemory ?? envMemory),
    defaultModelChanged,
    memoryModelChanged,
  };
}

/** Collect all usable candidates from resolved providers (with live keys). */
export function collectUsableCandidates(
  providers: readonly ResolvedProvider[],
): UsableProviderCandidate[] {
  const candidates: UsableProviderCandidate[] = [];
  for (const provider of providers) {
    if (!provider.apiKey) continue;
    for (const model of provider.models) {
      if (model.enabled === false) continue;
      candidates.push({
        provider,
        model,
        id: formatModelId(provider.id, model.id),
      });
    }
  }
  return candidates;
}

/** Match a `<provider>:<model>` or bare model id against usable candidates. */
export function matchUsableCandidate(
  candidates: readonly UsableProviderCandidate[],
  target: string,
): UsableProviderCandidate | null {
  const trimmed = target.trim();
  if (!trimmed) return null;
  if (trimmed.includes(':')) {
    let parsed: { provider: string; model: string };
    try {
      parsed = parseModelId(trimmed);
    } catch (err) {
      if (err instanceof LlmError) return null;
      throw err;
    }
    return (
      candidates.find(
        (candidate) =>
          candidate.provider.id === parsed.provider && candidate.model.id === parsed.model,
      ) ?? null
    );
  }
  return candidates.find((candidate) => candidate.model.id === trimmed) ?? null;
}

/** Instantiate an `LlmProvider` adapter for a matched candidate. */
export function instantiateCandidate(
  candidate: UsableProviderCandidate,
): ResolvedModelSelection | null {
  if (!candidate.provider.apiKey) return null;
  const provider = createLlmProvider(candidate.provider);
  if (!provider) return null;
  return {
    provider,
    providerId: candidate.provider.id,
    model: candidate.model.id,
    modelId: candidate.id,
    providerConfig: candidate.provider,
    modelConfig: candidate.model,
  };
}

export type ResolveLlmModelFailureReason = 'no_provider' | 'model_unavailable';

export type ResolveLlmModelResult =
  | { ok: true; selection: ResolvedModelSelection }
  | { ok: false; reason: ResolveLlmModelFailureReason; message: string };

/**
 * Detailed unified model resolution entry point for every daemon consumer.
 *
 * Distinguishes "no configured provider with a key and enabled model"
 * (`no_provider`) from "requested/configured model is unavailable"
 * (`model_unavailable`) so both `resolveLlmModel` and `llm/tasks.ts` share one
 * single implementation.
 */
export async function resolveLlmModelDetailed(
  options: ResolveLlmModelOptions = {},
): Promise<ResolveLlmModelResult> {
  const { providers } = await loadProviders({ env: options.env ?? process.env });
  const candidates = collectUsableCandidates(providers);
  if (candidates.length === 0) {
    return {
      ok: false,
      reason: 'no_provider',
      message: 'no configured provider with an API key and model',
    };
  }

  const explicit = options.modelId?.trim();
  if (explicit) {
    const matched = matchUsableCandidate(candidates, explicit);
    const resolved = matched ? instantiateCandidate(matched) : null;
    if (!resolved) {
      return {
        ok: false,
        reason: 'model_unavailable',
        message: `model is not configured: ${explicit}`,
      };
    }
    return { ok: true, selection: resolved };
  }

  const slot = options.slot ?? 'default';
  const getSetting = options.getSetting ?? (() => null);

  if (slot === 'memory') {
    const configured = configuredMemoryModel(getSetting, options.envMemoryModel);
    if (!configured) {
      return {
        ok: false,
        reason: 'model_unavailable',
        message: 'memory model is not configured',
      };
    }
    const matched = matchUsableCandidate(candidates, configured);
    const resolved = matched ? instantiateCandidate(matched) : null;
    if (!resolved) {
      return {
        ok: false,
        reason: 'model_unavailable',
        message: `memory model is not available: ${configured}`,
      };
    }
    return { ok: true, selection: resolved };
  }

  const allowFallback = options.allowFallback ?? true;
  const configured = configuredDefaultModel(getSetting);
  if (configured) {
    const matched = matchUsableCandidate(candidates, configured);
    const resolved = matched ? instantiateCandidate(matched) : null;
    if (resolved) return { ok: true, selection: resolved };
  }
  if (!allowFallback) {
    return {
      ok: false,
      reason: 'model_unavailable',
      message: 'default model is not configured',
    };
  }
  const fallback = instantiateCandidate(candidates[0]!);
  if (!fallback) {
    return {
      ok: false,
      reason: 'model_unavailable',
      message: 'configured provider cannot be initialized',
    };
  }
  return { ok: true, selection: fallback };
}

/**
 * Unified model resolution entry point for callers that only need the resolved
 * selection or `null`.
 */
export async function resolveLlmModel(
  options: ResolveLlmModelOptions = {},
): Promise<ResolvedModelSelection | null> {
  const result = await resolveLlmModelDetailed(options);
  return result.ok ? result.selection : null;
}
