import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../src/app/context';
import type { NormalizedEvent } from '../src/types/api';
import { Db } from '../src/db/db';
import { registerChatRoutes } from '../src/routes/chat';
import { registerRunRoutes } from '../src/routes/runs';
import { RunNotifier } from '../src/runs/run-notifier';
import { SessionNotifier } from '../src/runs/session-notifier';
import { PermissionManager } from '../src/permissions/permissions';
import { registerActiveRun } from '../src/runtimes/active-runs';
import type { RunOutcome } from '../src/runtimes/engine';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
const finished: RunOutcome = { status: 'succeeded', exitCode: 0, error: null };
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

async function setup(detecting = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paboot-lifecycle-'));
  const db = new Db(':memory:');
  const workspace = db.workspaces.seedDefaultWorkspace(dir, 'ask')!;
  db.sessions.createSession({ id: 's', runtime: 'claude', workspaceId: workspace.id, permissionMode: 'ask', cwd: dir });
  const outcome = deferred<RunOutcome>();
  const detection = deferred<{ available: boolean }>();
  const start = vi.fn(
    (req: { runId: string; resumeNativeSessionId?: string; onEvent(event: NormalizedEvent): void }) => {
      const run = { id: req.runId, promise: outcome.promise, cancel: () => {} };
      registerActiveRun(run);
      return run;
    },
  );
  const detect = vi.fn(() => detection.promise);
  const ctx = {
    db, registry: { driver: () => ({ start }), detection: () => detecting ? undefined : { available: true }, detect },
    notifier: new RunNotifier(), sessionNotifier: new SessionNotifier(), permissions: new PermissionManager(), config: {}, hookPath: '',
  } as unknown as AppContext;
  const app = express(); app.use(express.json()); registerChatRoutes(app, ctx); registerRunRoutes(app, ctx);
  const server: Server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  cleanups.push(async () => {
    outcome.resolve(finished);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close(); fs.rmSync(dir, { recursive: true, force: true });
  });
  const post = (commandId: string) => fetch(`${base}/api/chat`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: 's', prompt: 'hello', commandId }),
  });
  return { db, post, start, detect, detection, outcome, base };
}

describe('chat lifecycle serialization', () => {
  it('rejects a second command while the first run is live', async () => {
    const { post, start, outcome, db } = await setup();
    const first = post('one');
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    const second = await post('two');
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ code: 'session_busy' });
    expect(db.runs.listRuns('s')).toHaveLength(1);
    outcome.resolve(finished);
    await (await first).text();
  });

  it('re-attaches a same-command retry instead of starting a second run', async () => {
    const { post, start, outcome, db } = await setup();
    const first = post('same');
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    const retry = await post('same');
    let ended = false;
    const replay = retry.text().then((text) => { ended = true; return text; });
    await new Promise((resolve) => setImmediate(resolve));
    expect(ended).toBe(false);
    expect(db.runs.listRuns('s')).toHaveLength(1);
    outcome.resolve(finished);
    const [original, repeated] = await Promise.all([(await first).text(), replay]);
    expect(repeated).toContain('"terminal":true');
    expect(repeated).toBe(original);
    expect(start).toHaveBeenCalledOnce();
  });

  it('rechecks the session after concurrent runtime detection', async () => {
    const { post, detect, detection, outcome, start } = await setup(true);
    const requests = [post('one'), post('two')];
    await vi.waitFor(() => expect(detect).toHaveBeenCalledTimes(2));
    detection.resolve({ available: true });
    const responses = await Promise.all(requests);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(start).toHaveBeenCalledOnce();
    outcome.resolve(finished);
    await Promise.all(responses.map((r) => r.text()));
  });

  it('rechecks command id after concurrent runtime detection', async () => {
    const { post, detect, detection, outcome, start, db } = await setup(true);
    const requests = [post('same'), post('same')];
    await vi.waitFor(() => expect(detect).toHaveBeenCalledTimes(2));
    detection.resolve({ available: true });
    const responses = await Promise.all(requests);
    expect(responses.map((r) => r.status)).toEqual([200, 200]);
    outcome.resolve(finished);
    const texts = await Promise.all(responses.map((r) => r.text()));
    expect(texts[0]).toBe(texts[1]);
    expect(db.runs.listRuns('s')).toHaveLength(1);
    expect(start).toHaveBeenCalledOnce();
  });

  it('drops thinking deltas from the stream and the events table', async () => {
    const { post, outcome, start, db } = await setup();
    const response = await post('think');
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    start.mock.calls[0][0].onEvent({ type: 'thinking_start' });
    start.mock.calls[0][0].onEvent({ type: 'thinking_delta', delta: 'secret thought' });
    start.mock.calls[0][0].onEvent({ type: 'text_delta', delta: 'visible' });
    outcome.resolve(finished);
    const text = await response.text();

    expect(text).toContain('"type":"thinking_start"');
    expect(text).toContain('"type":"text_delta"');
    expect(text).not.toContain('thinking_delta');
    expect(text).not.toContain('secret thought');

    const run = db.runs.listRuns('s')[0];
    expect(db.runs.listEvents(run.id).map((row) => row.type)).toEqual([
      'status',
      'thinking_start',
      'text_delta',
      'status',
    ]);
  });

  it('hides legacy thinking deltas when replaying a finished run', async () => {
    const { post, outcome, start, db, base } = await setup();
    const response = await post('legacy');
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    outcome.resolve(finished);
    await response.text();

    const run = db.runs.listRuns('s')[0];
    // Rows recorded before the daemon stopped persisting thinking content.
    db.runs.appendEvent(run.id, 100, 'thinking_delta', { type: 'thinking_delta', delta: 'old thought' });

    // The exclusion must happen in SQL, not after loading every payload in Node.
    expect(db.runs.listEvents(run.id).some((row) => row.type === 'thinking_delta')).toBe(true);
    expect(db.runs.listReplayEvents(run.id).some((row) => row.type === 'thinking_delta')).toBe(false);

    const replay = await fetch(`${base}/api/runs/${run.id}/events`).then((r) => r.json());
    expect(replay.events.some((frame: { event: { type: string } }) => frame.event.type === 'thinking_delta')).toBe(false);

    const stream = await fetch(`${base}/api/runs/${run.id}/stream`).then((r) => r.text());
    expect(stream).not.toContain('thinking_delta');
    expect(stream).not.toContain('old thought');
  });

  it('sends exactly one terminal frame when the provider errors before exit', async () => {
    const { post, outcome, db, start, base } = await setup();
    const first = await post('one');
    start.mock.calls[0][0].onEvent({ type: 'error', code: 'provider_error', message: 'early', terminal: true });
    const run = db.runs.listRuns('s')[0];
    expect(run.status).toBe('running');
    const live = await fetch(`${base}/api/runs`).then((response) => response.json());
    expect(live.runs).toEqual([expect.objectContaining({ id: run.id })]);
    const second = await post('two');
    expect(second.status).toBe(409);
    outcome.resolve(finished);
    const text = await first.text();
    expect(text).toContain('"terminal":false');
    expect(text.match(/"terminal":true/g)).toHaveLength(1);
    expect(db.runs.listRuns('s')[0].status).toBe('succeeded');
  });

  it('bumps session recency when the run starts, not only when it ends', async () => {
    const { post, outcome, db, start } = await setup();
    const cwd = db.sessions.getSession('s')!.cwd;
    const workspaceId = db.workspaces.getDefaultWorkspace()!.id;

    // A newer session sits above `s` until `s` actually starts a run.
    await new Promise((resolve) => setTimeout(resolve, 10));
    const other = db.sessions.createSession({ id: 'other', runtime: 'claude', workspaceId, permissionMode: 'ask', cwd });
    expect(other.last_active_at).toBeGreaterThan(db.sessions.getSession('s')!.last_active_at);

    const pending = post('recency');
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());

    // Still running (the driver promise has not settled), yet `s` is on top.
    expect(db.sessions.listSessions()[0].id).toBe('s');
    expect(db.sessions.getSession('s')!.last_active_at).toBeGreaterThan(other.last_active_at);

    outcome.resolve(finished);
    await (await pending).text();
  });

  it('clears a native session the runtime no longer has, and asks for a resend', async () => {
    const { db, post, start, outcome } = await setup();
    db.sessions.setNativeSessionId('s', 'dead-native');

    const response = await post('resume-dead');
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(start.mock.calls[0][0].resumeNativeSessionId).toBe('dead-native');

    outcome.resolve({
      status: 'failed',
      exitCode: 1,
      error: 'No conversation found with session ID: dead-native',
    });
    const text = await response.text();

    expect(text).toContain('会话记录已不存在，已重置；请重新发送');
    // The next run must start a fresh conversation instead of resuming the id
    // that the runtime no longer knows.
    expect(db.sessions.getSession('s')?.native_session_id).toBeNull();
    expect(db.runs.listRuns('s')[0]).toMatchObject({
      status: 'failed',
      error: '会话记录已不存在，已重置；请重新发送',
    });
  });
});
