import type { KnowledgePlanStatus } from '../../../../shared/contract';

/** One label set for every plan surface (cabinet list, picker, preview, knowledge). */
export const PLAN_STATUS_LABELS: Record<KnowledgePlanStatus, string> = {
  draft: '草稿',
  implementing: '实现中',
  done: '已完成',
  abandoned: '已放弃',
};

export function planStatusLabel(status: string | null | undefined): string {
  if (!status) return '';
  return PLAN_STATUS_LABELS[status as KnowledgePlanStatus] ?? status;
}
