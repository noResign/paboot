import { describe, expect, it } from 'vitest';
import { quotaBadge, quotaUnavailableLabel, resetCountdown } from './quotaBadge';
import type { RuntimeQuotaDto } from '../../../../shared/contract';

const NOW = 1_700_000_000_000;

function quota(overrides: Partial<RuntimeQuotaDto> = {}): RuntimeQuotaDto {
  return {
    runtime: 'claude',
    billing: 'subscription',
    supported: true,
    reason: null,
    planType: 'max',
    windows: [
      { id: 'five_hour', label: '5 小时', utilization: 39, resetsAt: NOW + 2 * 3_600_000, windowMins: 300 },
      { id: 'seven_day', label: '每周', utilization: 14, resetsAt: NOW + 72 * 3_600_000, windowMins: 10_080 },
    ],
    fetchedAt: NOW,
    error: null,
    ...overrides,
  };
}

describe('quotaBadge', () => {
  it('shows the remaining share per window for a subscription', () => {
    const badge = quotaBadge(quota(), NOW);
    expect(badge?.text).toBe('5 小时 剩 61% · 每周 剩 86%');
    expect(badge?.title).toContain('套餐 max');
    expect(badge?.title).toContain('5 小时：已用 39% · 剩 61% · 2 小时后重置');
    expect(badge?.title).toContain('每周：已用 14% · 剩 86% · 3 天后重置');
  });

  it('hides the badge for an API-key login', () => {
    expect(quotaBadge(quota({ billing: 'api_key', supported: false }), NOW)).toBeNull();
  });

  it('hides the badge when the runtime has no plan surface', () => {
    expect(quotaBadge(quota({ supported: false, reason: 'not_logged_in', windows: [] }), NOW)).toBeNull();
    expect(quotaBadge(null, NOW)).toBeNull();
  });

  it('keeps a 100% used window readable instead of dropping it', () => {
    const badge = quotaBadge(
      quota({ windows: [{ id: 'five_hour', label: '5 小时', utilization: 100, resetsAt: null, windowMins: 300 }] }),
      NOW,
    );
    expect(badge?.text).toBe('5 小时 剩 0%');
    expect(badge?.title).toBe('套餐 max\n5 小时：已用 100% · 剩 0%');
  });
});

describe('resetCountdown', () => {
  it('names minutes, hours and days and stays silent without a timestamp', () => {
    expect(resetCountdown(NOW + 30 * 60_000, NOW)).toBe('30 分钟后重置');
    expect(resetCountdown(NOW + 5 * 3_600_000, NOW)).toBe('5 小时后重置');
    expect(resetCountdown(NOW + 30 * 3_600_000, NOW)).toBe('30 小时后重置');
    expect(resetCountdown(NOW + 72 * 3_600_000, NOW)).toBe('3 天后重置');
    expect(resetCountdown(NOW + 10_000, NOW)).toBe('即将重置');
    expect(resetCountdown(NOW - 1_000, NOW)).toBe('即将重置');
    expect(resetCountdown(null, NOW)).toBe('');
  });
});

describe('quotaUnavailableLabel', () => {
  it('explains why non-subscription or unavailable runtimes have no rolling windows', () => {
    expect(quotaUnavailableLabel(quota({ billing: 'api_key', supported: false, reason: 'api_key' }))).toBe(
      'API Key 计费（无滚动额度）',
    );
    expect(
      quotaUnavailableLabel(quota({ billing: 'api_key', supported: false, reason: 'custom_provider' })),
    ).toBe('自定义中转（按量计费）');
    expect(
      quotaUnavailableLabel(quota({ billing: 'none', supported: false, reason: 'not_logged_in' })),
    ).toBe('未登录订阅账号');
    expect(quotaUnavailableLabel(null, 404)).toBe('当前 daemon 暂不支持额度查询');
    expect(quotaUnavailableLabel(null, 500)).toBe('额度查询失败');
  });
});
