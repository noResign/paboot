import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { Db } from '../src/db/db';
import {
  adoptLeader,
  createAgent,
  isValidHistoryRetentionDays,
  updateAgent,
} from '../src/agents';
import { pruneDirectBotHistory } from '../src/runs/direct-bot-retention';
import type { AppContext } from '../src/app/context';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makeDb(): { db: Db; sql: DatabaseSync; workspaceId: string; cwd: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paboot-retention-'));
  dirs.push(dir);
  const cwd = path.join(dir, 'ws');
  fs.mkdirSync(cwd, { recursive: true });
  const file = path.join(dir, 'paboot.sqlite');
  const db = new Db(file);
  const sql = new DatabaseSync(file);
  const ws = db.workspaces.createWorkspace({ name: 'test', path: cwd });
  return { db, sql, workspaceId: ws.id, cwd };
}

describe('per-bot direct chat history retention', () => {
  it('validates retention days range', () => {
    expect(isValidHistoryRetentionDays(null)).toBe(true);
    expect(isValidHistoryRetentionDays(1)).toBe(true);
    expect(isValidHistoryRetentionDays(30)).toBe(true);
    expect(isValidHistoryRetentionDays(365)).toBe(true);
    expect(isValidHistoryRetentionDays(0)).toBe(false);
    expect(isValidHistoryRetentionDays(-7)).toBe(false);
    expect(isValidHistoryRetentionDays(366)).toBe(false);
    expect(isValidHistoryRetentionDays(7.5)).toBe(false);
    expect(isValidHistoryRetentionDays('30')).toBe(false);
  });

  it('prunes expired history per Bot according to each Bot historyRetentionDays', async () => {
    const { db, sql, workspaceId, cwd } = makeDb();
    const workspace = db.workspaces.getWorkspace(workspaceId)!;

    const reviewBot = createAgent(db, workspace, {
      workspaceId,
      name: '审阅',
      kind: 'runtime',
      runtime: 'claude',
      readOnly: true,
      historyRetentionDays: 7,
    });
    const advisorBot = createAgent(db, workspace, {
      workspaceId,
      name: '顾问',
      kind: 'runtime',
      runtime: 'claude',
      readOnly: true,
      historyRetentionDays: null,
    });

    const reviewSession = db.sessions.createSession({
      id: 'direct-review',
      runtime: 'claude',
      workspaceId,
      permissionMode: 'ask',
      cwd,
      directAgentId: reviewBot.id,
    });
    adoptLeader(db, { id: reviewSession.id, workspaceId }, reviewBot);

    const advisorSession = db.sessions.createSession({
      id: 'direct-advisor',
      runtime: 'claude',
      workspaceId,
      permissionMode: 'ask',
      cwd,
      directAgentId: advisorBot.id,
    });
    adoptLeader(db, { id: advisorSession.id, workspaceId }, advisorBot);

    const normal = db.sessions.createSession({
      id: 'normal-1',
      runtime: 'claude',
      workspaceId,
      permissionMode: 'ask',
      cwd,
    });

    const now = Date.now();
    const tenDaysAgo = now - 10 * 24 * 60 * 60 * 1000;
    const oneDayAgo = now - 1 * 24 * 60 * 60 * 1000;

    const oldReviewMsg = db.messages.addCommittedMessage({
      sessionId: reviewSession.id,
      role: 'user',
      content: 'old review',
      agentId: null,
      turnId: null,
      taskId: null,
    });
    const newReviewMsg = db.messages.addCommittedMessage({
      sessionId: reviewSession.id,
      role: 'user',
      content: 'recent review',
      agentId: null,
      turnId: null,
      taskId: null,
    });
    const oldAdvisorMsg = db.messages.addCommittedMessage({
      sessionId: advisorSession.id,
      role: 'user',
      content: 'old advisor',
      agentId: null,
      turnId: null,
      taskId: null,
    });
    const oldNormalMsg = db.messages.addCommittedMessage({
      sessionId: normal.id,
      role: 'user',
      content: 'old normal',
      agentId: null,
      turnId: null,
      taskId: null,
    });

    sql.prepare(`UPDATE messages SET created_at = ? WHERE id = ?`).run(tenDaysAgo, oldReviewMsg);
    sql.prepare(`UPDATE messages SET created_at = ? WHERE id = ?`).run(oneDayAgo, newReviewMsg);
    sql.prepare(`UPDATE messages SET created_at = ? WHERE id = ?`).run(tenDaysAgo, oldAdvisorMsg);
    sql.prepare(`UPDATE messages SET created_at = ? WHERE id = ?`).run(tenDaysAgo, oldNormalMsg);

    db.runs.createRun({
      id: 'run-old',
      sessionId: reviewSession.id,
      runtime: 'claude',
      status: 'completed',
      prompt: 'old review',
    });
    sql.prepare(`UPDATE runs SET started_at = ? WHERE id = 'run-old'`).run(tenDaysAgo);

    db.runs.createRun({
      id: 'run-new',
      sessionId: reviewSession.id,
      runtime: 'claude',
      status: 'completed',
      prompt: 'recent review',
    });
    sql.prepare(`UPDATE runs SET started_at = ? WHERE id = 'run-new'`).run(oneDayAgo);

    const ctx = { db } as unknown as AppContext;
    const summary = await pruneDirectBotHistory(ctx, now);
    expect(summary).toEqual({
      prunedSessions: 1,
      prunedMessages: 1,
      prunedRuns: 1,
    });

    // Review Bot (7d) pruned old history, kept recent.
    expect(db.messages.listMessages(reviewSession.id).map((m) => m.content)).toEqual([
      'recent review',
    ]);
    expect(db.runs.listRuns(reviewSession.id).map((r) => r.id)).toEqual(['run-new']);
    // Advisor Bot (null = keep forever) untouched.
    expect(db.messages.listMessages(advisorSession.id).map((m) => m.content)).toEqual([
      'old advisor',
    ]);
    // Ordinary session untouched.
    expect(db.messages.listMessages(normal.id).map((m) => m.content)).toEqual(['old normal']);

    // Updating advisorBot to 3 days now prunes its 10-day-old history.
    updateAgent(db, workspace, advisorBot.id, { historyRetentionDays: 3 });
    const second = await pruneDirectBotHistory(ctx, now);
    expect(second).toEqual({
      prunedSessions: 1,
      prunedMessages: 1,
      prunedRuns: 0,
    });
    expect(db.messages.listMessages(advisorSession.id)).toEqual([]);
  });

  it('preserves monotonic room_seq high-water mark after all old events are pruned', async () => {
    const { db, sql, workspaceId, cwd } = makeDb();
    const workspace = db.workspaces.getWorkspace(workspaceId)!;
    const bot = createAgent(db, workspace, {
      workspaceId,
      name: '审阅',
      kind: 'runtime',
      runtime: 'claude',
      readOnly: true,
      historyRetentionDays: 7,
    });
    const session = db.sessions.createSession({
      id: 'direct-seq',
      runtime: 'claude',
      workspaceId,
      permissionMode: 'ask',
      cwd,
      directAgentId: bot.id,
    });
    adoptLeader(db, { id: session.id, workspaceId }, bot);

    const now = Date.now();
    const tenDaysAgo = now - 10 * 24 * 60 * 60 * 1000;
    db.runs.createRun({
      id: 'run-seq-old',
      sessionId: session.id,
      runtime: 'claude',
      model: null,
      status: 'completed',
      prompt: 'old',
    });
    sql.prepare(`UPDATE runs SET started_at = ? WHERE id = 'run-seq-old'`).run(tenDaysAgo);
    sql
      .prepare(
        `INSERT INTO events (run_id, seq, type, payload, session_id, room_seq, created_at)
         VALUES ('run-seq-old', 1, 'text_delta', '{}', ?, 42, ?)`,
      )
      .run(session.id, tenDaysAgo);

    expect(db.sessions.maxRoomSeq(session.id)).toBe(42);
    expect(db.runs.nextRoomSeq(session.id)).toBe(43);

    await pruneDirectBotHistory({ db } as unknown as AppContext, now);

    // All events are gone, yet room_seq stays monotonic above 42.
    expect(db.sessions.maxRoomSeq(session.id)).toBe(42);
    expect(db.runs.nextRoomSeq(session.id)).toBe(43);
  });
});
