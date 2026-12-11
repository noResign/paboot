import fs from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../src/app/context';
import { Db } from '../src/db/db';
import { KnowledgeStore } from '../src/knowledge/store';
import { PermissionManager } from '../src/permissions/permissions';
import { registerPlanRoutes } from '../src/routes/plans';
import { RunNotifier } from '../src/runs/run-notifier';
import { SessionNotifier } from '../src/runs/session-notifier';
import { registerActiveRun } from '../src/runtimes/active-runs';
import type { RunOutcome } from '../src/runtimes/engine';

const servers: Server[] = [];
const dbs: Db[] = [];
const tempDirs: string[] = [];

const finished: RunOutcome = { status: 'succeeded', exitCode: 0, error: null };

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const db of dbs.splice(0)) db.close();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paboot-plans-routes-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paboot-plans-data-'));
  tempDirs.push(dir, dataDir);

  const db = new Db(':memory:');
  dbs.push(db);
  const workspace = db.workspaces.seedDefaultWorkspace(dir, 'ask')!;
  const knowledge = new KnowledgeStore(dataDir);

  const starts: Array<{ runId: string; prompt: string; systemContext?: string }> = [];
  const start = vi.fn((req: { runId: string; prompt: string; systemContext?: string }) => {
    starts.push(req);
    const run = { id: req.runId, promise: Promise.resolve(finished), cancel: () => {} };
    registerActiveRun(run);
    return run;
  });
  const ctx = {
    db,
    knowledge,
    registry: {
      driver: () => ({ start }),
      detection: () => ({ available: true }),
    },
    notifier: new RunNotifier(),
    sessionNotifier: new SessionNotifier(),
    permissions: new PermissionManager(),
    config: {},
    hookPath: '',
  } as unknown as AppContext;

  const app = express();
  app.use(express.json());
  registerPlanRoutes(app, ctx);
  const server = app.listen(0);
  servers.push(server);
  await new Promise<void>((resolve) => server.once('listening', resolve));

  const plan = knowledge.createAgentDocument(workspace.id, {
    title: 'Ship It',
    body: '# Ship It\n\nDo it.',
    kind: 'plan',
    planMeta: {
      sourceSessionId: 'cabinet-session',
      panelId: null,
    },
  });

  return {
    db,
    knowledge,
    workspace,
    plan,
    starts,
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  };
}

async function implement(
  base: string,
  workspaceId: string,
  planId: string,
  confirm?: boolean,
  runtime?: string,
) {
  return fetch(`${base}/api/workspaces/${workspaceId}/plans/${planId}/implement`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...(confirm === undefined ? {} : { confirm }),
      ...(runtime ? { runtime } : {}),
    }),
  });
}

describe('plan routes', () => {
  it('lists plans with their implementation session', async () => {
    const h = await setup();
    const response = await fetch(`${h.base}/api/workspaces/${h.workspace.id}/plans`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { plans: Array<Record<string, unknown>> };
    expect(body.plans).toHaveLength(1);
    expect(body.plans[0]).toMatchObject({
      id: h.plan.id,
      title: 'Ship It',
      status: 'draft',
      sourceSessionId: 'cabinet-session',
      implementationSessionId: null,
    });
  });

  it('requires confirmation for unverified plans, then starts an implementation run', async () => {
    const h = await setup();

    const refused = await implement(h.base, h.workspace.id, h.plan.id);
    expect(refused.status).toBe(409);
    const refusedBody = (await refused.json()) as { code: string; reasons: string[] };
    expect(refusedBody.code).toBe('plan_needs_confirmation');
    expect(refusedBody.reasons).toContain('unverified');

    const accepted = await implement(h.base, h.workspace.id, h.plan.id, true);
    expect(accepted.status).toBe(201);
    const body = (await accepted.json()) as { sessionId: string; created: boolean; turn?: unknown };
    expect(body.created).toBe(true);
    expect(body.turn).toBeTruthy();

    const session = h.db.sessions.getSession(body.sessionId)!;
    expect(session.plan_id).toBe(h.plan.id);
    expect(h.db.sessions.findSessionByPlanId(h.workspace.id, h.plan.id)?.id).toBe(body.sessionId);
    expect(h.knowledge.get(h.workspace.id, h.plan.id).planStatus).toBe('implementing');

    await vi.waitFor(() => expect(h.starts).toHaveLength(1));
    expect(h.starts[0]!.prompt).toContain('已引用方案');
    expect(h.starts[0]!.prompt).toContain('Ship It');

    const listed = (await (
      await fetch(`${h.base}/api/workspaces/${h.workspace.id}/plans`)
    ).json()) as { plans: Array<Record<string, unknown>> };
    expect(listed.plans[0]).toMatchObject({
      status: 'implementing',
      implementationSessionId: body.sessionId,
    });
  });

  it('reuses the existing implementation session', async () => {
    const h = await setup();
    const first = (await (await implement(h.base, h.workspace.id, h.plan.id, true)).json()) as {
      sessionId: string;
    };

    const second = await implement(h.base, h.workspace.id, h.plan.id, true);
    expect(second.status).toBe(200);
    expect((await second.json()) as { sessionId: string; created: boolean }).toMatchObject({
      sessionId: first.sessionId,
      created: false,
    });
    expect(h.starts).toHaveLength(1);
  });

  it('implements a verified plan without confirmation', async () => {
    const h = await setup();
    h.knowledge.verify(h.workspace.id, h.plan.id, true);

    const response = await implement(h.base, h.workspace.id, h.plan.id);
    expect(response.status).toBe(201);
  });

  it('starts the implementation session on the requested runtime', async () => {
    const h = await setup();
    h.knowledge.verify(h.workspace.id, h.plan.id, true);

    const response = await implement(h.base, h.workspace.id, h.plan.id, undefined, 'codex');
    expect(response.status).toBe(201);
    const body = (await response.json()) as { sessionId: string };
    expect(h.db.sessions.getSession(body.sessionId)?.runtime).toBe('codex');
  });

  it('rejects non-plan and unknown documents', async () => {
    const h = await setup();
    const note = h.knowledge.create(h.workspace.id, { title: 'Note', body: '# Note', kind: 'note' });

    const notPlan = await implement(h.base, h.workspace.id, note.id, true);
    expect(notPlan.status).toBe(400);
    expect(((await notPlan.json()) as { code: string }).code).toBe('knowledge_not_plan');

    const missing = await implement(h.base, h.workspace.id, 'kn_missing', true);
    expect(missing.status).toBe(404);
  });

  it('lists, diffs, and reverts plan versions', async () => {
    const h = await setup();
    h.knowledge.update(h.workspace.id, h.plan.id, { body: '# Ship It\n\nDo it better.' });

    const versions = (await (
      await fetch(`${h.base}/api/workspaces/${h.workspace.id}/plans/${h.plan.id}/versions`)
    ).json()) as { versions: Array<{ id: string; version: number; author: string }> };
    expect(versions.versions).toHaveLength(2);
    const first = versions.versions.find((version) => version.version === 1)!;
    expect(first.author).toBe('agent');

    const diff = (await (
      await fetch(
        `${h.base}/api/workspaces/${h.workspace.id}/plans/${h.plan.id}/diff?from=${first.id}`,
      )
    ).json()) as { additions: number; deletions: number; hunks: unknown[] };
    expect(diff.additions).toBeGreaterThan(0);
    expect(diff.deletions).toBeGreaterThan(0);
    expect(diff.hunks.length).toBeGreaterThan(0);

    const reverted = await fetch(
      `${h.base}/api/workspaces/${h.workspace.id}/plans/${h.plan.id}/revert`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ versionId: first.id }),
      },
    );
    expect(reverted.status).toBe(200);
    expect(h.knowledge.get(h.workspace.id, h.plan.id).body).toContain('Do it.');
    expect(h.knowledge.listPlanVersions(h.workspace.id, h.plan.id)).toHaveLength(3);
  });

  it('toggles plan stages and reports progress', async () => {
    const h = await setup();
    const stages = h.knowledge.createAgentDocument(h.workspace.id, {
      title: 'Stages',
      body: '# Stages\n\n- [ ] one\n- [ ] two\n',
      kind: 'plan',
    });

    const toggled = await fetch(
      `${h.base}/api/workspaces/${h.workspace.id}/plans/${stages.id}/tasks`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ index: 1, done: true }),
      },
    );
    expect(toggled.status).toBe(200);
    const body = (await toggled.json()) as {
      plan: { progress?: { done: number; total: number } };
    };
    expect(body.plan.progress).toEqual({ done: 1, total: 2 });
    const updated = h.knowledge.get(h.workspace.id, stages.id);
    expect(updated.body).toContain('- [x] two');
    // Finishing a stage is progress, not human verification of the plan.
    expect(updated.authority).toBe('derived');
    expect(updated.lastEditedBy).toBe('user');

    const missing = await fetch(
      `${h.base}/api/workspaces/${h.workspace.id}/plans/${stages.id}/tasks`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ index: 9, done: true }),
      },
    );
    expect(missing.status).toBe(404);

    const listed = (await (
      await fetch(`${h.base}/api/workspaces/${h.workspace.id}/plans`)
    ).json()) as { plans: Array<{ id: string; progress?: { done: number; total: number } }> };
    expect(listed.plans.find((plan) => plan.id === stages.id)?.progress).toEqual({
      done: 1,
      total: 2,
    });
  });
});
