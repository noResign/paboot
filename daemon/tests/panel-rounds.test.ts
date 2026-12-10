import { describe, expect, it } from 'vitest';
import type { AgentTaskRow } from '../src/db/db';
import { MAX_PENDING_OPS, parseOps } from '../src/panels/ops';
import { buildPanelRounds, sumPanelUsage } from '../src/panels/rounds';

function task(overrides: Partial<AgentTaskRow> & { id: string }): AgentTaskRow {
  return {
    session_id: 's1',
    turn_id: 't1',
    agent_id: 'agent_a',
    source: 'panel',
    parent_task_id: null,
    prompt: '',
    status: 'done',
    needs_write: 0,
    blocked_kind: null,
    blocked_value: null,
    message_id: null,
    run_id: null,
    snapshot_seq: 0,
    panel_id: 'panel_1',
    panel_phase: 'diverge',
    panel_round: 1,
    created_at: 1000,
    started_at: 1000,
    ended_at: 2000,
    error: null,
    ...overrides,
  };
}

describe('buildPanelRounds', () => {
  it('groups tasks by round and attaches the digest', () => {
    const tasks = [
      task({ id: 'scout', agent_id: 'host', panel_phase: 'scout', panel_round: 0, message_id: 10 }),
      task({
        id: 'a',
        agent_id: 'agent_a',
        panel_phase: 'diverge',
        panel_round: 1,
        message_id: 11,
        run_id: 'run_a',
      }),
      task({
        id: 'b',
        agent_id: 'agent_b',
        panel_phase: 'diverge',
        panel_round: 1,
        status: 'failed',
        error: 'boom',
        message_id: null,
        ended_at: 1800,
      }),
      task({
        id: 'c',
        agent_id: 'agent_c',
        panel_phase: 'diverge',
        panel_round: 1,
        message_id: 12,
        run_id: 'run_c',
      }),
      task({
        id: 'digest',
        agent_id: 'host',
        panel_phase: 'digest',
        panel_round: 1,
        message_id: 13,
        run_id: 'run_digest',
      }),
      task({ id: 'critique', agent_id: 'agent_a', panel_phase: 'critique', panel_round: 2, message_id: 14 }),
      task({ id: 'other', panel_id: 'panel_2', message_id: 99 }),
    ];
    const messages = new Map([
      ['scout', { id: 10, content: 'scout' }],
      ['a', { id: 11, content: 'a' }],
      ['c', { id: 12, content: 'c' }],
      ['digest', { id: 13, content: '本轮主要分歧在缓存策略。' }],
      ['critique', { id: 14, content: 'critique' }],
      ['other', { id: 99, content: 'other' }],
    ]);

    const result = buildPanelRounds({
      panelId: 'panel_1',
      tasks,
      messageFor: (taskId) => messages.get(taskId),
      agentName: (agentId) => (agentId === 'agent_b' ? '架构' : agentId),
    });

    expect(result.rounds.map((round) => round.round)).toEqual([0, 1, 2]);
    expect(result.rounds[0]).toMatchObject({
      phase: 'scout',
      firstRunId: null,
      summaryRunId: null,
      done: 1,
      failed: 0,
      total: 1,
    });
    expect(result.rounds[1]).toMatchObject({
      phase: 'diverge',
      firstRunId: 'run_a',
      summaryRunId: 'run_digest',
      summary: '本轮主要分歧在缓存策略。',
      done: 2,
      failed: 1,
      total: 3,
    });
    expect(result.rounds[2]).toMatchObject({ phase: 'critique', firstRunId: null });
    expect(result.failures).toEqual([
      { agentId: 'agent_b', name: '架构', taskId: 'b', error: 'boom' },
    ]);
  });

  it('clears a failure once the same advisor succeeds in a retry', () => {
    const result = buildPanelRounds({
      panelId: 'panel_1',
      tasks: [
        task({
          id: 'failed',
          agent_id: 'agent_a',
          status: 'failed',
          error: 'boom',
          message_id: null,
          created_at: 1000,
        }),
        task({
          id: 'retry',
          agent_id: 'agent_a',
          status: 'done',
          message_id: 2,
          created_at: 2000,
          run_id: 'run_retry',
        }),
      ],
      messageFor: () => undefined,
      agentName: (id) => id,
    });
    expect(result.failures).toEqual([]);
    expect(result.rounds[0]).toMatchObject({ done: 1, failed: 0, total: 1 });
  });

  it('aggregates cumulative usage per round, including the digest', () => {
    const result = buildPanelRounds({
      panelId: 'panel_1',
      tasks: [
        task({ id: 'a', run_id: 'r1', message_id: 1 }),
        task({ id: 'b', run_id: 'r2', message_id: 2 }),
        task({
          id: 'digest',
          panel_phase: 'digest',
          run_id: 'r3',
          message_id: 3,
        }),
      ],
      messageFor: (taskId) => (taskId === 'digest' ? { id: 3, content: 'summary' } : undefined),
      agentName: (id) => id,
      runUsage: (runId) =>
        runId === 'r1'
          ? { inputTokens: 1_000, outputTokens: 500, costUsd: 0.01, durationMs: 1_000 }
          : runId === 'r2'
            ? { inputTokens: 2_000, outputTokens: 0, costUsd: null, durationMs: 1_000 }
            : { inputTokens: 100, outputTokens: 50, costUsd: 0.001, durationMs: 500 },
    });
    const usage = result.rounds[0]!.usage;
    expect(usage).toMatchObject({
      calls: 3,
      inputTokens: 3_100,
      outputTokens: 550,
    });
    expect(usage?.costUsd).toBeCloseTo(0.011);
    expect(usage?.ms).toBe(1_000);
    expect(sumPanelUsage(result.rounds)).toMatchObject({ calls: 3, inputTokens: 3_100 });
  });

  it('leaves endedAt null while any task in the round is still running', () => {
    const result = buildPanelRounds({
      panelId: 'panel_1',
      tasks: [
        task({ id: 'a', message_id: 1 }),
        task({ id: 'b', status: 'running', ended_at: null, message_id: null }),
      ],
      messageFor: () => undefined,
      agentName: (id) => id,
    });
    expect(result.rounds[0]?.endedAt).toBeNull();
  });

  it('parses legacy string notes and rejects malformed ops', () => {
    const ops = parseOps(
      JSON.stringify(['旧补充', { kind: 'note', text: '新补充', agentId: 'a' }, { kind: 'nope' }, null]),
    );
    expect(ops).toHaveLength(2);
    expect(ops[0]).toMatchObject({ kind: 'note', text: '旧补充', agentId: null });
    expect(ops[1]).toMatchObject({ kind: 'note', text: '新补充', agentId: 'a' });
    expect(parseOps('not json')).toEqual([]);
  });

  it('caps the pending queue', () => {
    const raw = JSON.stringify(
      Array.from({ length: MAX_PENDING_OPS + 5 }, (_, index) => `note-${index}`),
    );
    const ops = parseOps(raw);
    expect(ops).toHaveLength(MAX_PENDING_OPS);
    expect(ops[0]).toMatchObject({ kind: 'note', text: 'note-5' });
  });

  it('ignores tasks without a panel round and non-digest-only groups', () => {
    const result = buildPanelRounds({
      panelId: 'panel_1',
      tasks: [
        task({ id: 'no-round', panel_round: null }),
        task({ id: 'digest-only', panel_phase: 'digest', panel_round: 3 }),
      ],
      messageFor: () => undefined,
      agentName: (id) => id,
    });
    expect(result.rounds).toEqual([]);
    expect(result.failures).toEqual([]);
  });
});
