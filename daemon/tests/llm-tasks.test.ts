import { describe, expect, it } from 'vitest';
import {
  configuredDefaultModel,
  configuredMemoryModel,
  MEMORY_MODEL_DISABLED_SENTINEL,
  SETTING_DEFAULT_MODEL,
  SETTING_MEMORY_MODEL,
  syncModelDefaults,
  validateModelSelection,
  writeMemoryModelSetting,
  type ModelCatalogProvider,
  type ModelSettingsStore,
} from '../src/llm/model-selection';
import { completeJson, completeText, LlmTaskError } from '../src/llm/tasks';
import type { LlmRequest } from '../src/llm/types';

function makeStore(initial: Record<string, string> = {}): ModelSettingsStore & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getSetting: (key) => data.get(key) ?? null,
    setSetting: (key, value) => {
      data.set(key, value);
    },
    deleteSetting: (key) => {
      data.delete(key);
    },
  };
}

describe('llm/model-selection', () => {
  const deepseek: ModelCatalogProvider = {
    id: 'deepseek',
    label: 'DeepSeek',
    hasApiKey: true,
    models: [
      { id: 'deepseek-chat', label: 'DeepSeek Chat', enabled: true },
      { id: 'deepseek-off', label: 'Off', enabled: false },
    ],
  };
  const anthropic: ModelCatalogProvider = {
    id: 'anthropic',
    label: 'Anthropic',
    hasApiKey: true,
    models: [{ id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', enabled: true }],
  };
  const unconfigured: ModelCatalogProvider = {
    id: 'openai',
    label: 'OpenAI',
    hasApiKey: false,
    models: [{ id: 'gpt-5', enabled: true }],
  };

  it('auto-populates both default_model and memory_model from the first usable model (preferring non-reasoning for memory)', () => {
    const store = makeStore();
    const res = syncModelDefaults(store, [unconfigured, deepseek, anthropic]);
    expect(res).toEqual({
      defaultModel: 'deepseek:deepseek-chat',
      memoryModel: 'deepseek:deepseek-chat',
      defaultModelChanged: true,
      memoryModelChanged: true,
    });
    expect(configuredDefaultModel(store.getSetting)).toBe('deepseek:deepseek-chat');
    expect(configuredMemoryModel(store.getSetting)).toBe('deepseek:deepseek-chat');

    // When the first model is a heavy reasoning model, memory_model prefers a lighter non-reasoning sibling.
    const heavyFirst: ModelCatalogProvider = {
      id: 'ds',
      label: 'DeepSeek',
      hasApiKey: true,
      models: [
        { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner', enabled: true },
        { id: 'deepseek-chat', label: 'DeepSeek Chat', enabled: true },
      ],
    };
    const store2 = makeStore();
    const res2 = syncModelDefaults(store2, [heavyFirst]);
    expect(res2.defaultModel).toBe('ds:deepseek-reasoner');
    expect(res2.memoryModel).toBe('ds:deepseek-chat');
  });

  it('respects explicit memory disable across later provider changes', () => {
    const store = makeStore();
    syncModelDefaults(store, [deepseek]);
    writeMemoryModelSetting(store, null);
    expect(store.getSetting(SETTING_MEMORY_MODEL)).toBe(MEMORY_MODEL_DISABLED_SENTINEL);
    expect(configuredMemoryModel(store.getSetting)).toBeNull();

    const res = syncModelDefaults(store, [deepseek, anthropic]);
    expect(res.memoryModel).toBeNull();
    expect(res.memoryModelChanged).toBe(false);
    expect(store.getSetting(SETTING_MEMORY_MODEL)).toBe(MEMORY_MODEL_DISABLED_SENTINEL);
  });

  it('advances stale default_model to the next usable model and clears stale memory_model', () => {
    const store = makeStore({
      [SETTING_DEFAULT_MODEL]: 'deepseek:deepseek-chat',
      [SETTING_MEMORY_MODEL]: 'deepseek:deepseek-chat',
    });
    const res = syncModelDefaults(store, [anthropic]);
    expect(res.defaultModel).toBe('anthropic:claude-sonnet-4-6');
    expect(res.defaultModelChanged).toBe(true);
    expect(res.memoryModel).toBeNull();
    expect(res.memoryModelChanged).toBe(true);
    expect(store.getSetting(SETTING_MEMORY_MODEL)).toBe(MEMORY_MODEL_DISABLED_SENTINEL);
    expect(configuredMemoryModel(store.getSetting)).toBeNull();

    // Subsequent unrelated provider edits must NOT silently re-enable memory extraction.
    const nextSync = syncModelDefaults(store, [anthropic, deepseek]);
    expect(nextSync.memoryModel).toBeNull();
    expect(nextSync.memoryModelChanged).toBe(false);
    expect(store.getSetting(SETTING_MEMORY_MODEL)).toBe(MEMORY_MODEL_DISABLED_SENTINEL);

    // Removing the last usable provider clears default_model completely.
    const cleared = syncModelDefaults(store, [unconfigured]);
    expect(cleared.defaultModel).toBeNull();
    expect(store.getSetting(SETTING_DEFAULT_MODEL)).toBeNull();
  });

  it('rejects disabled models and providers without keys', () => {
    expect(validateModelSelection('deepseek:deepseek-chat', [deepseek])).toBe('deepseek:deepseek-chat');
    expect(validateModelSelection('deepseek:deepseek-off', [deepseek])).toBeNull();
    expect(validateModelSelection('openai:gpt-5', [unconfigured])).toBeNull();
  });
});

describe('llm/tasks', () => {
  it('completes text and extracts fenced JSON objects and arrays', async () => {
    let captured: LlmRequest | null = null;
    const target = {
      provider: {
        id: 'stub',
        complete: async (req: LlmRequest) => {
          captured = req;
          return { text: '```json\n{"ok":true,"name":"bot"}\n```' };
        },
      },
      model: 'stub-model',
    };

    const parsed = await completeJson({
      target,
      system: 'sys',
      user: 'hello',
      maxTokens: 100,
      parse: (v) => v as { ok: boolean; name: string },
    });
    expect(parsed).toEqual({ ok: true, name: 'bot' });
    expect(captured?.maxTokens).toBe(100);

    const arr = await completeJson({
      target: {
        provider: { id: 'stub', complete: async () => ({ text: 'prefix [1, 2, 3] suffix' }) },
        model: 'stub-model',
      },
      system: 'sys',
      user: 'list',
      root: 'array',
      parse: (v) => (Array.isArray(v) ? (v as number[]) : null),
    });
    expect(arr).toEqual([1, 2, 3]);
  });

  it('normalizes empty responses, malformed JSON, and timeouts into LlmTaskError', async () => {
    await expect(
      completeText({
        target: { provider: { id: 'stub', complete: async () => ({ text: '   ' }) }, model: 'm' },
        system: 's',
        user: 'u',
      }),
    ).rejects.toMatchObject({ name: 'LlmTaskError', code: 'empty_response' });

    await expect(
      completeJson({
        target: { provider: { id: 'stub', complete: async () => ({ text: 'not json' }) }, model: 'm' },
        system: 's',
        user: 'u',
        parse: () => ({}),
      }),
    ).rejects.toMatchObject({ name: 'LlmTaskError', code: 'bad_json' });

    await expect(
      completeText({
        target: {
          provider: {
            id: 'stub',
            complete: async () => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              throw err;
            },
          },
          model: 'm',
        },
        system: 's',
        user: 'u',
      }),
    ).rejects.toBeInstanceOf(LlmTaskError);

    // External signal abort maps to `cancelled`, distinct from internal `timeout`.
    const external = new AbortController();
    external.abort('user_cancelled');
    await expect(
      completeText({
        target: {
          provider: {
            id: 'stub',
            complete: async (req) => {
              if (req.signal?.aborted) {
                const err = new Error('aborted');
                err.name = 'AbortError';
                throw err;
              }
              return { text: 'ok' };
            },
          },
          model: 'm',
        },
        system: 's',
        user: 'u',
        signal: external.signal,
      }),
    ).rejects.toMatchObject({ name: 'LlmTaskError', code: 'cancelled' });
  });
});
