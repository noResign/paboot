import { describe, expect, it } from 'vitest';
import type { PanelRoundDto } from '../../../../shared/contract';
import { roundDividerTitle } from './roundDivider';

function round(overrides: Partial<PanelRoundDto>): PanelRoundDto {
  return {
    round: 1,
    phase: 'diverge',
    firstRunId: null,
    summaryRunId: null,
    summary: null,
    done: 0,
    failed: 0,
    total: 0,
    startedAt: 0,
    endedAt: null,
    ...overrides,
  };
}

describe('roundDividerTitle', () => {
  it('labels scout, debate and synthesis rounds distinctly', () => {
    expect(roundDividerTitle(round({ round: 0, phase: 'scout' }))).toBe('勘察简报');
    expect(roundDividerTitle(round({ round: 1, phase: 'diverge' }))).toBe('第 1 轮 · 独立提案');
    expect(roundDividerTitle(round({ round: 2, phase: 'critique' }))).toBe('第 2 轮 · 互评');
    expect(roundDividerTitle(round({ round: 3, phase: 'synth' }))).toBe('第 3 轮 · 收敛方案');
  });
});
