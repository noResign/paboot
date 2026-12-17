import { describe, expect, it } from 'vitest';
import {
  ANTIGRAVITY_MODELS,
  listAntigravityModels,
  resolveAcpModelConfig,
} from '../src/runtimes/antigravity/models';

describe('listAntigravityModels', () => {
  it('exposes the default Antigravity model catalogue with reasoningEffort knobs', () => {
    const models = listAntigravityModels();
    expect(models).toBe(ANTIGRAVITY_MODELS);
    expect(models.map((m) => m.id)).toEqual([
      'gemini-4-neon',
      'gemini-4-carbon',
      'gemini-4-hydrogen',
      'gemini-pro-orchestrator',
    ]);
    const neon = models.find((m) => m.id === 'gemini-4-neon');
    expect(neon?.parameters?.[0]?.id).toBe('reasoningEffort');
    expect(neon?.parameters?.[0]?.values.map((v) => v.id)).toEqual(['low', 'medium', 'high', 'xhigh']);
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
