import { runExecutable } from '../../platform/executable.js';
import type { ModelOption, ModelParameter, ModelParameterValue } from '../types.js';

const LIST_MODELS_TIMEOUT_MS = 8_000;

const NEON_EFFORT: ModelParameter = {
  id: 'reasoningEffort',
  label: 'Reasoning effort',
  values: [
    { id: 'low', label: 'Low' },
    { id: 'medium', label: 'Medium' },
    { id: 'high', label: 'High' },
    { id: 'xhigh', label: 'Extra High' },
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
    { id: 'xhigh', label: 'Extra High' },
  ],
  defaultId: 'high',
};

/**
 * Fallback Antigravity model catalogue used when `agy models` is unavailable
 * (e.g. offline or not signed in yet).
 */
export const ANTIGRAVITY_MODELS: ModelOption[] = [
  { id: 'gemini-4-neon', label: 'Gemini Neon', parameters: [NEON_EFFORT], supportsImages: true, isDefault: true },
  { id: 'gemini-4-carbon', label: 'Gemini Carbon', parameters: [CARBON_EFFORT], supportsImages: true },
  { id: 'gemini-4-hydrogen', label: 'Gemini Hydrogen', parameters: [HYDROGEN_EFFORT], supportsImages: true },
  { id: 'gemini-pro-orchestrator', label: 'Orchestrator', supportsImages: true },
];

const EFFORT_SUFFIX = /-(low|medium|high|xhigh)$/;
const EFFORT_LABEL_SUFFIX = /\s*\((?:Low|Medium|High|XHigh|Extra High)\)\s*$/i;
const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh'] as const;
const EFFORT_LABELS: Record<string, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra High',
};

/**
 * Parse `agy models` stdout (lines like `gemini-4-neon-high  Gemini Neon (High)`)
 * into grouped `ModelOption[]` with `reasoningEffort` parameters.
 * The first effort seen per model family is preserved as `defaultId`, and the
 * first model family is marked `isDefault: true`.
 */
export function parseAntigravityModelsOutput(stdout: string): ModelOption[] {
  const groups = new Map<
    string,
    { id: string; label: string; efforts: Set<string>; defaultEffort?: string }
  >();
  const order: string[] = [];

  for (const rawLine of stdout.split(/\r?\n/)) {
    // Strip spinner segments separated by `\r` and ANSI escape codes.
    const clean = rawLine
      .replace(/.*\r/, '')
      .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
      .trim();
    if (!clean || clean.startsWith('Fetching ') || clean.startsWith('ERROR:') || clean.startsWith('Failed ')) {
      continue;
    }
    const match = /^([a-z0-9][a-z0-9._-]*)\s{2,}(.+)$/.exec(clean);
    if (!match) continue;
    const rawId = match[1]!;
    const rawLabel = match[2]!.trim();

    const effortMatch = EFFORT_SUFFIX.exec(rawId);
    if (effortMatch) {
      const effort = effortMatch[1]!;
      const baseId = rawId.slice(0, -effortMatch[0].length);
      const baseLabel = rawLabel.replace(EFFORT_LABEL_SUFFIX, '').trim() || baseId;
      let group = groups.get(baseId);
      if (!group) {
        group = { id: baseId, label: baseLabel, efforts: new Set(), defaultEffort: effort };
        groups.set(baseId, group);
        order.push(baseId);
      }
      group.efforts.add(effort);
    } else if (!groups.has(rawId)) {
      groups.set(rawId, { id: rawId, label: rawLabel, efforts: new Set() });
      order.push(rawId);
    }
  }

  return order.map((id, index) => {
    const group = groups.get(id)!;
    const values: ModelParameterValue[] = EFFORT_ORDER
      .filter((level) => group.efforts.has(level))
      .map((level) => ({ id: level, label: EFFORT_LABELS[level] ?? level }));
    const parameters: ModelParameter[] | undefined =
      values.length > 0
        ? [
            {
              id: 'reasoningEffort',
              label: 'Reasoning effort',
              values,
              ...(group.defaultEffort ? { defaultId: group.defaultEffort } : {}),
            },
          ]
        : undefined;
    return {
      id: group.id,
      label: group.label,
      ...(parameters ? { parameters } : {}),
      supportsImages: true,
      ...(index === 0 ? { isDefault: true } : {}),
    };
  });
}

/**
 * Query `agy models` for the account's live model list; fall back to
 * {@link ANTIGRAVITY_MODELS} when offline or unavailable.
 */
export async function listAntigravityModels(
  bin?: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ModelOption[]> {
  if (!bin) return ANTIGRAVITY_MODELS;
  try {
    const result = await runExecutable(bin, ['models'], {
      env,
      timeoutMs: LIST_MODELS_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    });
    if (!result.ok) return ANTIGRAVITY_MODELS;
    const parsed = parseAntigravityModelsOutput(result.stdout);
    return parsed.length > 0 ? parsed : ANTIGRAVITY_MODELS;
  } catch {
    return ANTIGRAVITY_MODELS;
  }
}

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
