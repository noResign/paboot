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
import { savePlanTool } from '../src/mcp/servers/paboot_plans/tools/save-plan';
import { registerMcpPlanRoutes } from '../src/routes/mcp-plans';

const servers: Server[] = [];
const dbs: Db[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const db of dbs.splice(0)) db.close();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function setup() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paboot-plan-mcp-data-'));
  const workspacePath = fs.mkdtempSync(path.join(os.tmpdir(), 'paboot-plan-mcp-ws-'));
  tempDirs.push(dataDir, workspacePath);

  const db = new Db(':memory:');
  dbs.push(db);
  const workspace = db.workspaces.createWorkspace({ name: 'demo', path: workspacePath });
  const cabinet = db.sessions.createSession({
    id: 'cabinet-session',
    runtime: 'builtin',
    workspaceId: workspace.id,
    permissionMode: 'ask',
    cwd: workspace.path,
    purpose: 'cabinet',
  });
  const normal = db.sessions.createSession({
    id: 'normal-session',
    runtime: 'builtin',
    workspaceId: workspace.id,
    permissionMode: 'ask',
    cwd: workspace.path,
  });
  db.runs.createRun({
    id: 'cabinet-run',
    sessionId: cabinet.id,
    runtime: 'builtin',
    model: null,
    prompt: 'idea',
    status: 'succeeded',
    trigger: 'user',
  });
  db.runs.createRun({
    id: 'normal-run',
    sessionId: normal.id,
    runtime: 'builtin',
    model: null,
    prompt: 'hi',
    status: 'succeeded',
    trigger: 'user',
  });
  db.runs.createRun({
    id: 'scheduled-cabinet-run',
    sessionId: cabinet.id,
    runtime: 'builtin',
    model: null,
    prompt: 'scheduled',
    status: 'succeeded',
    trigger: 'scheduled',
  });

  const knowledge = new KnowledgeStore(dataDir);
  const syncWorkspace = vi.fn();
  const app = express();
  app.use(express.json());
  registerMcpPlanRoutes(app, {
    db,
    knowledge,
    knowledgeIndex: { syncWorkspace },
  } as unknown as AppContext);
  const server = app.listen(0);
  servers.push(server);
  await new Promise<void>((resolve) => server.once('listening', resolve));

  return {
    db,
    knowledge,
    workspaceId: workspace.id,
    cabinetSessionId: cabinet.id,
    syncWorkspace,
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  };
}

function saveBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    runId: 'cabinet-run',
    title: 'Ship It',
    body: '# Ship It\n\nDo it.',
    ...overrides,
  };
}

async function save(base: string, overrides: Record<string, unknown> = {}) {
  return fetch(`${base}/api/internal/mcp/save-plan`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(saveBody(overrides)),
  });
}

describe('agent-facing cabinet plan route', () => {
  it('saves one derived plan scoped to the cabinet session', async () => {
    const h = await setup();
    const audit = vi.spyOn(h.db.misc, 'audit');

    const response = await save(h.base, { tags: ['cabinet', 'plan'] });
    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      document: { id: string; path: string; kind: string; planStatus: string; title: string };
    };
    expect(body.document).toMatchObject({
      kind: 'plan',
      planStatus: 'draft',
      title: 'Ship It',
    });
    expect(body.document.path).toMatch(/^plans\/ship-it/);

    const saved = h.knowledge.list(h.workspaceId, { kind: 'plan' })[0]!;
    expect(saved.origin).toBe('agent');
    expect(saved.authority).toBe('derived');
    expect(saved.lastEditedBy).toBe('agent');
    expect(saved.sourceSessionId).toBe(h.cabinetSessionId);
    expect(saved.tags).toEqual(['cabinet', 'plan']);
    expect(h.syncWorkspace).toHaveBeenCalledWith(h.workspaceId);
    expect(audit).toHaveBeenCalledWith('plan_save_mcp', expect.stringContaining('cabinet-run'));
  });

  it('updates the same plan when the host saves again', async () => {
    const h = await setup();
    const first = await save(h.base);
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as { document: { id: string } };

    const second = await save(h.base, {
      title: 'Ship It v2',
      body: '# Ship It v2\n\nDo it better.',
    });
    expect(second.status).toBe(200);
    const body = (await second.json()) as {
      updated: boolean;
      document: { id: string; title: string; planStatus: string };
    };
    expect(body.updated).toBe(true);
    expect(body.document).toMatchObject({
      id: firstBody.document.id,
      title: 'Ship It v2',
      planStatus: 'draft',
    });
    expect(h.knowledge.list(h.workspaceId, { kind: 'plan' })).toHaveLength(1);
    expect(h.knowledge.get(h.workspaceId, firstBody.document.id).body).toContain('Do it better.');
  });

  it('refuses to revise a plan that has left draft', async () => {
    const h = await setup();
    const first = await save(h.base);
    const { document } = (await first.json()) as { document: { id: string } };
    h.knowledge.setPlanStatus(h.workspaceId, document.id, 'done');

    const second = await save(h.base, { body: '# Ship It v2' });
    expect(second.status).toBe(409);
    expect(((await second.json()) as { code: string }).code).toBe('plan_locked');
  });

  it('refuses ordinary chats, scheduled runs, and unknown runs', async () => {
    const h = await setup();

    const ordinary = await save(h.base, { runId: 'normal-run' });
    expect(ordinary.status).toBe(403);
    expect(((await ordinary.json()) as { code: string }).code).toBe('not_cabinet');

    const scheduled = await save(h.base, { runId: 'scheduled-cabinet-run' });
    expect(scheduled.status).toBe(409);
    expect(((await scheduled.json()) as { code: string }).code).toBe('recursion_blocked');

    const unknown = await save(h.base, { runId: 'nope' });
    expect(unknown.status).toBe(404);
  });

  it('validates title, body, and tags', async () => {
    const h = await setup();
    expect((await save(h.base, { title: '' })).status).toBe(400);
    expect((await save(h.base, { body: '   ' })).status).toBe(400);
    expect((await save(h.base, { body: 'x'.repeat(80_001) })).status).toBe(400);
    expect((await save(h.base, { tags: ['ok', 42] })).status).toBe(400);
  });
});

describe('save_plan MCP tool', () => {
  it('forwards only the run id and plan fields to the daemon', async () => {
    const calls: Array<{ method: string; path: string; body: unknown }> = [];
    const result = await savePlanTool.run(
      { title: 'Ship It', body: '# Ship It' },
      {
        runId: 'run-1',
        sessionId: '',
        callDaemon: async (method, requestPath, body) => {
          calls.push({ method, path: requestPath, body });
          return { ok: true };
        },
      },
    );

    expect(calls).toEqual([
      {
        method: 'POST',
        path: '/api/internal/mcp/save-plan',
        body: { runId: 'run-1', title: 'Ship It', body: '# Ship It', summary: undefined, tags: undefined },
      },
    ]);
    expect(result).toEqual({ ok: true });
  });
});
