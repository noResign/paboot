import { describe, expect, it } from 'vitest';
import {
  ANTIGRAVITY_MODELS,
  listAntigravityModels,
  parseAntigravityModelsOutput,
  resolveAcpModelConfig,
} from '../src/runtimes/antigravity/models';

describe('listAntigravityModels', () => {
  it('falls back to the static catalogue with reasoningEffort knobs and isDefault when no bin is given', async () => {
    const models = await listAntigravityModels();
    expect(models).toBe(ANTIGRAVITY_MODELS);
    expect(models.map((m) => m.id)).toEqual([
      'gemini-4-neon',
      'gemini-4-carbon',
      'gemini-4-hydrogen',
      'gemini-pro-orchestrator',
    ]);
    expect(models[0]?.isDefault).toBe(true);
    const neon = models.find((m) => m.id === 'gemini-4-neon');
    expect(neon?.parameters?.[0]?.id).toBe('reasoningEffort');
    expect(neon?.parameters?.[0]?.values.map((v) => v.id)).toEqual(['low', 'medium', 'high', 'xhigh']);
  });

  it('parses dynamic `agy models` output into grouped models with reasoningEffort parameters', () => {
    const sample = [
      '\r⠋ Fetching models...\r',
      'gemini-4-neon-high            Gemini Neon (High)',
      'gemini-4-neon-xhigh           Gemini Neon (XHigh)',
      'gemini-4-neon-medium          Gemini Neon (Medium)',
      'gemini-4-neon-low             Gemini Neon (Low)',
      'gemini-pro-orchestrator-neon  Orchestrator (Neon)',
      'claude-opus-5-5-medium        Claude Opus 5.5 (Medium)',
      'claude-opus-5-5-high          Claude Opus 5.5 (High)',
    ].join('\n');

    const parsed = parseAntigravityModelsOutput(sample);
    expect(parsed.map((m) => m.id)).toEqual([
      'gemini-4-neon',
      'gemini-pro-orchestrator-neon',
      'claude-opus-5-5',
    ]);
    expect(parsed[0]?.isDefault).toBe(true);
    expect(parsed[0]?.label).toBe('Gemini Neon');
    expect(parsed[0]?.parameters?.[0]?.defaultId).toBe('high');
    expect(parsed[0]?.parameters?.[0]?.values.map((v) => v.id)).toEqual(['low', 'medium', 'high', 'xhigh']);

    expect(parsed[1]?.label).toBe('Orchestrator (Neon)');
    expect(parsed[1]?.parameters).toBeUndefined();

    expect(parsed[2]?.label).toBe('Claude Opus 5.5');
    expect(parsed[2]?.parameters?.[0]?.defaultId).toBe('medium');
    expect(parsed[2]?.parameters?.[0]?.values.map((v) => v.id)).toEqual(['medium', 'high']);
  });
});

describe('resolveAcpModelConfig', () => {
  it('uses a separate effort config option when the server advertises one', () => {
    const updates = resolveAcpModelConfig('gemini-4-neon', 'high', [
      { id: 'model', options: [{ value: 'gemini-4-neon' }] },
      { id: 'reasoning_effort', options: [{ value: 'low' }, { value: 'high' }] },
    ]);
    expect(updates).toEqual({
      model: { configId: 'model', value: 'gemini-4-neon' },
      effort: { configId: 'reasoning_effort', value: 'high' },
    });
  });

  it('folds effort into suffixed model id when server has no effort config option', () => {
    const updates = resolveAcpModelConfig('gemini-4-neon', 'xhigh', [
      { id: 'model', options: [{ value: 'gemini-4-neon-high' }, { value: 'gemini-4-neon-xhigh' }] },
    ]);
    expect(updates).toEqual({
      model: { configId: 'model', value: 'gemini-4-neon-xhigh' },
    });
  });

  it('keeps base model id when suffixed value is not in advertised model options', () => {
    const updates = resolveAcpModelConfig('gemini-pro-orchestrator', 'high', [
      { id: 'model', options: [{ value: 'gemini-pro-orchestrator' }] },
    ]);
    expect(updates).toEqual({
      model: { configId: 'model', value: 'gemini-pro-orchestrator' },
    });
  });

  it('omits model update when model is unset or default', () => {
    expect(resolveAcpModelConfig(undefined, undefined, [])).toEqual({});
    expect(resolveAcpModelConfig('default', undefined, [])).toEqual({});
  });
});
