import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../src/app/context';
import { Db } from '../src/db/db';
import { registerSessionRoutes } from '../src/routes/sessions';
import { registerRunRoutes } from '../src/routes/runs';
import { PermissionManager } from '../src/permissions/permissions';
import { RunNotifier } from '../src/runs/run-notifier';
import { SessionNotifier } from '../src/runs/session-notifier';

const servers: Server[] = [];
const dbs: Db[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
  for (const db of dbs.splice(0)) db.close();
});

async function setup() {
  const db = new Db(':memory:');
  dbs.push(db);
  const workspace = db.workspaces.createWorkspace({ name: 'demo', path: '/tmp/paboot-msg-page' });
  const session = db.sessions.createSession({
    id: 'session-1',
    runtime: 'builtin',
    workspaceId: workspace.id,
    permissionMode: 'auto',
    cwd: workspace.path,
    title: 'pagination test',
  });
  const ctx = {
    db,
    permissions: new PermissionManager(60_000),
    registry: {
      driver: () => ({ id: 'builtin', start: () => { throw new Error('not used'); } }),
      detection: () => ({ available: true }),
      detect: async () => ({ available: true }),
    },
    notifier: new RunNotifier(),
    sessionNotifier: new SessionNotifier(),
    config: {},
    builtinConfig: { securityProfile: 'local' },
    hookPath: '',
  } as unknown as AppContext;

  const app = express();
  app.use(express.json());
  registerSessionRoutes(app, ctx);
  registerRunRoutes(app, ctx);
  const server = app.listen(0);
  servers.push(server);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  return {
    db,
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    sessionId: session.id,
  };
}

function seedTurn(
  db: Db,
  sessionId: string,
  turnIndex: number,
  options: { replyCount?: number; failed?: boolean; running?: boolean } = {},
) {
  const turnId = `turn-${turnIndex}`;
  db.messages.addCommittedMessage({
    sessionId,
    role: 'user',
    content: `question ${turnIndex}`,
    agentId: null,
    turnId,
    taskId: null,
  });
  const replyCount = options.replyCount ?? 1;
  const runIds: string[] = [];
  for (let i = 0; i < replyCount; i += 1) {
    const taskId = `task-${turnIndex}-${i}`;
    const runId = `run-${turnIndex}-${i}`;
    const agentId = `agent-${i}`;
    db.runs.createRun({
      id: runId,
      sessionId,
      runtime: 'builtin',
      model: null,
      status: 'running',
      prompt: `question ${turnIndex}`,
      taskId,
      turnId,
      agentId,
    });
    if (options.running) {
      // Leave status = 'running', no committed assistant message yet.
    } else if (options.failed) {
      db.runs.updateRun(runId, { status: 'failed', error: 'boom' });
    } else {
      db.runs.updateRun(runId, { status: 'completed' });
      db.messages.addCommittedMessage({
        sessionId,
        role: 'assistant',
        content: `answer ${turnIndex}-${i}`,
        agentId,
        turnId,
        taskId,
      });
    }
    runIds.push(runId);
  }
  return { turnId, runIds };
}

describe('session message pagination & batch run events', () => {
  it('keeps GET /api/sessions/:id backward-compatible without limit and pages cleanly with limit', async () => {
    const { db, base, sessionId } = await setup();
    for (let i = 1; i <= 15; i += 1) {
      seedTurn(db, sessionId, i);
    }

    // Legacy caller without `limit`: returns all 30 messages + 15 runs.
    const fullRes = await fetch(`${base}/api/sessions/${sessionId}`);
    expect(fullRes.status).toBe(200);
    const fullBody = (await fullRes.json()) as {
      messages: Array<{ committed_seq: number; content: string }>;
      runs: Array<{ id: string }>;
      hasMore: boolean;
      nextBeforeSeq: number | null;
    };
    expect(fullBody.messages).toHaveLength(30);
    expect(fullBody.runs).toHaveLength(15);
    expect(fullBody.hasMore).toBe(false);
    expect(fullBody.nextBeforeSeq).toBeNull();

    // Paginated caller with `limit=10`: aligns cleanly on turn boundaries and walks all pages with zero gaps/duplicates.
    const collectedSeqs: number[] = [];
    const collectedRunIds: string[] = [];

    const firstRes = await fetch(`${base}/api/sessions/${sessionId}?limit=10`);
    expect(firstRes.status).toBe(200);
    const first = (await firstRes.json()) as {
      messages: Array<{ committed_seq: number; content: string }>;
      runs: Array<{ id: string; answerCommittedSeq: number | null }>;
      hasMore: boolean;
      nextBeforeSeq: number | null;
    };
    expect(first.messages).toHaveLength(10);
    expect(first.runs).toHaveLength(5);
    expect(first.hasMore).toBe(true);
    expect(first.nextBeforeSeq).toBe(first.messages[0]!.committed_seq);
    collectedSeqs.unshift(...first.messages.map((m) => m.committed_seq));
    collectedRunIds.unshift(...first.runs.map((r) => r.id));

    let cursor = first.nextBeforeSeq;
    let pages = 1;
    while (cursor !== null) {
      const pageRes = await fetch(`${base}/api/sessions/${sessionId}/messages?beforeSeq=${cursor}&limit=10`);
      expect(pageRes.status).toBe(200);
      const page = (await pageRes.json()) as {
        messages: Array<{ committed_seq: number }>;
        runs: Array<{ id: string }>;
        hasMore: boolean;
        nextBeforeSeq: number | null;
      };
      collectedSeqs.unshift(...page.messages.map((m) => m.committed_seq));
      collectedRunIds.unshift(...page.runs.map((r) => r.id));
      cursor = page.hasMore ? page.nextBeforeSeq : null;
      pages += 1;
    }

    expect(pages).toBe(3);
    expect(collectedSeqs).toEqual(fullBody.messages.map((m) => m.committed_seq));
    expect(new Set(collectedRunIds).size).toBe(15);
    expect(collectedRunIds).toHaveLength(15);
  });

  it('aligns page cut to complete turn boundary without splitting user prompt from multi-bot replies', async () => {
    const { db, base, sessionId } = await setup();
    // 5 turns, each has 1 user + 2 assistant messages = 3 messages per turn (15 total).
    for (let i = 1; i <= 5; i += 1) {
      seedTurn(db, sessionId, i, { replyCount: 2 });
    }

    // limit=4 cuts in the middle of turn 4 (would grab only 1 assistant from turn 4);
    // turn alignment extends back to include turn 4's user message and sibling reply (6 messages total).
    const res = await fetch(`${base}/api/sessions/${sessionId}?limit=4`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      messages: Array<{ turn_id: string; role: string; committed_seq: number }>;
      runs: Array<{ id: string }>;
      hasMore: boolean;
      nextBeforeSeq: number | null;
    };
    expect(body.messages).toHaveLength(6);
    expect(body.messages[0]!.turn_id).toBe('turn-4');
    expect(body.messages[0]!.role).toBe('user');
    expect(body.runs).toHaveLength(4);
    expect(body.hasMore).toBe(true);
    expect(body.nextBeforeSeq).toBe(body.messages[0]!.committed_seq);
  });

  it('always includes active runs on page 1 only and assigns failed uncommitted runs to their turn page', async () => {
    const { db, base, sessionId } = await setup();
    seedTurn(db, sessionId, 1, { failed: true }); // 1 user msg, 1 failed run (no assistant msg)
    for (let i = 2; i <= 6; i += 1) {
      seedTurn(db, sessionId, i);
    }
    seedTurn(db, sessionId, 7, { running: true }); // 1 user msg, 1 running run

    const page1Res = await fetch(`${base}/api/sessions/${sessionId}?limit=6`);
    const page1 = (await page1Res.json()) as {
      messages: Array<{ committed_seq: number; turn_id: string }>;
      runs: Array<{ id: string; status: string }>;
      hasMore: boolean;
      nextBeforeSeq: number | null;
    };
    expect(page1.runs.some((r) => r.id === 'run-7-0' && r.status === 'running')).toBe(true);
    expect(page1.runs.some((r) => r.id === 'run-1-0')).toBe(false);
    expect(page1.hasMore).toBe(true);

    // Walk remaining pages; active run must not repeat, failed run-1-0 appears exactly once with turn-1.
    const olderRunIds: string[] = [];
    let cursor = page1.nextBeforeSeq;
    while (cursor !== null) {
      const pRes = await fetch(`${base}/api/sessions/${sessionId}/messages?beforeSeq=${cursor}&limit=6`);
      const p = (await pRes.json()) as {
        runs: Array<{ id: string }>;
        hasMore: boolean;
        nextBeforeSeq: number | null;
      };
      olderRunIds.push(...p.runs.map((r) => r.id));
      cursor = p.hasMore ? p.nextBeforeSeq : null;
    }
    expect(olderRunIds).not.toContain('run-7-0');
    expect(olderRunIds.filter((id) => id === 'run-1-0')).toHaveLength(1);
  });

  it('does not leak an older committed run from a split multi-bot turn into page 1', async () => {
    const { db, base, sessionId } = await setup();
    // Turn 1 starts: user prompt + fast Bot A commits early (seq 2).
    db.messages.addCommittedMessage({
      sessionId,
      role: 'user',
      content: 'ask both',
      agentId: null,
      turnId: 'turn-slow',
      taskId: null,
    });
    db.runs.createRun({
      id: 'run-fast',
      sessionId,
      runtime: 'builtin',
      model: null,
      status: 'running',
      prompt: 'ask both',
      taskId: 'task-fast',
      turnId: 'turn-slow',
      agentId: 'bot-a',
    });
    db.runs.updateRun('run-fast', { status: 'completed' });
    db.messages.addCommittedMessage({
      sessionId,
      role: 'assistant',
      content: 'fast reply',
      agentId: 'bot-a',
      turnId: 'turn-slow',
      taskId: 'task-fast',
    });
    db.runs.createRun({
      id: 'run-slow',
      sessionId,
      runtime: 'builtin',
      model: null,
      status: 'running',
      prompt: 'ask both',
      taskId: 'task-slow',
      turnId: 'turn-slow',
      agentId: 'bot-b',
    });

    // Intervening turns push seq forward.
    for (let i = 2; i <= 6; i += 1) seedTurn(db, sessionId, i);

    // Slow Bot B finally commits on page 1.
    db.runs.updateRun('run-slow', { status: 'completed' });
    db.messages.addCommittedMessage({
      sessionId,
      role: 'assistant',
      content: 'late reply',
      agentId: 'bot-b',
      turnId: 'turn-slow',
      taskId: 'task-slow',
    });

    const page1Res = await fetch(`${base}/api/sessions/${sessionId}?limit=4`);
    const page1 = (await page1Res.json()) as {
      runs: Array<{ id: string }>;
    };
    const page1RunIds = page1.runs.map((r) => r.id);
    expect(page1RunIds).toContain('run-slow');
    expect(page1RunIds).not.toContain('run-fast');
  });

  it('batches replay events via POST /api/runs/events/batch and omits thinking_delta', async () => {
    const { db, base, sessionId } = await setup();
    const { runIds: r1 } = seedTurn(db, sessionId, 1);
    const { runIds: r2 } = seedTurn(db, sessionId, 2);

    db.runs.appendEvent(r1[0]!, 1, 'thinking_delta', { type: 'thinking_delta', text: 'hidden' });
    db.runs.appendEvent(r1[0]!, 2, 'text_delta', { type: 'text_delta', text: 'hello 1' }, { sessionId, roomSeq: 10 });
    db.runs.appendEvent(r2[0]!, 1, 'text_delta', { type: 'text_delta', text: 'hello 2' }, { sessionId, roomSeq: 11 });

    const res = await fetch(`${base}/api/runs/events/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runIds: [r1[0]!, r2[0]!, 'missing-run'] }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      eventsByRunId: Record<string, Array<{ seq: number; roomSeq?: number; event: { type: string } }>>;
    };
    expect(body.eventsByRunId[r1[0]!]).toHaveLength(1);
    expect(body.eventsByRunId[r1[0]!]![0]!.seq).toBe(2);
    expect(body.eventsByRunId[r1[0]!]![0]!.roomSeq).toBe(10);
    expect(body.eventsByRunId[r2[0]!]).toHaveLength(1);
    expect(body.eventsByRunId['missing-run']).toEqual([]);

    const badRes = await fetch(`${base}/api/runs/events/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runIds: Array.from({ length: 51 }, (_, i) => `r-${i}`) }),
    });
    expect(badRes.status).toBe(400);
  });

  it('caps turn alignment at 20 extra rows while keeping pagination cursor lossless', async () => {
    const { db, base, sessionId } = await setup();
    // Turn 1 starts early.
    db.messages.addCommittedMessage({
      sessionId,
      role: 'user',
      content: 'early question',
      agentId: null,
      turnId: 'turn-huge-gap',
      taskId: null,
    });
    // 12 intervening turns = 24 messages between turn-huge-gap's start and its late reply.
    for (let i = 2; i <= 13; i += 1) {
      seedTurn(db, sessionId, i);
    }
    db.runs.createRun({
      id: 'run-huge-gap',
      sessionId,
      runtime: 'builtin',
      model: null,
      status: 'running',
      prompt: 'early question',
      taskId: 'task-huge-gap',
      turnId: 'turn-huge-gap',
      agentId: 'bot-slow',
    });
    db.runs.updateRun('run-huge-gap', { status: 'completed' });
    db.messages.addCommittedMessage({
      sessionId,
      role: 'assistant',
      content: 'very late answer',
      agentId: 'bot-slow',
      turnId: 'turn-huge-gap',
      taskId: 'task-huge-gap',
    });

    // limit=1 hits the late answer whose turn start is 25 rows earlier (>20 cap):
    // must not blow up page size, and walking cursor visits all 26 messages with zero duplicates/gaps.
    const seenSeqs: number[] = [];
    const first = (await (await fetch(`${base}/api/sessions/${sessionId}?limit=1`)).json()) as {
      messages: Array<{ committed_seq: number }>;
      hasMore: boolean;
      nextBeforeSeq: number | null;
    };
    expect(first.messages).toHaveLength(1);
    expect(first.hasMore).toBe(true);
    seenSeqs.unshift(...first.messages.map((m) => m.committed_seq));

    let cursor = first.nextBeforeSeq;
    while (cursor !== null) {
      const page = (await (
        await fetch(`${base}/api/sessions/${sessionId}/messages?beforeSeq=${cursor}&limit=10`)
      ).json()) as {
        messages: Array<{ committed_seq: number }>;
        hasMore: boolean;
        nextBeforeSeq: number | null;
      };
      seenSeqs.unshift(...page.messages.map((m) => m.committed_seq));
      cursor = page.hasMore ? page.nextBeforeSeq : null;
    }
    expect(seenSeqs).toHaveLength(26);
    expect(new Set(seenSeqs).size).toBe(26);
  });
});
