import { describe, expect, it } from 'vitest';
import { Db } from '../src/db/db';

describe('Db.usageForRuns', () => {
  it('keeps the latest cumulative usage frame per run', () => {
    const db = new Db(':memory:');
    db.runs.appendEvent('r1', 1, 'usage', {
      type: 'usage',
      usage: { input_tokens: 10, output_tokens: 2 },
      costUsd: 0.1,
      durationMs: 100,
    });
    db.runs.appendEvent('r1', 2, 'usage', {
      type: 'usage',
      usage: { input_tokens: 30, output_tokens: 5 },
      costUsd: 0.2,
      durationMs: 200,
    });
    // A later context-only frame must not erase the totals.
    db.runs.appendEvent('r1', 3, 'usage', { type: 'usage', usage: null, contextTokens: 900 });
    const usage = db.runs.usageForRuns(['r1']).get('r1');
    expect(usage).toEqual({
      inputTokens: 30,
      outputTokens: 5,
      costUsd: 0.2,
      durationMs: 200,
    });
    db.close();
  });

  it('accepts snake_case, camelCase and prompt/completion shapes', () => {
    const db = new Db(':memory:');
    db.runs.appendEvent('r1', 1, 'usage', {
      type: 'usage',
      usage: { promptTokens: 7, completionTokens: 3 },
    });
    db.runs.appendEvent('r2', 1, 'usage', {
      type: 'usage',
      usage: { inputTokens: 11, outputTokens: 4 },
    });
    const usage = db.runs.usageForRuns(['r1', 'r2']);
    expect(usage.get('r1')).toMatchObject({ inputTokens: 7, outputTokens: 3 });
    expect(usage.get('r2')).toMatchObject({ inputTokens: 11, outputTokens: 4 });
    db.close();
  });

  it('returns an empty map when nothing reported usage', () => {
    const db = new Db(':memory:');
    expect(db.runs.usageForRuns(['missing']).size).toBe(0);
    db.close();
  });
});
