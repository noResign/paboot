import {
  resolveLlmModelDetailed,
  type ModelSlot,
} from './model-selection.js';
import type { LlmRequest } from './types.js';

export type LlmTaskErrorCode =
  | 'no_provider'
  | 'model_unavailable'
  | 'timeout'
  | 'cancelled'
  | 'empty_response'
  | 'bad_json'
  | 'request_failed';

/** Typed error for one-shot internal AI tasks (drafting, titles, summaries, etc.). */
export class LlmTaskError extends Error {
  constructor(
    readonly code: LlmTaskErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'LlmTaskError';
  }
}

/** Narrow model handle accepted by `completeText` / `completeJson` (easy to fake in tests). */
export interface LlmTaskTarget {
  provider: { id: string; complete(req: LlmRequest): Promise<{ text: string }> };
  model: string;
}

export interface LlmTaskModelOptions {
  /** Pre-resolved target (used when caller already holds a live provider, or in unit tests). */
  target?: LlmTaskTarget;
  /** Role slot when resolving automatically. Defaults to `'default'`. */
  slot?: ModelSlot;
  /** Explicit model override (`<provider>:<model>` or bare id). */
  modelId?: string | null;
  /** Settings reader for resolving `default_model` / `memory_model`. */
  getSetting?: (key: string) => string | null;
  /** Optional `PABOOT_MEMORY_MODEL` env fallback when `slot === 'memory'`. */
  envMemoryModel?: string | null;
  /** Process env passed to `loadProviders`. Defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Fall back to first usable model when `slot === 'default'` and setting is empty/stale. */
  allowFallback?: boolean;
}

export interface CompleteTextOptions extends LlmTaskModelOptions {
  system: string;
  user: string;
  maxTokens?: number;
  temperature?: number;
  /** Wall-clock timeout in ms. Defaults to 25_000. */
  timeoutMs?: number;
  /** Optional external abort signal linked with the task timeout. */
  signal?: AbortSignal;
  /** Allow empty text response without throwing `empty_response`. Defaults to `false`. */
  allowEmpty?: boolean;
}

export interface CompleteJsonOptions<T> extends CompleteTextOptions {
  /** Expected JSON root shape: object `{...}` or array `[...]`. Defaults to `'object'`. */
  root?: 'object' | 'array';
  /** Validate and transform the parsed JSON payload. Throw `LlmTaskError('bad_json', ...)` or return `null` on invalid shape. */
  parse: (value: unknown) => T | null;
}

/**
 * Resolve a model target for an internal AI task, distinguishing "no provider
 * configured at all" (`no_provider`) from "requested model is unavailable"
 * (`model_unavailable`).
 */
export async function resolveTaskTarget(options: LlmTaskModelOptions): Promise<LlmTaskTarget> {
  if (options.target) return options.target;

  const result = await resolveLlmModelDetailed({
    ...(options.slot === undefined ? {} : { slot: options.slot }),
    ...(options.modelId === undefined ? {} : { modelId: options.modelId }),
    ...(options.getSetting === undefined ? {} : { getSetting: options.getSetting }),
    ...(options.envMemoryModel === undefined ? {} : { envMemoryModel: options.envMemoryModel }),
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.allowFallback === undefined ? {} : { allowFallback: options.allowFallback }),
  });
  if (!result.ok) {
    throw new LlmTaskError(result.reason, result.message);
  }
  return { provider: result.selection.provider, model: result.selection.model };
}

/**
 * Run a single tool-free text completion with unified model resolution,
 * timeout management, external signal forwarding, and normalized errors.
 */
export async function completeText(options: CompleteTextOptions): Promise<string> {
  const target = await resolveTaskTarget(options);
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = (): void => controller.abort(options.signal?.reason);
  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort(options.signal.reason);
    } else {
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timeoutMs = options.timeoutMs ?? 25_000;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort('timeout');
  }, timeoutMs);
  timer.unref?.();

  try {
    const completion = await target.provider.complete({
      provider: target.provider.id,
      model: target.model,
      system: options.system,
      messages: [{ role: 'user', content: options.user }],
      tools: [],
      ...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
      ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
      signal: controller.signal,
    });
    const text = completion.text.trim();
    if (!text && !options.allowEmpty) {
      throw new LlmTaskError('empty_response', 'the model returned nothing');
    }
    return text;
  } catch (err) {
    if (err instanceof LlmTaskError) throw err;
    if (timedOut) {
      throw new LlmTaskError('timeout', 'generation timed out');
    }
    if (options.signal?.aborted) {
      throw new LlmTaskError('cancelled', 'generation cancelled');
    }
    if ((err as Error)?.name === 'AbortError') {
      throw new LlmTaskError('timeout', 'generation timed out');
    }
    throw new LlmTaskError(
      'request_failed',
      err instanceof Error ? err.message : String(err),
    );
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onExternalAbort);
  }
}

/**
 * Extract a JSON object or array from model output, tolerating markdown code
 * fences and leading/trailing prose.
 */
export function extractJsonPayload(raw: string, root: 'object' | 'array' = 'object'): unknown {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1]!.trim() : raw.trim();
  const open = root === 'array' ? '[' : '{';
  const close = root === 'array' ? ']' : '}';
  const start = body.indexOf(open);
  const end = body.lastIndexOf(close);
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * Run a single tool-free completion expecting a JSON object or array, extract
 * the payload, and validate it via `parse`.
 */
export async function completeJson<T>(options: CompleteJsonOptions<T>): Promise<T> {
  const text = await completeText(options);
  const root = options.root ?? 'object';
  const parsed = extractJsonPayload(text, root);
  if (parsed === null || (root === 'array' && !Array.isArray(parsed))) {
    throw new LlmTaskError(
      'bad_json',
      root === 'array'
        ? 'the model did not return a usable JSON array'
        : 'the model did not return a usable JSON object',
    );
  }
  const result = options.parse(parsed);
  if (result === null) {
    throw new LlmTaskError('bad_json', 'the model returned an invalid JSON payload');
  }
  return result;
}
