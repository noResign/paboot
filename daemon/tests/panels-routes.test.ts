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
import { registerPanelRoutes } from '../src/routes/panels';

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
  { name: '风险', summary: '风险边界', instructions: '从风险视角审查。' },
];

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paboot-panel-routes-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paboot-panel-routes-data-'));
  tempDirs.push(dir, dataDir);
  const db = new Db(':memory:');
  dbs.push(db);
  const workspace = db.workspaces.seedDefaultWorkspace(dir, 'ask')!;
  const knowledge = new KnowledgeStore(dataDir);
  const ctx = {
    db,
    knowledge,
    registry: {
      driver: (id: string) =>
        id === 'builtin' || id === 'claude' ? { id, internal: false } : undefined,
    },
  } as unknown as AppContext;

  const app = express();
  app.use(express.json());
  registerPanelRoutes(app, ctx, { startPanel: () => {} });
  const server = app.listen(0);
  servers.push(server);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  return {
    db,
    workspace,
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  };
}

describe('panel routes', () => {
  it('creates, lists, and reads a cabinet meeting', async () => {
    const h = await setup();
    const created = await fetch(`${h.base}/api/workspaces/${h.workspace.id}/panels`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idea: '加一个计划选择器', advisors, maxRounds: 2 }),
    });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { panelId: string; sessionId: string };

    const listed = (await (
      await fetch(`${h.base}/api/workspaces/${h.workspace.id}/panels`)
    ).json()) as { panels: Array<Record<string, unknown>> };
    expect(listed.panels).toHaveLength(1);
    expect(listed.panels[0]).toMatchObject({
      id: body.panelId,
      sessionId: body.sessionId,
      status: 'scouting',
      phase: 'scout',
    });

    const detail = (await (
      await fetch(`${h.base}/api/panels/${body.panelId}`)
    ).json()) as {
      panel: { participants: Array<{ role: string }>; workspaceId: string };
    };
    expect(detail.panel.workspaceId).toBe(h.workspace.id);
    expect(detail.panel.participants).toHaveLength(4);
    expect(detail.panel.participants.filter((row) => row.role === 'leader')).toHaveLength(1);

    const bySession = (await (
      await fetch(`${h.base}/api/sessions/${body.sessionId}/panel`)
    ).json()) as { panel: { id: string } | null };
    expect(bySession.panel?.id).toBe(body.panelId);

    const noPanel = (await (
      await fetch(`${h.base}/api/sessions/no-such-session/panel`)
    ).json()) as { panel: unknown };
    expect(noPanel.panel).toBeNull();
  });

  it('queues notes and cancels the meeting', async () => {
    const h = await setup();
    const created = (await (
      await fetch(`${h.base}/api/workspaces/${h.workspace.id}/panels`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idea: '加一个计划选择器', advisors }),
      })
    ).json()) as { panelId: string };

    const note = await fetch(`${h.base}/api/panels/${created.panelId}/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '优先考虑桌面端' }),
    });
    expect(note.status).toBe(200);
    const panel = h.db.turns.getPanel(created.panelId)!;
    expect(panel.pending_notes).toContain('优先考虑桌面端');

    const cancelled = await fetch(`${h.base}/api/panels/${created.panelId}/cancel`, {
      method: 'POST',
    });
    expect(cancelled.status).toBe(200);
    expect(h.db.turns.getPanel(created.panelId)?.status).toBe('cancelled');

    // After the meeting ends there is no round left to consume a new note.
    const late = await fetch(`${h.base}/api/panels/${created.panelId}/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '太迟了' }),
    });
    expect(late.status).toBe(409);
  });

  it('rejects an invalid advisor list', async () => {
    const h = await setup();
    const response = await fetch(`${h.base}/api/workspaces/${h.workspace.id}/panels`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idea: 'x', advisors: [advisors[0]] }),
    });
    expect(response.status).toBe(400);
  });

  it('saves, upserts, lists and deletes reusable advisors', async () => {
    const h = await setup();
    const url = `${h.base}/api/workspaces/${h.workspace.id}/advisors`;

    const empty = (await (await fetch(url)).json()) as { advisors: unknown[] };
    expect(empty.advisors).toEqual([]);

    const saved = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '架构',
        summary: '技术实现',
        instructions: '你是架构阁员，关注模块落点与跨端影响。',
        runtime: 'claude',
      }),
    });
    expect(saved.status).toBe(200);
    const first = (await saved.json()) as {
      advisor: { id: string; name: string; runtime: string | null };
    };
    expect(first.advisor.name).toBe('架构');
    expect(first.advisor.runtime).toBe('claude');

    const updated = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '架构',
        summary: '技术实现',
        instructions: '你是架构阁员，关注模块落点、协议与回滚。',
        runtime: 'claude',
      }),
    });
    const second = (await updated.json()) as {
      advisor: { id: string; instructions: string; runtime: string | null };
    };
    expect(second.advisor.id).toBe(first.advisor.id);
    expect(second.advisor.instructions).toContain('回滚');
    expect(second.advisor.runtime).toBe('claude');

    const patched = await fetch(`${url}/${first.advisor.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '架构师',
        summary: '技术实现与回滚',
        instructions: '更新后的提示词。',
        runtime: 'builtin',
      }),
    });
    expect(patched.status).toBe(200);
    expect(((await patched.json()) as { advisor: Record<string, unknown> }).advisor).toMatchObject({
      id: first.advisor.id,
      name: '架构师',
      summary: '技术实现与回滚',
      runtime: null,
      sourceAgentId: null,
    });

    const listed = (await (await fetch(url)).json()) as { advisors: Array<{ id: string }> };
    expect(listed.advisors.map((advisor) => advisor.id)).toEqual([first.advisor.id]);

    const removed = await fetch(`${url}/${first.advisor.id}`, { method: 'DELETE' });
    expect(removed.status).toBe(200);
    const afterDelete = (await (await fetch(url)).json()) as { advisors: unknown[] };
    expect(afterDelete.advisors).toEqual([]);

    const missing = await fetch(`${url}/adv_missing`, { method: 'DELETE' });
    expect(missing.status).toBe(404);
  });

  it('rejects renaming an advisor onto another advisor name', async () => {
    const h = await setup();
    const url = `${h.base}/api/workspaces/${h.workspace.id}/advisors`;
    const first = (await (
      await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '产品', instructions: '产品视角。' }),
      })
    ).json()) as { advisor: { id: string } };
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '架构', instructions: '架构视角。' }),
    });

    const response = await fetch(`${url}/${first.advisor.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '架构' }),
    });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe('advisor_name_exists');
  });

  it('copies a meeting member into the reusable bench', async () => {
    const h = await setup();
    const created = (await (
      await fetch(`${h.base}/api/workspaces/${h.workspace.id}/panels`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idea: '保存班子', advisors }),
      })
    ).json()) as { sessionId: string };

    const member = h.db.agents.listSessionAgents(created.sessionId).find((row) => row.role === 'member')!;
    const response = await fetch(
      `${h.base}/api/workspaces/${h.workspace.id}/advisors/from-agent`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: member.agent_id }),
      },
    );
    expect(response.status).toBe(200);
    const saved = (await response.json()) as {
      advisor: { id: string; name: string; runtime: string | null; sourceAgentId: string | null };
    };
    const agent = h.db.agents.getAgent(member.agent_id)!;
    expect(saved.advisor.name).toBe(agent.name);
    expect(saved.advisor.runtime).toBeNull();
    expect(saved.advisor.sourceAgentId).toBe(agent.id);

    const again = (await (
      await fetch(`${h.base}/api/workspaces/${h.workspace.id}/advisors/from-agent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: member.agent_id }),
      })
    ).json()) as { advisor: { id: string; sourceAgentId: string | null } };
    expect(again.advisor.id).toBe(saved.advisor.id);
    expect(again.advisor.sourceAgentId).toBe(agent.id);

    const patched = await fetch(
      `${h.base}/api/workspaces/${h.workspace.id}/advisors/${saved.advisor.id}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instructions: '编辑后的团队提示词。' }),
      },
    );
    expect(patched.status).toBe(200);
    expect(
      ((await patched.json()) as { advisor: { sourceAgentId: string | null } }).advisor
        .sourceAgentId,
    ).toBe(agent.id);

    const listed = (await (
      await fetch(`${h.base}/api/workspaces/${h.workspace.id}/advisors`)
    ).json()) as { advisors: Array<{ name: string }> };
    expect(listed.advisors.map((advisor) => advisor.name)).toContain(agent.name);
  });

  it('queues, edits, and withdraws targeted ops', async () => {
    const h = await setup();
    const created = (await (
      await fetch(`${h.base}/api/workspaces/${h.workspace.id}/panels`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idea: '定向补充', advisors }),
      })
    ).json()) as { panelId: string; sessionId: string };
    const member = h.db
      .agents.listSessionAgents(created.sessionId)
      .find((row) => row.role === 'member')!;

    const noteRes = await fetch(`${h.base}/api/panels/${created.panelId}/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '只给架构', agentId: member.agent_id }),
    });
    expect(noteRes.status).toBe(200);
    const note = (await noteRes.json()) as {
      op: { id: string; kind: string; agentId: string | null };
    };
    expect(note.op).toMatchObject({ kind: 'note', agentId: member.agent_id });

    const listed = (await (
      await fetch(`${h.base}/api/panels/${created.panelId}/ops`)
    ).json()) as { ops: Array<{ id: string; kind: string; text?: string }> };
    expect(listed.ops).toHaveLength(1);

    const patched = await fetch(`${h.base}/api/panels/${created.panelId}/ops/${note.op.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '改过的补充' }),
    });
    expect(patched.status).toBe(200);

    const removed = await fetch(`${h.base}/api/panels/${created.panelId}/ops/${note.op.id}`, {
      method: 'DELETE',
    });
    expect(removed.status).toBe(200);
    const empty = (await (
      await fetch(`${h.base}/api/panels/${created.panelId}/ops`)
    ).json()) as { ops: unknown[] };
    expect(empty.ops).toHaveLength(0);
  });

  it('rejects a note targeted at a non-member', async () => {
    const h = await setup();
    const created = (await (
      await fetch(`${h.base}/api/workspaces/${h.workspace.id}/panels`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idea: '越界目标', advisors }),
      })
    ).json()) as { panelId: string };
    const response = await fetch(`${h.base}/api/panels/${created.panelId}/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'x', agentId: 'agent_missing' }),
    });
    expect(response.status).toBe(400);
  });

  it('gates converge, extend, and rerun by meeting phase', async () => {
    const h = await setup();
    const created = (await (
      await fetch(`${h.base}/api/workspaces/${h.workspace.id}/panels`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idea: '轮间控制', advisors, maxRounds: 3 }),
      })
    ).json()) as { panelId: string; sessionId: string };

    // Scout phase: convergence has no positions yet.
    const early = await fetch(`${h.base}/api/panels/${created.panelId}/converge`, {
      method: 'POST',
    });
    expect(early.status).toBe(409);

    h.db.turns.updatePanel(created.panelId, { status: 'debating', phase: 'critique', round: 1 });
    const converge = await fetch(`${h.base}/api/panels/${created.panelId}/converge`, {
      method: 'POST',
    });
    expect(converge.status).toBe(200);
    const converged = (await converge.json()) as { op: { id: string; kind: string } };
    expect(converged.op.kind).toBe('converge');
    const again = (await (
      await fetch(`${h.base}/api/panels/${created.panelId}/converge`, { method: 'POST' })
    ).json()) as { op: { id: string } };
    expect(again.op.id).toBe(converged.op.id);

    // maxRounds 3 + two pending extends = the 5-round cap.
    expect(
      (await fetch(`${h.base}/api/panels/${created.panelId}/extend`, { method: 'POST' })).status,
    ).toBe(200);
    expect(
      (await fetch(`${h.base}/api/panels/${created.panelId}/extend`, { method: 'POST' })).status,
    ).toBe(200);
    expect(
      (await fetch(`${h.base}/api/panels/${created.panelId}/extend`, { method: 'POST' })).status,
    ).toBe(409);

    const member = h.db
      .agents.listSessionAgents(created.sessionId)
      .find((row) => row.role === 'member')!;
    const rerun = await fetch(
      `${h.base}/api/panels/${created.panelId}/advisors/${member.agent_id}/rerun`,
      { method: 'POST' },
    );
    expect(rerun.status).toBe(200);
    const missing = await fetch(
      `${h.base}/api/panels/${created.panelId}/advisors/agent_missing/rerun`,
      { method: 'POST' },
    );
    expect(missing.status).toBe(404);
  });

  it('continues a finished panel over HTTP and rejects active ones', async () => {
    const h = await setup();
    const created = (await (
      await fetch(`${h.base}/api/workspaces/${h.workspace.id}/panels`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idea: '会后再议', advisors, autoStart: false }),
      })
    ).json()) as { panelId: string; sessionId: string };

    // Pending panel cannot be continued yet.
    const whilePending = await fetch(`${h.base}/api/panels/${created.panelId}/continue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '新观点', rounds: 2 }),
    });
    expect(whilePending.status).toBe(409);

    // Simulate a finished meeting with a completed scout task so continue skips scout.
    const hostId = (
      JSON.parse(h.db.turns.getPanel(created.panelId)!.config_json!) as { hostAgentId: string }
    ).hostAgentId;
    const initTurnId = 'turn_init';
    h.db.turns.createTurn({
      id: initTurnId,
      sessionId: created.sessionId,
      prompt: '会后再议',
      tokenLimit: 0,
      now: Date.now(),
    });
    const scoutMsgId = h.db.messages.addCommittedMessage({
      sessionId: created.sessionId,
      role: 'assistant',
      content: '已有勘察简报',
      agentId: hostId,
      turnId: initTurnId,
      taskId: 'task_scout',
    });
    h.db.turns.createTask({
      id: 'task_scout',
      sessionId: created.sessionId,
      turnId: initTurnId,
      agentId: hostId,
      source: 'panel',
      prompt: 'scout',
      needsWrite: false,
      snapshotSeq: 0,
      now: Date.now(),
      panelId: created.panelId,
      panelPhase: 'scout',
      panelRound: 0,
    });
    h.db.turns.updateTask('task_scout', { status: 'done', endedAt: Date.now(), messageId: scoutMsgId });
    h.db.turns.updatePanel(created.panelId, {
      status: 'done',
      phase: 'synth',
      round: 2,
      maxRounds: 2,
      turnId: initTurnId,
    });

    const continued = await fetch(`${h.base}/api/panels/${created.panelId}/continue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '请从移动端离线场景再讨论一轮', rounds: 2 }),
    });
    expect(continued.status).toBe(202);
    const body = (await continued.json()) as {
      panel: { status: string; round: number; maxRounds: number };
      turnId: string;
    };
    expect(body.turnId).toMatch(/^turn_/);
    expect(body.panel.status).toBe('debating');
    expect(body.panel.round).toBe(3);
    expect(body.panel.maxRounds).toBe(4);
  });

  it('404s unknown panels', async () => {
    const h = await setup();
    expect((await fetch(`${h.base}/api/panels/panel_missing`)).status).toBe(404);
  });
});
