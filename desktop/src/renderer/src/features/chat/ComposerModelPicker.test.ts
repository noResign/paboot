import { describe, expect, it } from 'vitest';
import type { ModelOptionDto } from '../../../../shared/contract';
import {
  compatibleModelParameters,
  groupModelsByProvider,
  isMovingTowardSubmenu,
  modelParameterHeading,
  modelProviderLabel,
  primaryParameterValueLabel,
  resolveActiveModel,
} from './ComposerModelPicker';

const MODELS: ModelOptionDto[] = [
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    parameters: [
      {
        id: 'reasoningEffort',
        label: 'Reasoning effort',
        defaultId: 'high',
        values: [
          { id: 'low', label: 'Low' },
          { id: 'medium', label: 'Medium' },
          { id: 'high', label: 'High' },
          { id: 'xhigh', label: 'Extra High' },
        ],
      },
    ],
  },
  {
    id: 'gemini-4-carbon',
    label: 'Gemini 4 Carbon',
    parameters: [
      {
        id: 'reasoningEffort',
        label: 'Reasoning effort',
        defaultId: 'medium',
        values: [
          { id: 'low', label: 'Low' },
          { id: 'medium', label: 'Medium' },
          { id: 'high', label: 'High' },
        ],
      },
    ],
  },
  {
    id: 'gemini-pro-orchestrator',
    label: 'Orchestrator',
  },
];

describe('ComposerModelPicker helpers', () => {
  it('resolves unset model to isDefault when present, otherwise first runtime model', () => {
    expect(resolveActiveModel(null, MODELS)?.id).toBe('gemini-4-neon');
    const markedDefault = MODELS.map((m) =>
      m.id === 'gemini-4-carbon' ? { ...m, isDefault: true } : m,
    );
    expect(resolveActiveModel(null, markedDefault)?.id).toBe('gemini-4-carbon');
    expect(resolveActiveModel('gemini-4-carbon', MODELS)?.id).toBe('gemini-4-carbon');
    expect(resolveActiveModel(null, [])).toBeNull();
  });

  it('shows explicit effort when set and falls back to the model defaultId', () => {
    expect(primaryParameterValueLabel(MODELS[0]!, {})).toBe('High');
    expect(primaryParameterValueLabel(MODELS[0]!, { reasoningEffort: 'xhigh' })).toBe('Extra High');
    expect(primaryParameterValueLabel(MODELS[1]!, null)).toBe('Medium');
    expect(primaryParameterValueLabel(MODELS[2]!, { reasoningEffort: 'high' })).toBeNull();
  });

  it('filters incompatible parameters when switching models', () => {
    expect(compatibleModelParameters(MODELS[1]!, { reasoningEffort: 'xhigh' })).toEqual({});
    expect(compatibleModelParameters(MODELS[1]!, { reasoningEffort: 'high' })).toEqual({
      reasoningEffort: 'high',
    });
    expect(compatibleModelParameters(MODELS[2]!, { reasoningEffort: 'high' })).toEqual({});
  });

  it('renders Thinking effort heading for reasoningEffort', () => {
    expect(modelParameterHeading(MODELS[0]!.parameters![0]!)).toBe('Thinking effort');
  });

  it('detects diagonal pointer movement toward the right-hand submenu', () => {
    const submenu = { left: 300, top: 100, bottom: 260 };
    // Moving diagonally down-right from Sonnet toward Max stays inside the safe triangle.
    expect(isMovingTowardSubmenu({ x: 180, y: 120 }, { x: 240, y: 170 }, submenu)).toBe(true);
    // Moving strictly vertically down to the next row is NOT moving toward the submenu.
    expect(isMovingTowardSubmenu({ x: 180, y: 120 }, { x: 180, y: 165 }, submenu)).toBe(false);
    // Moving leftward away from the submenu switches immediately.
    expect(isMovingTowardSubmenu({ x: 220, y: 140 }, { x: 190, y: 160 }, submenu)).toBe(false);
  });

  it('keeps single-provider models flat and groups multi-provider models by providerLabel', () => {
    expect(groupModelsByProvider(MODELS)).toEqual([
      {
        provider: null,
        items: MODELS.map((option, flatIndex) => ({ option, flatIndex })),
      },
    ]);

    const singleProvider: ModelOptionDto[] = [
      { id: 'deepseek:deepseek-chat', label: 'DeepSeek Chat', providerLabel: 'DeepSeek' },
      { id: 'deepseek:deepseek-reasoner', label: 'DeepSeek Reasoner', providerLabel: 'DeepSeek' },
    ];
    expect(groupModelsByProvider(singleProvider)).toHaveLength(1);
    expect(groupModelsByProvider(singleProvider)[0]?.provider).toBeNull();

    const multiProvider: ModelOptionDto[] = [
      { id: 'anthropic:claude-sonnet-4-6', label: 'Claude Sonnet 4.6', providerLabel: 'Anthropic' },
      { id: 'corp:claude-sonnet-4-6', label: 'Claude Sonnet 4.6', providerLabel: '公司网关' },
      { id: 'anthropic:claude-opus-4-6', label: 'Claude Opus 4.6', providerLabel: 'Anthropic' },
    ];
    const grouped = groupModelsByProvider(multiProvider);
    expect(grouped.map((g) => g.provider)).toEqual(['Anthropic', '公司网关']);
    expect(grouped[0]?.items.map((item) => [item.option.id, item.flatIndex])).toEqual([
      ['anthropic:claude-sonnet-4-6', 0],
      ['anthropic:claude-opus-4-6', 1],
    ]);
    expect(grouped[1]?.items.map((item) => [item.option.id, item.flatIndex])).toEqual([
      ['corp:claude-sonnet-4-6', 2],
    ]);

    // Falls back to the prefix before `:` when older daemons omit providerLabel.
    expect(modelProviderLabel({ id: 'openai:gpt-5', label: 'GPT-5' })).toBe('openai');
    expect(modelProviderLabel({ id: 'sonnet', label: 'Sonnet' })).toBeNull();
  });
});
