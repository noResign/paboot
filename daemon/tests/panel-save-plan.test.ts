import fs from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../src/app/context';
import { Db } from '../src/db/db';
import { KnowledgeStore } from '../src/knowledge/store';
import { createPanel } from '../src/panels/service';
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

const advisors = [
  { name: '产品', summary: '用户价值', instructions: '从产品视角审查。' },
  { name: '架构', summary: '技术实现', instructions: '从架构视角审查。' },
];

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paboot-panel-save-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paboot-panel-save-data-'));
  tempDirs.push(dir, dataDir);
  const db = new Db(':memory:');
  dbs.push(db);
  const workspace = db.workspaces.seedDefaultWorkspace(dir, 'ask')!;
  const knowledge = new KnowledgeStore(dataDir);
  const ctx = {
    db,
    knowledge,
    registry: {
      driver: (id: string) => (id === 'builtin' ? { id, internal: false } : undefined),
    },
  } as unknown as AppContext;

  const app = express();
  app.use(express.json());
  registerMcpPlanRoutes(app, ctx);
  const server = app.listen(0);
  servers.push(server);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  return {
    db,
    workspace,
    ctx,
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  };
}

function panelIds(ctx: AppContext, panelId: string) {
  const panel = ctx.db.turns.getPanel(panelId)!;
  const config = JSON.parse(panel.config_json!) as { hostAgentId: string; advisorIds: string[] };
  return { panel, hostId: config.hostAgentId, advisorId: config.advisorIds[0]! };
}

async function save(
  base: string,
  runId: string,
  overrides: { title?: string; body?: string } = {},
) {
  return fetch(`${base}/api/internal/mcp/save-plan`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ runId, title: 'Ship It', body: '# Ship It\n\nDo it.', ...overrides }),
  });
}

describe('panel plan linkage', () => {
  it('lets only the host save the plan and links it to the panel', async () => {
    const h = await setup();
    const created = createPanel(h.ctx, {
      workspace: h.workspace,
      idea: 'x',
      advisors,
      maxRounds: 1,
    });
    const { panel, hostId } = panelIds(h.ctx, created.panelId);
    h.db.turns.updatePanel(created.panelId, { status: 'synthesizing', phase: 'synth' });
    h.db.runs.createRun({
      id: 'host-run',
      sessionId: panel.session_id,
      runtime: 'builtin',
      model: null,
      prompt: 'synth',
      status: 'running',
      trigger: 'user',
      agentId: hostId,
    });

    const response = await save(h.base, 'host-run');
    expect(response.status).toBe(201);
    const planId = h.db.turns.getPanel(created.panelId)?.plan_doc_id;
    expect(planId).toBeTruthy();

    // The meeting is over; the host may still revise the same plan file.
    h.db.turns.updatePanel(created.panelId, { status: 'done' });
    const second = await save(h.base, 'host-run', { body: '# Ship It\n\nDo it better.' });
    expect(second.status).toBe(200);
    const updated = (await second.json()) as { updated: boolean; document: { id: string } };
    expect(updated.updated).toBe(true);
    expect(updated.document.id).toBe(planId);
    expect(h.ctx.knowledge.get(h.workspace.id, planId!).body).toContain('Do it better.');
  });

  it('locks a plan once it leaves draft', async () => {
    const h = await setup();
    const created = createPanel(h.ctx, {
      workspace: h.workspace,
      idea: 'x',
      advisors,
      maxRounds: 1,
    });
    const { panel, hostId } = panelIds(h.ctx, created.panelId);
    h.db.turns.updatePanel(created.panelId, { status: 'synthesizing', phase: 'synth' });
    h.db.runs.createRun({
      id: 'host-run',
      sessionId: panel.session_id,
      runtime: 'builtin',
      model: null,
      prompt: 'synth',
      status: 'running',
      trigger: 'user',
      agentId: hostId,
    });
    expect((await save(h.base, 'host-run')).status).toBe(201);

    const planId = h.db.turns.getPanel(created.panelId)!.plan_doc_id!;
    h.ctx.knowledge.setPlanStatus(h.workspace.id, planId, 'implementing');
    const second = await save(h.base, 'host-run', { body: '# Ship It v2' });
    expect(second.status).toBe(409);
    expect(((await second.json()) as { code: string }).code).toBe('plan_locked');
  });

  it('refuses to save before synthesis', async () => {
    const h = await setup();
    const created = createPanel(h.ctx, {
      workspace: h.workspace,
      idea: 'x',
      advisors,
      maxRounds: 1,
    });
    const { panel, hostId } = panelIds(h.ctx, created.panelId);
    h.db.runs.createRun({
      id: 'early-host-run',
      sessionId: panel.session_id,
      runtime: 'builtin',
      model: null,
      prompt: 'scout',
      status: 'running',
      trigger: 'user',
      agentId: hostId,
    });

    const response = await save(h.base, 'early-host-run');
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe('not_synthesizing');
    expect(h.db.turns.getPanel(created.panelId)?.plan_doc_id).toBeNull();
  });

  it('refuses an advisor run', async () => {
    const h = await setup();
    const created = createPanel(h.ctx, {
      workspace: h.workspace,
      idea: 'x',
      advisors,
      maxRounds: 1,
    });
    const { panel, advisorId } = panelIds(h.ctx, created.panelId);
    h.db.runs.createRun({
      id: 'advisor-run',
      sessionId: panel.session_id,
      runtime: 'builtin',
      model: null,
      prompt: 'position',
      status: 'running',
      trigger: 'user',
      agentId: advisorId,
    });

    const response = await save(h.base, 'advisor-run');
    expect(response.status).toBe(403);
    expect(((await response.json()) as { code: string }).code).toBe('not_cabinet_host');
    expect(h.db.turns.getPanel(created.panelId)?.plan_doc_id).toBeNull();
  });
});
