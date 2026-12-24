import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../src/app/context';
import { Db } from '../src/db/db';
import { PermissionManager } from '../src/permissions/permissions';
import { RunNotifier } from '../src/runs/run-notifier';
import { SessionNotifier } from '../src/runs/session-notifier';
import { registerPermissionRoutes } from '../src/routes/permissions';

const servers: Server[] = [];
const dbs: Db[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const db of dbs.splice(0)) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function harness(permissionMode: string | null) {
  const dir = mkdtempSync(join(tmpdir(), 'paboot-internal-permissions-'));
  dirs.push(dir);
  const db = new Db(':memory:');
  dbs.push(db);
  const workspace = db.workspaces.seedDefaultWorkspace(dir, 'auto')!;
  db.sessions.createSession({
    id: 'session-1',
    runtime: 'claude',
    workspaceId: workspace.id,
    permissionMode: 'auto',
    cwd: dir,
  });
  db.runs.createRun({
    id: 'run-1',
    sessionId: 'session-1',
    runtime: 'claude',
    model: null,
    prompt: 'hello',
    status: 'running',
    permissionMode,
  });
  const permissions = new PermissionManager(60_000);
  const notifier = new RunNotifier();
  const sessionNotifier = new SessionNotifier();
  const events: string[] = [];
  notifier.register('run-1', (event) => events.push(event.type));
  const knowledgeRoot = join(dir, '.paboot', 'workspaces', workspace.id);
  const knowledge = { root: (id: string) => join(dir, '.paboot', 'workspaces', id) };
  const ctx = { db, permissions, notifier, sessionNotifier, knowledge } as unknown as AppContext;
  const app = express();
  app.use(express.json());
  registerPermissionRoutes(app, ctx);
  const server = app.listen(0);
  servers.push(server);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const create = (body: unknown) =>
    fetch(`${base}/api/internal/permissions/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  return { db, permissions, events, create, base, workspace, knowledgeRoot, dir };
}

describe('internal permission create', () => {
  it('rejects an unknown run instead of parking an invisible request', async () => {
    const h = await harness('auto');
    const response = await h.create({ runId: 'missing', toolName: 'mcp__paboot_tasks__schedule_task' });
    expect(response.status).toBe(404);
    expect(h.permissions.get('missing')).toBeUndefined();
  });

  it('asks for high-impact tools under auto and announces the request to the run stream', async () => {
    const h = await harness('auto');
    const response = await h.create({ runId: 'run-1', toolName: 'mcp__paboot_tasks__schedule_task' });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { id: string; status: string };
    expect(body.status).toBe('pending');
    expect(h.permissions.get(body.id)?.sessionId).toBe('session-1');
    expect(h.events).toEqual(['permission_request']);
  });

  it('auto-allows under bypass without announcing', async () => {
    const h = await harness('bypass');
    const response = await h.create({ runId: 'run-1', toolName: 'mcp__paboot_tasks__schedule_task' });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { id: string; status: string };
    expect(body.status).toBe('allowed');
    expect(h.permissions.get(body.id)?.decisionReason).toBe('bypass');
    expect(h.events).toEqual([]);
  });

  it('auto-allows a tool covered by a saved grant', async () => {
    const h = await harness('auto');
    h.db.sessions.addPermissionGrant('session-1', 'mcp__paboot_tasks__schedule_task');
    const response = await h.create({ runId: 'run-1', toolName: 'mcp__paboot_tasks__schedule_task' });
    const body = (await response.json()) as { id: string; status: string };
    expect(body.status).toBe('allowed');
    expect(h.events).toEqual([]);
  });

  it('reports the current status for a pending request', async () => {
    const h = await harness('auto');
    const response = await h.create({ runId: 'run-1', toolName: 'mcp__paboot_tasks__schedule_task' });
    const { id } = (await response.json()) as { id: string };
    const status = await fetch(`${h.base}/api/internal/permissions/${id}/status`);
    expect(await status.json()).toMatchObject({ status: 'pending' });
  });

  it('auto-allows chained Bash reads of the session workspace knowledge root while still gating other .paboot paths', async () => {
    const h = await harness('auto');
    const ownDoc = join(h.knowledgeRoot, 'conventions', '开发约定.md');
    const ownRes = await h.create({
      runId: 'run-1',
      toolName: 'Bash',
      toolInput: { command: `cat ${ownDoc}; echo ----; head -80 /tmp/spec.md` },
    });
    expect(ownRes.status).toBe(200);
    expect(await ownRes.json()).toMatchObject({ status: 'allowed' });
    expect(h.events).toEqual([]);

    const otherWorkspaceDoc = join(h.dir, '.paboot', 'workspaces', 'other-ws', 'conventions', '开发约定.md');
    const otherRes = await h.create({
      runId: 'run-1',
      toolName: 'Bash',
      toolInput: { command: `cat ${otherWorkspaceDoc}; echo ----` },
    });
    expect(otherRes.status).toBe(200);
    expect(await otherRes.json()).toMatchObject({ status: 'pending' });
    expect(h.events).toEqual(['permission_request']);
  });
});

describe('permission resolution persistence', () => {
  it('records how a resolved question was settled for replay', () => {
    const db = new Db(':memory:');
    dbs.push(db);
    db.runs.appendEvent('run-q', 1, 'question', {
      type: 'question',
      toolUseId: 't1',
      questions: [],
      permissionId: 'p1',
    });

    db.runs.updateEventPermissionStatus('run-q', 'p1', 'denied');

    const [row] = db.runs.listReplayEvents('run-q');
    expect(JSON.parse(row!.payload)).toMatchObject({ answerStatus: 'denied' });
  });

  it('also records what was answered, so a replayed card can show the choice', () => {
    // The bug this pins down: replay knew the question was settled but not what
    // the user picked, so the card showed a blank form saying "已发送答案".
    const db = new Db(':memory:');
    dbs.push(db);
    db.runs.appendEvent('run-a', 1, 'question', {
      type: 'question',
      toolUseId: 't1',
      questions: [],
      permissionId: 'p1',
    });

    db.runs.updateEventPermissionStatus('run-a', 'p1', 'allowed', {
      answers: { q1: ['方案 A'], q2: ['其他：自己写的'] },
      answerText: null,
    });

    const [row] = db.runs.listReplayEvents('run-a');
    expect(JSON.parse(row!.payload)).toMatchObject({
      answerStatus: 'allowed',
      answers: { q1: ['方案 A'], q2: ['其他：自己写的'] },
    });
  });

  it('leaves answers absent for a plain tool approval', () => {
    // Tool approvals are not questions; writing an empty answer map would make
    // clients think something was chosen.
    const db = new Db(':memory:');
    dbs.push(db);
    db.runs.appendEvent('run-b', 1, 'question', {
      type: 'question',
      toolUseId: 't1',
      questions: [],
      permissionId: 'p1',
    });

    db.runs.updateEventPermissionStatus('run-b', 'p1', 'allowed', { answers: null, answerText: null });

    const [row] = db.runs.listReplayEvents('run-b');
    const payload = JSON.parse(row!.payload) as { answers?: unknown; answerText?: unknown };
    expect(payload.answers).toBeNull();
    expect(payload.answerText).toBeNull();
  });
});
