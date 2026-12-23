import { describe, expect, it } from 'vitest';
import {
  bucketSessions,
  filterVisibleGroupItems,
  SESSION_HISTORY_WINDOW_MS,
  SESSION_LOAD_MORE_STEP,
  SESSION_PAGE_SIZE,
} from './sessionBuckets';
import type { SessionDto } from '../../../shared/contract';

function session(id: string, over: Partial<SessionDto> = {}): SessionDto {
  return {
    id,
    runtime: 'claude',
    workspaceId: 'ws',
    permissionMode: 'auto',
    model: null,
    modelParameters: null,
    cwd: '/p',
    title: id,
    createdAt: 0,
    lastActiveAt: 0,
    running: false,
    runningRunId: null,
    ...over,
  };
}

const DAY = 24 * 60 * 60 * 1000;

describe('bucketSessions', () => {
  it('keeps a fixed bucket order and sorts all non-actionable sessions in rest by recency regardless of age', () => {
    const now = 100 * DAY;
    const buckets = bucketSessions({
      sessions: [
        session('old-run', { running: true, lastActiveAt: now - 10 * DAY }),
        session('new-run', { running: true, lastActiveAt: now - 60_000 }),
        session('done', { lastActiveAt: now - 30 * DAY }),
      ],
      needsInput: new Set(),
      failed: new Set(),
    });
    expect(SESSION_PAGE_SIZE).toBe(7);
    expect(SESSION_LOAD_MORE_STEP).toBe(3);
    expect(buckets.map((b) => b.id)).toEqual(['needsInput', 'failed', 'rest']);
    expect(buckets[2]?.sessions.map((s) => s.id)).toEqual(['new-run', 'old-run', 'done']);
  });

  it('keeps actionable sessions in needsInput and failed while rest stays sorted by lastActiveAt', () => {
    const now = 100 * DAY;
    const buckets = bucketSessions({
      sessions: [
        session('recent', { lastActiveAt: now - 2 * DAY }),
        session('old', { lastActiveAt: now - 10 * DAY }),
        session('old-waiting', { lastActiveAt: now - 20 * DAY }),
        session('old-running', { running: true, lastActiveAt: now - 5 * DAY }),
      ],
      needsInput: new Set(['old-waiting']),
      failed: new Set(),
    });
    expect(buckets[0]?.sessions.map((s) => s.id)).toEqual(['old-waiting']);
    expect(buckets[2]?.sessions.map((s) => s.id)).toEqual(['recent', 'old-running', 'old']);
  });

  it('lets "waiting on me" beat "running" for the same session', () => {
    const buckets = bucketSessions({
      sessions: [session('s1', { running: true })],
      needsInput: new Set(['s1']),
      failed: new Set(),
    });
    expect(buckets[0]?.sessions.map((s) => s.id)).toEqual(['s1']);
    expect(buckets[2]?.sessions).toEqual([]);
  });

  it('puts a failed session above a merely running one', () => {
    const buckets = bucketSessions({
      sessions: [session('run', { running: true }), session('bad')],
      needsInput: new Set(),
      failed: new Set(['bad']),
    });
    expect(buckets[1]?.sessions.map((s) => s.id)).toEqual(['bad']);
    expect(buckets[2]?.sessions.map((s) => s.id)).toEqual(['run']);
  });

  it('keeps at least 7 items per group and drops inactive items older than 30 days beyond the first page', () => {
    const now = 100 * DAY;
    const items = [
      // 0..6: first 7 guaranteed even if older than 30 days
      ...Array.from({ length: 7 }, (_, i) =>
        session(`p1-${i}`, { lastActiveAt: now - (35 + i) * DAY }),
      ),
      // 7: within 30 days -> kept in "更多"
      session('within-30d', { lastActiveAt: now - 10 * DAY }),
      // 8: older than 30 days & idle -> hidden from "更多"
      session('stale-idle', { lastActiveAt: now - 45 * DAY }),
      // 9: older than 30 days & running -> exempt
      session('stale-running', { running: true, lastActiveAt: now - 50 * DAY }),
      // 10: older than 30 days & selected -> exempt
      session('stale-selected', { lastActiveAt: now - 60 * DAY }),
    ];
    expect(SESSION_HISTORY_WINDOW_MS).toBe(30 * DAY);
    const visible = filterVisibleGroupItems(items, { now, selectedId: 'stale-selected' });
    expect(visible.map((s) => s.id)).toEqual([
      'p1-0',
      'p1-1',
      'p1-2',
      'p1-3',
      'p1-4',
      'p1-5',
      'p1-6',
      'within-30d',
      'stale-running',
      'stale-selected',
    ]);
  });
});
