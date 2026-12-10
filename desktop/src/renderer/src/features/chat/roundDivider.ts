import type { PanelRoundDto } from '../../../../shared/contract';

export function roundDividerTitle(round: PanelRoundDto): string {
  if (round.round === 0) return '勘察简报';
  const phase =
    round.phase === 'diverge'
      ? '独立提案'
      : round.phase === 'critique'
        ? '互评'
        : round.phase === 'synth'
          ? '收敛方案'
          : '阶段小结';
  return `第 ${round.round} 轮 · ${phase}`;
}
