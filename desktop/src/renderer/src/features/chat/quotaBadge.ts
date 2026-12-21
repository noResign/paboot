import type { QuotaWindowDto, RuntimeQuotaDto } from '../../../../shared/contract';

/**
 * The quota line shown in the model picker's header.
 *
 * Deliberately `null` for everything that is not a *subscription*: a pasted
 * `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` is billed per token and has no rolling
 * window, and an empty badge is worse than no badge. Non-subscription answers
 * are expected (most runtimes) — the picker just renders nothing.
 */
export interface QuotaBadge {
  /** Compact line for the picker header: `5 小时 剩 61% · 每周 剩 86%`. */
  text: string;
  /** Tooltip: plan name, used/left per window, and each reset countdown. */
  title: string;
}

export function quotaBadge(
  quota: RuntimeQuotaDto | null | undefined,
  now: number = Date.now(),
): QuotaBadge | null {
  if (!quota || quota.billing !== 'subscription' || !quota.supported) return null;
  const windows = quota.windows.filter((window) => Number.isFinite(window.utilization));
  if (windows.length === 0) return null;

  const text = windows
    .map((window) => `${window.label} 剩 ${remainingPercent(window)}%`)
    .join(' · ');

  const lines: string[] = [];
  if (quota.planType) lines.push(`套餐 ${quota.planType}`);
  for (const window of windows) {
    const reset = resetCountdown(window.resetsAt, now);
    lines.push(
      `${window.label}：已用 ${window.utilization}% · 剩 ${remainingPercent(window)}%` +
        (reset ? ` · ${reset}` : ''),
    );
  }
  return { text, title: lines.join('\n') };
}

export function remainingPercent(window: QuotaWindowDto): number {
  // `utilization` is what the runtime reports; the operator reads the reverse.
  return Math.max(0, Math.min(100, Math.round(100 - window.utilization)));
}

/** Human-readable reason shown in Settings when a runtime has no rolling quota. */
export function quotaUnavailableLabel(
  quota: RuntimeQuotaDto | null | undefined,
  failedStatus?: number | null,
): string {
  if (!quota) {
    return failedStatus === 404 ? '当前 daemon 暂不支持额度查询' : '额度查询失败';
  }
  if (quota.reason === 'custom_provider') return '自定义中转（按量计费）';
  if (quota.reason === 'custom_model') return '自定义模型（按量计费）';
  if (quota.billing === 'api_key') return 'API Key 计费（无滚动额度）';
  switch (quota.reason) {
    case 'not_logged_in':
      return '未登录订阅账号';
    case 'token_expired':
      return '订阅凭据已过期';
    case 'disabled':
      return '已关闭非对话流量';
    case 'fetch_failed':
      return '额度获取失败';
    case 'no_data':
      return '暂无额度数据';
    default:
      return '不支持订阅额度';
  }
}

/** `2 小时后重置` / `3 天后重置`; empty when the runtime reported no reset time. */
export function resetCountdown(resetsAt: number | null, now: number = Date.now()): string {
  if (resetsAt === null || !Number.isFinite(resetsAt)) return '';
  const delta = resetsAt - now;
  if (delta <= 0) return '即将重置';
  const minutes = Math.round(delta / 60_000);
  if (minutes < 1) return '即将重置';
  if (minutes < 60) return `${minutes} 分钟后重置`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} 小时后重置`;
  return `${Math.round(hours / 24)} 天后重置`;
}
