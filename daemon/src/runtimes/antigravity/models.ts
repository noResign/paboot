import type { ModelOption, ModelParameter } from '../types.js';

const NEON_EFFORT: ModelParameter = {
  id: 'reasoningEffort',
  label: 'Reasoning effort',
  values: [
    { id: 'low', label: 'Low' },
    { id: 'medium', label: 'Medium' },
    { id: 'high', label: 'High' },
    { id: 'xhigh', label: 'Extra' },
  ],
  defaultId: 'high',
};

const CARBON_EFFORT: ModelParameter = {
  id: 'reasoningEffort',
  label: 'Reasoning effort',
  values: [
    { id: 'low', label: 'Low' },
    { id: 'medium', label: 'Medium' },
    { id: 'high', label: 'High' },
  ],
  defaultId: 'medium',
};

const HYDROGEN_EFFORT: ModelParameter = {
  id: 'reasoningEffort',
  label: 'Reasoning effort',
  values: [
    { id: 'medium', label: 'Medium' },
    { id: 'high', label: 'High' },
    { id: 'xhigh', label: 'Extra' },
  ],
  defaultId: 'high',
};

/**
 * Default Antigravity model catalogue. Leaving the session model unset always
 * lets `agy acp` pick the user's configured default for their plan.
 */
export const ANTIGRAVITY_MODELS: ModelOption[] = [
  { id: 'gemini-4-neon', label: 'Gemini 4 Neon', parameters: [NEON_EFFORT], supportsImages: true },
  { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', parameters: [CARBON_EFFORT], supportsImages: true },
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', parameters: [HYDROGEN_EFFORT], supportsImages: true },
  { id: 'gemini-pro-orchestrator', label: 'Orchestrator', supportsImages: true },
];

export function listAntigravityModels(_env: NodeJS.ProcessEnv = process.env): ModelOption[] {
  return ANTIGRAVITY_MODELS;
}

const EFFORT_SUFFIX = /-(low|medium|high|xhigh)$/;

/**
 * Resolve model + effort against whatever `configOptions` the ACP server
 * advertised on `session/new` / `session/resume`.
 *
 * Antigravity exposes thinking levels either as a dedicated config option
 * (`reasoning_effort` / `effort` / `thinking_level`) or as suffixed model ids
 * (e.g. `gemini-4-neon-high`). Inspecting the server's live `configOptions`
 * avoids hard-coding one representation and gracefully skips unsupported knobs.
 */
export interface ResolvedConfigUpdates {
  model?: { configId: string; value: string };
  effort?: { configId: string; value: string };
}

export function resolveAcpModelConfig(
  model: string | undefined,
  effort: string | undefined,
  configOptions: unknown,
): ResolvedConfigUpdates {
  const options = Array.isArray(configOptions) ? configOptions : [];
  const findConfig = (ids: readonly string[]): Record<string, unknown> | null => {
    for (const item of options) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      const id = typeof rec['id'] === 'string' ? rec['id'] : null;
      if (id && ids.includes(id)) return rec;
    }
    return null;
  };

  const modelOption = findConfig(['model']);
  const effortOption = findConfig(['reasoning_effort', 'effort', 'thinking_level']);
  const modelValues = extractOptionValues(modelOption);

  const updates: ResolvedConfigUpdates = {};

  if (model && model !== 'default') {
    let resolvedModel = model;
    if (effort && !effortOption && !EFFORT_SUFFIX.test(model)) {
      const suffixed = `${model}-${effort}`;
      if (modelValues.length === 0 || modelValues.includes(suffixed)) {
        resolvedModel = suffixed;
      }
    }
    updates.model = {
      configId: typeof modelOption?.['id'] === 'string' ? modelOption['id'] : 'model',
      value: resolvedModel,
    };
  }

  if (effort && effortOption) {
    const effortId = effortOption['id'] as string;
    const allowed = extractOptionValues(effortOption);
    if (allowed.length === 0 || allowed.includes(effort)) {
      updates.effort = { configId: effortId, value: effort };
    }
  }

  return updates;
}

function extractOptionValues(configOption: Record<string, unknown> | null): string[] {
  if (!configOption) return [];
  const raw = configOption['options'];
  if (!Array.isArray(raw)) return [];
  const values: string[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    if (typeof rec['value'] === 'string') {
      values.push(rec['value']);
    } else if (Array.isArray(rec['options'])) {
      for (const nested of rec['options']) {
        if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
          const val = (nested as Record<string, unknown>)['value'];
          if (typeof val === 'string') values.push(val);
        }
      }
    }
  }
  return values;
}
