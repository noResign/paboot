import { describe, expect, it } from 'vitest';
import { composeForwardPrompt, forwardTargetCandidates } from './forwardDraft';
import type { SessionDto } from '../../../../shared/contract';

function makeSession(overrides: Partial<SessionDto>): SessionDto {
  return {
    id: 's1',
    runtime: 'claude',
    workspaceId: 'w1',
    permissionMode: 'auto',
    model: null,
    modelParameters: null,
    cwd: '/tmp/w1',
    title: '会话',
    createdAt: 1,
    lastActiveAt: 100,
    running: false,
    runningRunId: null,
    purpose: null,
    ...overrides,
  };
}

describe('ForwardMessageDialog helpers', () => {
  it('prepends the user note ahead of the Bot conclusion', () => {
    expect(composeForwardPrompt('是否存在这些问题：', '1. 空指针\n2. 缺少测试')).toBe(
      '是否存在这些问题：\n\n1. 空指针\n2. 缺少测试',
    );
    expect(composeForwardPrompt('   ', '  结论正文  ')).toBe('结论正文');
    expect(composeForwardPrompt('  只发附言  ', '')).toBe('只发附言');
  });

  it('filters out self, peer, and task_config sessions and sorts by recency', () => {
    const sessions = [
      makeSession({ id: 'self', lastActiveAt: 500 }),
      makeSession({ id: 'peer', purpose: 'peer', lastActiveAt: 600 }),
      makeSession({ id: 'task', purpose: 'task_config', lastActiveAt: 700 }),
      makeSession({ id: 'older', lastActiveAt: 100 }),
      makeSession({ id: 'newer', lastActiveAt: 300 }),
      makeSession({ id: 'cab', purpose: 'cabinet', lastActiveAt: 200 }),
    ];

    expect(forwardTargetCandidates(sessions, 'self').map((s) => s.id)).toEqual([
      'newer',
      'cab',
      'older',
    ]);
  });
});
