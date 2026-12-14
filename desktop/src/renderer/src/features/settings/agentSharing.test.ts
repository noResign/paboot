import { describe, expect, it } from 'vitest';
import { sharingButtonLabel, sharingStatusLabel } from './agentSharing';
import type { PeerExposedAgentDto } from '../../../../shared/contract';

function exposure(access: 'read' | 'write', enabled = true): PeerExposedAgentDto {
  return {
    agentId: 'agent-1',
    enabled,
    hasTokens: true,
    contract: {
      agentId: 'agent-1',
      publicName: '测试助手',
      summary: '测试',
      access,
      maxConcurrentRuns: 1,
      quota: {
        runsPerHour: 20,
        maxInputTokensPerRun: 20_000,
        maxWallClockMs: 600_000,
      },
      capture: false,
      protocolVersion: 2,
      version: 1,
    },
  };
}

describe('assistant sharing labels', () => {
  it('shows the persisted access mode without opening the sharing panel', () => {
    expect(sharingStatusLabel(exposure('read'))).toBe('已共享 · 只读');
    expect(sharingStatusLabel(exposure('write'))).toBe('已共享 · 可读写');
    expect(sharingStatusLabel(exposure('write', false))).toBe('共享暂停');
  });

  it('turns the row action into sharing management once exposed', () => {
    expect(sharingButtonLabel(false, null)).toBe('共享');
    expect(sharingButtonLabel(false, exposure('read'))).toBe('管理共享');
    expect(sharingButtonLabel(true, exposure('read'))).toBe('收起共享');
  });
});
