import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { addToSession, createAgent } from '../src/agents/index.js';
import type { AppContext } from '../src/app/context.js';
import { Db } from '../src/db/db.js';
import { evaluateToolPermission } from '../src/permissions/evaluator.js';
import { PermissionManager } from '../src/permissions/permissions.js';
import { registerSessionOverviewRoutes } from '../src/routes/session-overview.js';
import { RunNotifier } from '../src/runs/run-notifier.js';
import { destroySession } from '../src/runs/session-destroy.js';
import { SessionNotifier } from '../src/runs/session-notifier.js';
import { normalizeAcpMcpToolName } from '../src/runtimes/acp-tool-name.js';
import type { RuntimeDriver, RuntimeDriverRequest } from '../src/runtimes/RuntimeDriver.js';
import { defaultCapabilities } from '../src/runtimes/types.js';
import { getWorkspaceSessionStatus, listWorkspaceSessions } from '../src/space-admin/index.js';
import type { SessionEvent } from '../src/types/api.js';

const tempDirs: string[] = [];
const servers: import('node:http').Server[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    ),
  );
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function startHarness() {
  const workspacePath = fs.realpathSync(tempDir('paboot-overview-'));
  const db = new Db(':memory:');
  const workspace = db.workspaces.createWorkspace({ name: 'demo', path: workspacePath });
  const starts: RuntimeDriverRequest[] = [];
  const driver: RuntimeDriver = {
    id: 'claude',
    async deleteNativeSession() {
      return 'deleted';
    },
    start(req) {
      starts.push(req);
      return {
        id: req.runId,
        cancel() {},
        promise: Promise.resolve({
          status: 'succeeded' as const,
          exitCode: 0,
          error: null,
        }),
      };
    },
  };
  const sessionNotifier = new SessionNotifier();
  const ctx = {
    db,
    config: {
      dataDir: workspacePath,
      token: 'op-token',
      serverToken: 'srv-token',
      permissionMode: 'auto',
      securityProfile: 'personal',
      host: '127.0.0.1',
      port: 1,
      runIdleTimeoutMs: 0,
    },
    permissions: new PermissionManager(),
    notifier: new RunNotifier(),
    sessionNotifier,
    drivers: {
      get: (id: string) => (id === 'claude' ? driver : undefined),
      list: () => [driver],
    },
    registry: {
      get: () => ({ id: 'claude' }),
      driver: (id: string) => (id === 'claude' ? driver : undefined),
      detection: () => ({
        id: 'claude',
        available: true,
        capabilities: defaultCapabilities,
      }),
      detect: async () => ({
        id: 'claude',
        available: true,
        capabilities: defaultCapabilities,
      }),
    },
    attachments: {
      get: () => undefined,
      deleteForSession: async () => {},
    },
    knowledge: {
      root: () => workspacePath,
      get: () => {
        throw new Error('not found');
      },
    },
  } as unknown as AppContext;

  const app = express();
  app.use(express.json());
  registerSessionOverviewRoutes(app, ctx);
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  servers.push(server);
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  const request = (method: string, url: string, body?: unknown) =>
    fetch(`${base}${url}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

  return { ctx, db, workspace, starts, sessionNotifier, request };
}

describe('session overview', () => {
  it('supports user CRUD, protects user items from AI mutation, and broadcasts SSE events', async () => {
    const { ctx, db, workspace, sessionNotifier, request } = await startHarness();
    const session = db.sessions.createSession({
      id: 's-overview-1',
      runtime: 'claude',
      workspaceId: workspace.id,
      permissionMode: 'auto',
      cwd: workspace.path,
      title: 'Overview Demo',
    });
    db.runs.createRun({
      id: 'r-overview-1',
      sessionId: session.id,
      runtime: 'claude',
      model: null,
      prompt: 'hello',
      status: 'running',
      permissionMode: 'auto',
    });
    const run = { id: 'r-overview-1' };

    const events: SessionEvent[] = [];
    const unsubscribe = sessionNotifier.subscribe(session.id, (ev) => events.push(ev));

    // User adds an item
    const addRes = await request('POST', `/api/sessions/${session.id}/overview/items`, {
      content: '确认使用极简一句话列表',
    });
    expect(addRes.status).toBe(201);
    const added = (await addRes.json()) as { item: { id: string; source: string }; items: unknown[] };
    expect(added.item.source).toBe('user');
    expect(added.items).toHaveLength(1);

    // AI adds two items via internal MCP endpoint
    const aiAddRes = await request(
      'POST',
      `/api/internal/session-overview/update?runId=${encodeURIComponent(run.id)}`,
      {
        operations: [
          { op: 'add', content: '已完成 daemon 数据库迁移 v22' },
          { op: 'add', content: '已接入 MCP 工具与权限规则' },
        ],
      },
    );
    expect(aiAddRes.status).toBe(200);
    const aiAdded = (await aiAddRes.json()) as {
      applied: number;
      items: Array<{ id: string; source: string; content: string }>;
    };
    expect(aiAdded.applied).toBe(2);
    expect(aiAdded.items).toHaveLength(3);
    const aiItems = aiAdded.items.filter((i) => i.source === 'ai');
    expect(aiItems).toHaveLength(2);

    // AI cannot modify or merge user-authored items (whole batch rolls back atomically)
    const blockedRes = await request(
      'POST',
      `/api/internal/session-overview/update?runId=${encodeURIComponent(run.id)}`,
      {
        operations: [
          { op: 'add', content: '不应落库的条目' },
          { op: 'remove', id: added.item.id },
        ],
      },
    );
    expect(blockedRes.status).toBe(403);
    expect(db.sessionOverview.listItems(session.id)).toHaveLength(3);

    // AI merges its two items into one concise summary
    const mergeRes = await request(
      'POST',
      `/api/internal/session-overview/update?runId=${encodeURIComponent(run.id)}`,
      {
        operations: [
          {
            op: 'merge',
            ids: [aiItems[0]!.id, aiItems[1]!.id],
            content: '已完成 daemon DB 迁移、MCP 工具与权限接入',
          },
        ],
      },
    );
    expect(mergeRes.status).toBe(200);
    const merged = (await mergeRes.json()) as {
      items: Array<{ id: string; source: string; content: string }>;
    };
    expect(merged.items).toHaveLength(2);
    const mergedAi = merged.items.find((i) => i.source === 'ai')!;
    expect(mergedAi.content).toBe('已完成 daemon DB 迁移、MCP 工具与权限接入');

    // User edits the AI item -> promoted to `user` source so AI won't overwrite it later,
    // and bubbles to the top because overview items sort by updated_at DESC.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const patchRes = await request(
      'PATCH',
      `/api/sessions/${session.id}/overview/items/${mergedAi.id}`,
      { content: 'daemon 核心后端已验收' },
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as {
      item: { id: string; source: string; content: string };
      items: Array<{ id: string }>;
    };
    expect(patched.item.source).toBe('user');
    expect(patched.item.content).toBe('daemon 核心后端已验收');
    expect(patched.items[0]!.id).toBe(mergedAi.id);

    // User deletes an item
    const delRes = await request(
      'DELETE',
      `/api/sessions/${session.id}/overview/items/${added.item.id}`,
    );
    expect(delRes.status).toBe(200);
    expect(db.sessionOverview.listItems(session.id)).toHaveLength(1);

    // SSE received overview_updated snapshots
    expect(events.filter((e) => e.type === 'overview_updated').length).toBeGreaterThanOrEqual(4);
    unsubscribe();

    // Destroying the session cascades overview items
    await destroySession(ctx, session.id);
    expect(db.sessionOverview.listItems(session.id)).toHaveLength(0);
  });

  it('enforces AI item cap, read-only/untrusted boundaries, and exposes overviews to space admin', async () => {
    const { ctx, db, workspace, request } = await startHarness();
    const session = db.sessions.createSession({
      id: 's-worker',
      runtime: 'claude',
      workspaceId: workspace.id,
      permissionMode: 'auto',
      cwd: workspace.path,
      title: 'Worker',
    });
    const managerSession = db.sessions.createSession({
      id: 's-manager',
      runtime: 'builtin',
      workspaceId: workspace.id,
      permissionMode: 'auto',
      cwd: workspace.path,
      title: 'Manager',
    });
    db.runs.createRun({
      id: 'r-worker',
      sessionId: session.id,
      runtime: 'claude',
      model: null,
      prompt: 'work',
      status: 'running',
      permissionMode: 'auto',
    });
    const run = { id: 'r-worker' };

    // Fill to 10 AI items
    const ops = Array.from({ length: 10 }, (_, idx) => ({
      op: 'add',
      content: `进展 ${idx + 1}`,
    }));
    const fillRes = await request(
      'POST',
      `/api/internal/session-overview/update?runId=${encodeURIComponent(run.id)}`,
      { operations: ops },
    );
    expect(fillRes.status).toBe(200);

    // 11th AI item without merge/remove is rejected
    const overRes = await request(
      'POST',
      `/api/internal/session-overview/update?runId=${encodeURIComponent(run.id)}`,
      { operations: [{ op: 'add', content: '第 11 条超限' }] },
    );
    expect(overRes.status).toBe(400);

    // Read-only session run can read via internal GET but cannot mutate via POST
    const roSession = db.sessions.createSession({
      id: 's-ro',
      runtime: 'claude',
      workspaceId: workspace.id,
      permissionMode: 'readOnly',
      cwd: workspace.path,
      title: 'RO',
    });
    db.runs.createRun({
      id: 'r-ro',
      sessionId: roSession.id,
      runtime: 'claude',
      model: null,
      prompt: 'inspect',
      status: 'running',
      permissionMode: 'readOnly',
    });
    const roRun = { id: 'r-ro' };
    const roGet = await request('GET', `/api/internal/session-overview?runId=${encodeURIComponent(roRun.id)}`);
    expect(roGet.status).toBe(200);
    const roPost = await request(
      'POST',
      `/api/internal/session-overview/update?runId=${encodeURIComponent(roRun.id)}`,
      { operations: [{ op: 'add', content: 'blocked' }] },
    );
    expect(roPost.status).toBe(403);

    // Untrusted run is blocked for both read and write
    db.runs.createRun({
      id: 'r-tainted',
      sessionId: session.id,
      runtime: 'claude',
      model: null,
      prompt: 'peer msg',
      status: 'running',
      permissionMode: 'auto',
    });
    db.runs.markRunUntrusted('r-tainted');
    const taintedRun = { id: 'r-tainted' };
    const taintedGet = await request(
      'GET',
      `/api/internal/session-overview?runId=${encodeURIComponent(taintedRun.id)}`,
    );
    expect(taintedGet.status).toBe(403);

    // Space admin sees overview bullets in listWorkspaceSessions and getWorkspaceSessionStatus
    const listed = listWorkspaceSessions(ctx, workspace.id, {
      currentSessionId: managerSession.id,
    });
    const workerItem = listed.sessions.find((s) => s.id === session.id)!;
    expect(workerItem.overview).toHaveLength(6);
    expect(workerItem.overviewTotal).toBe(10);

    const status = getWorkspaceSessionStatus(ctx, workspace.id, managerSession.id, {
      sessionId: session.id,
    });
    expect(status.sessions[0]!.overview).toHaveLength(10);
  });

  it('triggers an organize turn via the current session bot and blocks when read-only', async () => {
    const { db, workspace, starts, request } = await startHarness();
    const bot = createAgent(db, workspace, {
      name: 'Coder',
      kind: 'runtime',
      runtime: 'claude',
    });
    const session = db.sessions.createSession({
      id: 's-coding',
      runtime: 'claude',
      workspaceId: workspace.id,
      permissionMode: 'auto',
      cwd: workspace.path,
      title: 'Coding',
    });
    addToSession(db, { id: session.id, workspaceId: workspace.id }, bot.id);
    db.agents.upsertSessionAgent({
      session_id: session.id,
      agent_id: bot.id,
      role: 'leader',
      added_by: null,
      joined_at: Date.now(),
    });
    // Remove the shadow implicit agent so Coder is the explicit room leader
    for (const row of db.agents.listSessionAgents(session.id)) {
      if (row.agent_id !== bot.id) db.agents.deleteSessionAgent(session.id, row.agent_id);
    }

    const res = await request('POST', `/api/sessions/${session.id}/overview/organize`);
    expect(res.status).toBe(202);
    const body = (await res.json()) as { turnId: string; agentId: string };
    expect(body.turnId).toBeTruthy();
    expect(body.agentId).toBe(bot.id);
    // Give fire-and-forget dispatch a tick to invoke driver.start
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(starts.length).toBe(1);
    expect(starts[0]!.prompt).toContain('session_overview_update');

    const roSession = db.sessions.createSession({
      id: 's-ro-2',
      runtime: 'claude',
      workspaceId: workspace.id,
      permissionMode: 'readOnly',
      cwd: workspace.path,
      title: 'RO',
    });
    const roRes = await request('POST', `/api/sessions/${roSession.id}/overview/organize`);
    expect(roRes.status).toBe(403);
  });

  it('evaluates MCP permissions and normalizes ACP bare names correctly', () => {
    expect(normalizeAcpMcpToolName('session_overview_get')).toBe(
      'mcp__paboot_memory__session_overview_get',
    );
    expect(normalizeAcpMcpToolName('session_overview_update')).toBe(
      'mcp__paboot_memory__session_overview_update',
    );

    expect(
      evaluateToolPermission(
        { permissionMode: 'readOnly', readOnly: false, untrustedInput: false },
        { toolName: 'mcp__paboot_memory__session_overview_get' },
      ).decision,
    ).toBe('allow');
    expect(
      evaluateToolPermission(
        { permissionMode: 'readOnly', readOnly: false, untrustedInput: false },
        { toolName: 'mcp__paboot_memory__session_overview_update' },
      ).decision,
    ).toBe('deny');
    expect(
      evaluateToolPermission(
        { permissionMode: 'auto', readOnly: false, untrustedInput: false },
        { toolName: 'mcp__paboot_memory__session_overview_update' },
      ).decision,
    ).toBe('allow');
    expect(
      evaluateToolPermission(
        { permissionMode: 'auto', readOnly: false, untrustedInput: true },
        { toolName: 'mcp__paboot_memory__session_overview_update' },
      ).decision,
    ).toBe('deny');
  });
});
