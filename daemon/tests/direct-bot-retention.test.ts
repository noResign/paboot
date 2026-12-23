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
  routeMentions,
  updateAgent,
} from '../src/agents';
import { blocksInReadOnly } from '../src/permissions/read-only';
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
      model: null,
      status: 'completed',
      prompt: 'old review',
    });
    sql.prepare(`UPDATE runs SET started_at = ? WHERE id = 'run-old'`).run(tenDaysAgo);

    db.runs.createRun({
      id: 'run-new',
      sessionId: reviewSession.id,
      runtime: 'claude',
      model: null,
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

  it('preserves committed_seq floor, keeps cross-boundary turns intact, and supports in-place clearSessionHistory', async () => {
    const { db, sql, workspaceId, cwd } = makeDb();
    const workspace = db.workspaces.getWorkspace(workspaceId)!;
    const bot = createAgent(db, workspace, {
      workspaceId,
      name: '顾问',
      kind: 'runtime',
      runtime: 'claude',
      readOnly: true,
      historyRetentionDays: 7,
    });
    const session = db.sessions.createSession({
      id: 'direct-committed',
      runtime: 'claude',
      workspaceId,
      permissionMode: 'ask',
      cwd,
      directAgentId: bot.id,
    });
    adoptLeader(db, { id: session.id, workspaceId }, bot);
    db.sessions.addPermissionGrant(session.id, 'WebSearch');

    const now = Date.now();
    const tenDaysAgo = now - 10 * 24 * 60 * 60 * 1000;
    const twoDaysAgo = now - 2 * 24 * 60 * 60 * 1000;

    // Turn 1: wholly older than 7 days -> should be pruned.
    db.turns.createTurn({ id: 'turn-old', sessionId: session.id, prompt: 'old q', tokenLimit: 1000, now: tenDaysAgo });
    sql.prepare(`UPDATE session_turns SET status = 'done', created_at = ? WHERE id = 'turn-old'`).run(tenDaysAgo);
    db.messages.addCommittedMessage({
      sessionId: session.id,
      role: 'user',
      content: 'old q',
      agentId: null,
      turnId: 'turn-old',
      taskId: null,
    });
    db.messages.addCommittedMessage({
      sessionId: session.id,
      role: 'assistant',
      content: 'old a',
      agentId: bot.id,
      turnId: 'turn-old',
      taskId: null,
    });
    sql.prepare(`UPDATE messages SET created_at = ? WHERE turn_id = 'turn-old'`).run(tenDaysAgo);

    // Turn 2: started 10 days ago, answered 2 days ago (cross-boundary) -> must stay intact.
    db.turns.createTurn({ id: 'turn-span', sessionId: session.id, prompt: 'span q', tokenLimit: 1000, now: tenDaysAgo });
    sql.prepare(`UPDATE session_turns SET status = 'done', created_at = ? WHERE id = 'turn-span'`).run(tenDaysAgo);
    db.messages.addCommittedMessage({
      sessionId: session.id,
      role: 'user',
      content: 'span q',
      agentId: null,
      turnId: 'turn-span',
      taskId: null,
    });
    db.messages.addCommittedMessage({
      sessionId: session.id,
      role: 'assistant',
      content: 'span a',
      agentId: bot.id,
      turnId: 'turn-span',
      taskId: null,
    });
    sql.prepare(`UPDATE messages SET created_at = ? WHERE turn_id = 'turn-span' AND role = 'user'`).run(tenDaysAgo);
    sql.prepare(`UPDATE messages SET created_at = ? WHERE turn_id = 'turn-span' AND role = 'assistant'`).run(twoDaysAgo);

    const summary = await pruneDirectBotHistory({ db } as unknown as AppContext, now);
    expect(summary.prunedMessages).toBe(2);
    expect(db.messages.listMessages(session.id).map((m) => m.content)).toEqual(['span q', 'span a']);

    // In-place clear preserves session shell, permission grants, and monotonic committed_seq floor.
    const floorBefore = db.messages.maxCommittedSeq(session.id);
    expect(floorBefore).toBe(4);
    db.sessions.clearSessionHistory(session.id);
    expect(db.messages.listMessages(session.id)).toEqual([]);
    expect(db.sessions.getSession(session.id)?.id).toBe(session.id);
    expect(db.sessions.hasPermissionGrant(session.id, 'WebSearch')).toBe(true);
    expect(db.messages.maxCommittedSeq(session.id)).toBe(4);

    // Next committed message continues strictly above the floor (5, never wrapping to 1).
    db.messages.addCommittedMessage({
      sessionId: session.id,
      role: 'user',
      content: 'after clear',
      agentId: null,
      turnId: null,
      taskId: null,
    });
    expect(db.messages.maxCommittedSeq(session.id)).toBe(5);
  });

  it('refuses disabled leader in routeMentions, clears peer remote_thread_key, and hard-blocks mutating tools in readOnly', () => {
    const { db, sql, workspaceId, cwd } = makeDb();
    const workspace = db.workspaces.getWorkspace(workspaceId)!;
    const disabledBot = createAgent(db, workspace, {
      workspaceId,
      name: '停用助手',
      kind: 'builtin',
      enabled: false,
    });
    const routed = routeMentions({
      leader: disabledBot,
      members: [disabledBot],
      mentionIds: [],
      all: false,
    });
    expect(routed.targets).toEqual([]);
    expect(routed.dropped).toEqual([{ id: disabledBot.id, reason: 'disabled' }]);

    // Peer thread remote_thread_key is cleared by clearAgentThreadByOwner.
    const session = db.sessions.createSession({
      id: 'direct-peer-reset',
      runtime: 'peer',
      workspaceId,
      permissionMode: 'ask',
      cwd,
      directAgentId: disabledBot.id,
    });
    const ts = Date.now();
    sql
      .prepare(
        `INSERT INTO agent_threads (id, session_id, agent_id, backend, cwd, native_session_id, remote_thread_key, status, created_at, last_used_at)
         VALUES ('thr-1', ?, ?, 'peer', ?, NULL, 'remote-key-1', 'open', ?, ?)`,
      )
      .run(session.id, disabledBot.id, cwd, ts, ts);
    db.agents.clearAgentThreadByOwner(session.id, disabledBot.id);
    expect(db.agents.getAgentThread(session.id, disabledBot.id)?.remote_thread_key).toBeNull();

    // blocksInReadOnly denies mutating tools and permits read-safe tools.
    expect(blocksInReadOnly('Write', { file_path: 'a.ts' })).toBe(true);
    expect(blocksInReadOnly('Edit', { file_path: 'a.ts' })).toBe(true);
    expect(blocksInReadOnly('Bash', { command: 'rm -rf tmp' })).toBe(true);
    expect(blocksInReadOnly('mcp__custom_board__create_item', {})).toBe(true);
    expect(blocksInReadOnly('mcp__paboot_memory__memory_save', {})).toBe(true);
    expect(blocksInReadOnly('Read', { file_path: 'a.ts' })).toBe(false);
    expect(blocksInReadOnly('Bash', { command: 'ls -la' })).toBe(false);
    expect(blocksInReadOnly('mcp__paboot_memory__search_memory', {})).toBe(false);
    expect(blocksInReadOnly('mcp__paboot_plans__save_plan', {})).toBe(false);
  });
});
