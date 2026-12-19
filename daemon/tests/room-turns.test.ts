import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../src/app/context';
import { addToSession, createAgent, createTurn, getLeader, runTask, updateAgent } from '../src/agents/index';
import { AttachmentStore } from '../src/attachments/store';
import { Db } from '../src/db/db';
import { PermissionManager } from '../src/permissions/permissions';
import { registerAgentsRoutes } from '../src/routes/agents';
import { registerRoomRoutes } from '../src/routes/room';
import { registerSessionRoutes } from '../src/routes/sessions';
import { RunNotifier } from '../src/runs/run-notifier';
import { SessionNotifier } from '../src/runs/session-notifier';
import { registerActiveRun, type ManagedRun } from '../src/runtimes/active-runs';
import type { RuntimeDriver, RuntimeDriverRequest } from '../src/runtimes/RuntimeDriver';
import type { RunOutcome } from '../src/runtimes/engine';
import { defaultCapabilities } from '../src/runtimes/types';

/**
 * The room: one input, several agents, one shared timeline.
 *
 * What is being pinned down here is the shape of the contract, not the wording of
 * any single answer:
 *   - a turn acknowledges immediately (202) and the answers arrive on the room
 *     stream, because a turn is a batch and not a barrier;
 *   - every answer lands on one timeline in commit order, labelled with its agent;
 *   - one agent failing does not cancel its siblings.
 */

const tempDirs: string[] = [];
const servers: import('node:http').Server[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/** Minimal structurally valid PNG header carrying exact dimensions. */
function pngBytes(width = 3, height = 2): Buffer {
  const buffer = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  buffer[24] = 8;
  buffer[25] = 6;
  return buffer;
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

interface Harness {
  db: Db;
  ctx: AppContext;
  attachments: AttachmentStore;
  starts: RuntimeDriverRequest[];
  base: string;
  workspaceId: string;
  workspacePath: string;
  /** Reply text the stub driver produces, keyed by runtime id. */
  replies: Map<string, string>;
  failures: Set<string>;
  /** Runtime ids whose detection advertises image input. */
  imageCapable: Set<string>;
  /** Runtime ids whose runs stay pending until the test releases them. */
  holds: Set<string>;
  /** Resolve a held run; the key is the run id. */
  releases: Map<string, () => void>;
  request: (method: string, url: string, body?: unknown) => Promise<Response>;
}

async function startApi(): Promise<Harness> {
  const workspacePath = fs.realpathSync(tempDir('paboot-room-'));
  const db = new Db(':memory:');
  const workspace = db.workspaces.createWorkspace({ name: 'demo', path: workspacePath });

  const attachments = new AttachmentStore(db, tempDir('paboot-room-attachments-'));
  const starts: RuntimeDriverRequest[] = [];
  const replies = new Map<string, string>();
  const failures = new Set<string>();
  const imageCapable = new Set(['claude', 'codex']);
  const holds = new Set<string>();
  const releases = new Map<string, () => void>();

  const makeDriver = (id: string): RuntimeDriver => ({
    id,
    start(req) {
      starts.push(req);
      const fail = failures.has(id);
      // Report a native id like Claude does, then finish. A visible answer is
      // emitted so the task→message attribution path is exercised.
      req.onNativeSessionId(`${id}-s${starts.length}`);
      req.onEvent({ type: 'text_delta', delta: replies.get(id) ?? `${id} 回答` });
      if (holds.has(id)) {
        let settle!: (cancelled: boolean) => void;
        const promise = new Promise<RunOutcome>((resolve) => {
          settle = (cancelled) =>
            resolve(
              cancelled
                ? { status: 'cancelled', exitCode: null, error: 'cancelled by user' }
                : fail
                  ? { status: 'failed', exitCode: 1, error: 'boom' }
                  : { status: 'succeeded', exitCode: 0, error: null },
            );
        });
        // Tests release it successfully with `releases.get(runId)()`; a cancel
        // from the daemon settles it the other way.
        const active: ManagedRun<RunOutcome> = {
          id: req.runId,
          promise,
          cancel: () => settle(true),
        };
        releases.set(req.runId, () => settle(false));
        registerActiveRun(active);
        return active;
      }
      {
        const active: ManagedRun<RunOutcome> = {
          id: req.runId,
          promise: Promise.resolve(
            fail
              ? { status: 'failed' as const, exitCode: 1, error: 'boom' }
              : { status: 'succeeded' as const, exitCode: 0, error: null },
          ),
          cancel: () => {},
        };
        registerActiveRun(active);
        return active;
      }
    },
  });
  const detection = (id: string) => ({
    id,
    name: id,
    bin: id,
    available: true,
    version: 'test',
    authed: true,
    capabilities: { ...defaultCapabilities, imageInput: imageCapable.has(id) },
    models: [],
    error: null,
  });
  const registry = {
    driver: (id: string) => (id === 'claude' || id === 'codex' ? makeDriver(id) : undefined),
    detection,
    detect: async (id: string) => detection(id),
    list: () => [{ id: 'claude' }, { id: 'codex' }],
  };

  const ctx = {
    db,
    attachments,
    registry,
    permissions: new PermissionManager(1000, () => {}),
    notifier: new RunNotifier(),
    sessionNotifier: new SessionNotifier(),
    config: { permissionMode: 'ask', host: '127.0.0.1', port: 1, runIdleTimeoutMs: 0 },
  } as unknown as AppContext;

  const app = express();
  app.use(express.json());
  registerRoomRoutes(app, ctx);
  registerAgentsRoutes(app, ctx);
  registerSessionRoutes(app, ctx);
  const server = app.listen(0);
  servers.push(server);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    db,
    ctx,
    attachments,
    starts,
    base,
    workspaceId: workspace.id,
    workspacePath,
    replies,
    failures,
    imageCapable,
    holds,
    releases,
    request: (method, url, body) =>
      fetch(`${base}${url}`, {
        method,
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
  };
}

/** A session with a leader plus N read-only members. */
function seedRoom(h: Harness, extra: string[]): string {
  const workspace = h.db.workspaces.getWorkspace(h.workspaceId)!;
  const session = h.db.sessions.createSession({
    id: 's1',
    runtime: 'claude',
    workspaceId: h.workspaceId,
    permissionMode: 'ask',
    cwd: h.workspacePath,
  });
  for (const name of extra) {
    const agent = createAgent(h.db, workspace, {
      workspaceId: h.workspaceId,
      name,
      kind: 'runtime',
      runtime: 'codex',
      // Only one writer per room (03-room §5.2); the leader already is one.
      readOnly: true,
    });
    addToSession(h.db, { id: session.id, workspaceId: h.workspaceId }, agent.id);
  }
  return session.id;
}

async function turns(h: Harness, sessionId: string, body: Record<string, unknown>): Promise<Response> {
  return h.request('POST', `/api/sessions/${sessionId}/turns`, body);
}

describe('POST /api/sessions/:id/turns', () => {
  it('acknowledges with 202 and the tasks it started', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, []);

    const response = await turns(h, sessionId, { prompt: '你好' });
    expect(response.status).toBe(202);
    const body = (await response.json()) as {
      turnId: string;
      addressed: { agentId: string; source: string }[];
      tasks: { agentId: string; source: string }[];
    };
    expect(body.tasks).toHaveLength(1);
    expect(body.tasks[0]!.source).toBe('leader_default');
    expect(body.addressed[0]!.agentId).toBe(getLeader(h.db, sessionId)!.id);
  });

  it('starts one task per addressed agent', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, ['审阅']);
    const review = h.db.agents.listSessionAgents(sessionId).find((row) => row.role === 'member')!;

    const response = await turns(h, sessionId, { prompt: '都看看', mentions: [review.agent_id] });
    expect(response.status).toBe(202);
    const body = (await response.json()) as { tasks: { agentId: string }[] };
    expect(body.tasks.map((task) => task.agentId)).toEqual([review.agent_id]);
  });

  it('commits the user message before any task runs', async () => {
    const h = await startApi();
    // Hold the answer open so the window being tested is the real one: the
    // question is on the timeline while the run that answers it is still going.
    h.holds.add('claude');
    const sessionId = seedRoom(h, []);
    await turns(h, sessionId, { prompt: '先说这句' });
    await waitFor(() => h.starts.length === 1);

    const committed = h.db.messages.listCommittedMessages(sessionId);
    expect(committed).toHaveLength(1);
    expect(committed[0]!.role).toBe('user');
    expect(committed[0]!.content).toBe('先说这句');
    expect(committed[0]!.agent_id).toBeNull();

    for (const release of h.releases.values()) release();
  });

  it('admits a workspace agent the user @s, upgrading the session to a room', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, []);
    const workspace = h.db.workspaces.getWorkspace(h.workspaceId)!;
    const recorder = createAgent(h.db, workspace, {
      workspaceId: h.workspaceId,
      name: '记录',
      kind: 'runtime',
      runtime: 'codex',
      readOnly: true,
    });
    expect(h.db.agents.listSessionAgents(sessionId).some((row) => row.agent_id === recorder.id)).toBe(false);
    const hints: Array<{ type: string }> = [];
    h.ctx.sessionNotifier.subscribe(sessionId, (event) => hints.push(event));

    const response = await turns(h, sessionId, { prompt: '记一下', mentions: [recorder.id] });
    expect(response.status).toBe(202);
    await waitFor(() => h.db.turns.listTurns(sessionId, null, 1)[0]!.status !== 'running');

    // The picker is workspace-level: addressing someone outside the room joins
    // them first, then routes the task to them.
    expect(h.db.agents.listSessionAgents(sessionId).some((row) => row.agent_id === recorder.id)).toBe(
      true,
    );
    expect(hints.some((event) => event.type === 'members_changed')).toBe(true);
    const tasks = h.db.turns.listTasksByTurn(h.db.turns.listTurns(sessionId, null, 1)[0]!.id);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.agent_id).toBe(recorder.id);
    expect(tasks[0]!.source).toBe('mention');
  });

  it('admits a second writable agent into the room', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, []);
    const workspace = h.db.workspaces.getWorkspace(h.workspaceId)!;
    const writer = createAgent(h.db, workspace, {
      workspaceId: h.workspaceId,
      name: '另一个写者',
      kind: 'runtime',
      runtime: 'codex',
      readOnly: false,
    });

    const response = await turns(h, sessionId, { prompt: '你来写', mentions: [writer.id] });
    expect(response.status).toBe(202);
    expect(h.db.agents.listSessionAgents(sessionId).some((row) => row.agent_id === writer.id)).toBe(
      true,
    );
  });

  it('admits a peer even when the room already has a local writer', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, []);
    const workspace = h.db.workspaces.getWorkspace(h.workspaceId)!;
    const remote = createAgent(h.db, workspace, {
      workspaceId: h.workspaceId,
      name: '远端',
      kind: 'peer',
      peerId: 'peer-1',
      remoteAgentId: 'agent-1',
    });

    const response = await turns(h, sessionId, { prompt: '你来写', mentions: [remote.id] });
    expect(response.status).toBe(202);
    expect(h.db.agents.listSessionAgents(sessionId).some((row) => row.agent_id === remote.id)).toBe(true);
    const turn = h.db.turns.listTurns(sessionId, null, 1)[0]!;
    // It writes on the other machine, so it never holds this room's write slot.
    expect(h.db.turns.listTasksByTurn(turn.id)[0]!.needs_write).toBe(0);
  });

  it('will not admit past the room capacity, even through @', async () => {
    const h = await startApi();
    // Leader + 7 read-only members = the cap (03-room §A3).
    const sessionId = seedRoom(h, ['a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6']);
    expect(h.db.agents.listSessionAgents(sessionId)).toHaveLength(8);

    const workspace = h.db.workspaces.getWorkspace(h.workspaceId)!;
    const outsider = createAgent(h.db, workspace, {
      workspaceId: h.workspaceId,
      name: '后来者',
      kind: 'runtime',
      runtime: 'codex',
      readOnly: true,
    });

    const response = await turns(h, sessionId, { prompt: '你也来', mentions: [outsider.id] });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe('room_full');
    // Nothing was written: the cap check runs before the user's message lands.
    expect(h.db.agents.listSessionAgents(sessionId)).toHaveLength(8);
    expect(h.db.turns.listTurns(sessionId, null, 10)).toHaveLength(0);
  });

  it('reports a dropped mention by name so the client can explain it', async () => {
    const h = await startApi();
    // Leader + 6 = 7 members, so one more fits and the next one does not.
    const sessionId = seedRoom(h, ['a0', 'a1', 'a2', 'a3', 'a4', 'a5']);
    const workspace = h.db.workspaces.getWorkspace(h.workspaceId)!;

    // A member that is already in the room answers; a disabled one does not, and
    // the turn still succeeds. Both facts come back in the same 202.
    const shipped = createAgent(h.db, workspace, {
      workspaceId: h.workspaceId,
      name: '在位',
      kind: 'runtime',
      runtime: 'codex',
      readOnly: true,
    });
    const off = createAgent(h.db, workspace, {
      workspaceId: h.workspaceId,
      name: '歇业',
      kind: 'runtime',
      runtime: 'codex',
      readOnly: true,
      enabled: false,
    });
    addToSession(h.db, { id: sessionId, workspaceId: h.workspaceId }, shipped.id);

    const response = await turns(h, sessionId, {
      prompt: '你们俩看下',
      mentions: [shipped.id, off.id, 'no-such-agent'],
    });
    expect(response.status).toBe(202);
    const body = (await response.json()) as {
      dropped: { id: string; name: string; reason: string }[];
    };
    await waitFor(() => h.db.turns.listTurns(sessionId, null, 1)[0]!.status !== 'running');

    // The name travels with the drop so a client without the roster can still
    // say who it was; an unknown mention echoes back what the user typed.
    expect(body.dropped).toContainEqual(
      expect.objectContaining({ id: off.id, name: '歇业', reason: 'disabled' }),
    );
    expect(body.dropped).toContainEqual(
      expect.objectContaining({ id: 'no-such-agent', name: 'no-such-agent', reason: 'unknown' }),
    );
  });

  it('refuses a message that addresses nobody usable', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, []);
    const response = await turns(h, sessionId, { prompt: '喂', mentions: ['ag_nope'] });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { code: string }).code).toBe('no_available_agent');
  });

  it('requires a prompt', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, []);
    expect((await turns(h, sessionId, { prompt: '   ' })).status).toBe(400);
  });

  it('rejects more than the addressable mention cap before changing membership', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, []);
    const response = await turns(h, sessionId, {
      prompt: '太多人',
      mentions: Array.from({ length: 9 }, (_, i) => `ag_${i}`),
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { code: string }).code).toBe('too_many_mentions');
    expect(h.db.agents.listSessionAgents(sessionId)).toHaveLength(1);
  });

  it('404s for an unknown session', async () => {
    const h = await startApi();
    expect((await turns(h, 'nope', { prompt: 'hi' })).status).toBe(404);
  });
});

describe('POST /api/sessions/:id/cancel', () => {
  it('cancels queued room tasks that have not acquired a run yet', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, []);
    const leader = getLeader(h.db, sessionId)!;
    h.db.turns.createTurn({
      id: 'turn-manual',
      sessionId,
      prompt: '排队',
      tokenLimit: 0,
      now: Date.now(),
    });
    h.db.turns.createTask({
      id: 'task-manual',
      sessionId,
      turnId: 'turn-manual',
      agentId: leader.id,
      source: 'leader_default',
      prompt: '排队',
      needsWrite: false,
      snapshotSeq: 0,
      now: Date.now(),
    });

    const response = await h.request('POST', `/api/sessions/${sessionId}/cancel`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, cancelled: 1 });
    expect(h.db.turns.getTask('task-manual')!.status).toBe('cancelled');
    expect(h.db.turns.getTurn('turn-manual')!.status).toBe('done');
  });

  it('404s for an unknown session', async () => {
    const h = await startApi();
    expect((await h.request('POST', '/api/sessions/nope/cancel')).status).toBe(404);
  });
});

describe('POST /api/tasks/:id/cancel', () => {
  it('closes a queued task and never runs it later', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, []);
    const leader = getLeader(h.db, sessionId)!;
    h.holds.add('claude');

    // The first turn owns the agent; addressing the same agent again queues the
    // second task behind it.
    const firstBody = (await (await turns(h, sessionId, { prompt: '一' })).json()) as {
      tasks: { id: string }[];
    };
    const secondBody = (await (
      await turns(h, sessionId, { prompt: '二', mentions: [leader.id] })
    ).json()) as { tasks: { id: string }[] };
    const queued = h.db.turns.getTask(secondBody.tasks[0]!.id)!;
    expect(queued.status).toBe('queued');

    const response = await h.request('POST', `/api/tasks/${queued.id}/cancel`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, status: 'cancelled' });
    expect(h.db.turns.getTask(queued.id)!.status).toBe('cancelled');

    // The running sibling is untouched, and the cancelled task must not start
    // once the queue frees up.
    const running = h.db.turns.getTask(firstBody.tasks[0]!.id)!;
    expect(running.status).toBe('running');
    const startsBefore = h.starts.length;
    h.releases.get(running.run_id!)?.();
    await waitFor(() => h.db.turns.getTask(running.id)!.status === 'done');
    expect(h.starts).toHaveLength(startsBefore);
    expect(h.db.turns.getTask(queued.id)!.status).toBe('cancelled');
  });

  it('cancels one running task without stopping its sibling', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, ['审阅']);
    const leader = getLeader(h.db, sessionId)!;
    const review = h.db.agents.listSessionAgents(sessionId).find((row) => row.role === 'member')!;
    h.holds.add('claude');
    h.holds.add('codex');

    const body = (await (
      await turns(h, sessionId, { prompt: '都看看', mentions: [leader.id, review.agent_id] })
    ).json()) as { tasks: { id: string; agentId: string }[] };
    const leaderTask = body.tasks.find((task) => task.agentId === leader.id)!;
    const reviewTask = body.tasks.find((task) => task.agentId === review.agent_id)!;
    await waitFor(() => h.db.turns.getTask(leaderTask.id)!.status === 'running');

    const response = await h.request('POST', `/api/tasks/${reviewTask.id}/cancel`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, status: 'cancelling' });

    await waitFor(() => h.db.turns.getTask(reviewTask.id)!.status === 'cancelled');
    expect(h.db.turns.getTask(leaderTask.id)!.status).toBe('running');

    h.releases.get(h.db.turns.getTask(leaderTask.id)!.run_id!)?.();
    await waitFor(() => h.db.turns.getTask(leaderTask.id)!.status === 'done');
  });

  it('404s for a task that already ended', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, []);
    const body = (await (await turns(h, sessionId, { prompt: '快问快答' })).json()) as {
      tasks: { id: string }[];
    };
    const taskId = body.tasks[0]!.id;
    await waitFor(() => h.db.turns.getTask(taskId)!.status === 'done');

    expect((await h.request('POST', `/api/tasks/${taskId}/cancel`)).status).toBe(404);
    expect((await h.request('POST', '/api/tasks/nope/cancel')).status).toBe(404);
  });
});


describe('room attachments', () => {
  it('shares one turn attachment with every addressed agent and run', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, ['审阅']);
    const review = h.db.agents.listSessionAgents(sessionId).find((row) => row.role === 'member')!;
    const leader = getLeader(h.db, sessionId)!;
    const attachment = await h.attachments.saveImage(pngBytes(), 'image/png');

    const response = await turns(h, sessionId, {
      prompt: '一起看这张图',
      mentions: [leader.id, review.agent_id],
      attachmentIds: [attachment.id],
    });
    expect(response.status).toBe(202);
    const body = (await response.json()) as { turnId: string; tasks: { id: string }[] };
    expect(body.tasks).toHaveLength(2);

    await waitFor(() =>
      h.db.turns.listTasksByTurn(body.turnId).every((task) => task.status === 'done'),
    );

    // One user message, one turn-owned attachment list, and one copy of the
    // image for each agent's own provider conversation.
    expect(h.db.messages.listMessages(sessionId).filter((row) => row.role === 'user')).toHaveLength(1);
    expect(h.db.turns.getTurnAttachmentIds(body.turnId)).toEqual([attachment.id]);
    expect(h.starts).toHaveLength(2);
    for (const start of h.starts) {
      expect(start.attachmentIds).toEqual([attachment.id]);
      expect(start.images?.map((image) => image.id)).toEqual([attachment.id]);
    }
    for (const task of h.db.turns.listTasksByTurn(body.turnId)) {
      expect(h.db.runs.getRun(task.run_id!)!.attachment_ids).toBe(JSON.stringify([attachment.id]));
    }
    expect(h.attachments.get(attachment.id)?.sessionId).toBe(sessionId);
  });

  it('gives a summoned agent the same turn attachments', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, ['审阅']);
    const attachment = await h.attachments.saveImage(pngBytes(), 'image/png');
    h.replies.set('claude', '结论在下面\n@审阅 你看一下这张图');

    await turns(h, sessionId, {
      prompt: '先由主答看',
      attachmentIds: [attachment.id],
    });
    await waitFor(() => h.db.turns.listTurns(sessionId, null, 1)[0]!.status !== 'running');

    const tasks = h.db.turns.listTasksByTurn(h.db.turns.listTurns(sessionId, null, 1)[0]!.id);
    expect(tasks.map((task) => task.source).sort()).toEqual(['leader_default', 'summon']);
    expect(h.starts).toHaveLength(2);
    for (const start of h.starts) {
      expect(start.attachmentIds).toEqual([attachment.id]);
    }
  });

  it('rejects an attachment owned by another session before writing the turn', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, []);
    const attachment = await h.attachments.saveImage(pngBytes(), 'image/png');
    h.attachments.bind(attachment.id, { sessionId: 'someone-else' });

    const response = await turns(h, sessionId, {
      prompt: '不该写进去',
      attachmentIds: [attachment.id],
    });
    expect(response.status).toBe(403);
    expect(((await response.json()) as { code: string }).code).toBe('attachment_forbidden');
    expect(h.db.turns.listTurns(sessionId, null, 10)).toHaveLength(0);
    expect(h.db.messages.listMessages(sessionId)).toHaveLength(0);
  });

  it('refuses the whole turn when an addressed agent cannot receive images', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, ['审阅']);
    const review = h.db.agents.listSessionAgents(sessionId).find((row) => row.role === 'member')!;
    const attachment = await h.attachments.saveImage(pngBytes(), 'image/png');
    h.imageCapable.delete('codex');

    const response = await turns(h, sessionId, {
      prompt: '你俩都看',
      mentions: [review.agent_id],
      attachmentIds: [attachment.id],
    });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string; error: string };
    expect(body.code).toBe('attachments_unsupported_agent');
    expect(body.error).toContain('审阅');
    expect(h.db.turns.listTurns(sessionId, null, 10)).toHaveLength(0);
    expect(h.db.messages.listMessages(sessionId)).toHaveLength(0);
    expect(h.starts).toHaveLength(0);
  });

  it('validates attachment ids before creating a turn', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, []);

    expect(
      (await turns(h, sessionId, { prompt: '重复', attachmentIds: ['a', 'a'] })).status,
    ).toBe(400);
    expect(
      (await turns(h, sessionId, { prompt: '太多', attachmentIds: Array.from({ length: 9 }, (_, i) => `a${i}`) }))
        .status,
    ).toBe(400);
    expect((await turns(h, sessionId, { prompt: '没有', attachmentIds: ['missing'] })).status).toBe(404);
    expect(h.db.turns.listTurns(sessionId, null, 10)).toHaveLength(0);
  });
});

describe('summon parsing', () => {
  it('ignores an @ that only appears in prose', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, ['审阅']);
    h.replies.set('claude', '我建议以后可以用 @审阅 来复核这类改动。');

    await turns(h, sessionId, { prompt: '随便说说' });
    await waitFor(() => h.db.turns.listTurns(sessionId, null, 1)[0]!.status !== 'running');

    const tasks = h.db.turns.listTasksByTurn(h.db.turns.listTurns(sessionId, null, 1)[0]!.id);
    expect(tasks).toHaveLength(1);
    expect(tasks.some((task) => task.source === 'summon')).toBe(false);
  });
});

describe('turn idempotency', () => {
  it('re-attaches a retried commandId instead of asking twice', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, []);

    const first = await turns(h, sessionId, { prompt: '一次', commandId: 'cmd-1' });
    expect(first.status).toBe(202);
    const firstBody = (await first.json()) as { turnId: string };
    // The runner is fire-and-forget; let the first attempt actually start.
    await waitFor(() => h.db.turns.listTurns(sessionId, null, 1)[0]!.status !== 'running');
    const startsAfterFirst = h.starts.length;

    const second = await turns(h, sessionId, { prompt: '一次', commandId: 'cmd-1' });
    expect(second.status).toBe(202);
    expect(((await second.json()) as { turnId: string }).turnId).toBe(firstBody.turnId);

    expect(h.db.turns.listTurns(sessionId, null, 10)).toHaveLength(1);
    expect(h.db.messages.listMessages(sessionId).filter((row) => row.role === 'user')).toHaveLength(1);
    // The retry must not start the same tasks a second time.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(h.starts.length).toBe(startsAfterFirst);
  });

  it('refuses a commandId that another session already used, before writing', async () => {
    const h = await startApi();
    const first = seedRoom(h, []);
    const other = h.db.sessions.createSession({
      id: 's2',
      runtime: 'claude',
      workspaceId: h.workspaceId,
      permissionMode: 'ask',
      cwd: h.workspacePath,
    });

    expect((await turns(h, first, { prompt: 'a', commandId: 'shared' })).status).toBe(202);
    const second = await turns(h, other.id, { prompt: 'b', commandId: 'shared' });
    expect(second.status).toBe(409);
    expect(((await second.json()) as { code: string }).code).toBe('command_id_conflict');

    // Nothing was written for the refused session: no orphan question, no turn.
    expect(h.db.turns.listTurns(other.id, null, 10)).toHaveLength(0);
    expect(h.db.messages.listMessages(other.id)).toHaveLength(0);
  });
});

describe('a turn is a batch, not a barrier', () => {
  it('gives every task the same snapshot so siblings cannot see each other', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, ['审阅']);
    const review = h.db.agents.listSessionAgents(sessionId).find((row) => row.role === 'member')!;
    const leader = getLeader(h.db, sessionId)!;

    await turns(h, sessionId, { prompt: '都上', mentions: [leader.id, review.agent_id] });

    const tasks = h.db.turns.listTasksByTurn(h.db.turns.listTurns(sessionId, null, 1)[0]!.id);
    expect(tasks).toHaveLength(2);
    // Same frozen position for both: neither can observe the other's answer.
    expect(new Set(tasks.map((task) => task.snapshot_seq)).size).toBe(1);
  });

  it('commits every answer onto one timeline, labelled by agent', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, ['审阅']);
    const review = h.db.agents.listSessionAgents(sessionId).find((row) => row.role === 'member')!;
    const leader = getLeader(h.db, sessionId)!;

    await turns(h, sessionId, { prompt: '都上', mentions: [leader.id, review.agent_id] });
    // The runner is fire-and-forget; wait for the turn to settle.
    await waitFor(() => h.db.turns.listTasksByTurn(h.db.turns.listTurns(sessionId, null, 1)[0]!.id)
      .every((task) => task.status !== 'queued' && task.status !== 'running'));

    const tasks = h.db.turns.listTasksByTurn(h.db.turns.listTurns(sessionId, null, 1)[0]!.id);
    expect(tasks.every((task) => task.status === 'done')).toBe(true);
    // Each task has its own conversation handle.
    const threads = h.db.agents.listAgentThreads(sessionId);
    expect(threads.length).toBeGreaterThanOrEqual(2);
    expect(new Set(threads.map((thread) => thread.agent_id)).size).toBe(threads.length);

    // Exactly one user row (the turn committed it; the task runs must not add
    // one each), and each answer belongs to the agent that produced it.
    const messages = h.db.messages.listMessages(sessionId);
    expect(messages.filter((message) => message.role === 'user')).toHaveLength(1);
    const answers = messages.filter((message) => message.role === 'assistant');
    expect(answers).toHaveLength(2);
    expect(new Set(answers.map((message) => message.agent_id))).toEqual(
      new Set(tasks.map((task) => task.agent_id)),
    );
    for (const answer of answers) {
      expect(answer.committed_seq).not.toBeNull();
      expect(answer.task_id).not.toBeNull();
    }

    // Clients draw the user question once per turn, so every task run must
    // carry the turn id it belongs to.
    const turnId = h.db.turns.listTurns(sessionId, null, 1)[0]!.id;
    for (const task of tasks) {
      expect(task.run_id).toBeTruthy();
      expect(h.db.runs.getRun(task.run_id!)!.turn_id).toBe(turnId);
    }
  });

  it('uses the agent\'s model parameters on its room run', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, []);
    const workspace = h.db.workspaces.getWorkspace(h.workspaceId)!;
    const tuned = createAgent(h.db, workspace, {
      workspaceId: h.workspaceId,
      name: '深思',
      kind: 'runtime',
      runtime: 'codex',
      readOnly: true,
      modelParameters: { reasoningEffort: 'high' },
    });

    await turns(h, sessionId, { prompt: '仔细想', mentions: [tuned.id] });
    await waitFor(() => h.db.turns.listTurns(sessionId, null, 1)[0]!.status !== 'running');

    expect(h.starts.at(-1)!.modelParameters).toEqual({ reasoningEffort: 'high' });
  });

  it('stores each run event once, not once per stream', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, []);
    await turns(h, sessionId, { prompt: '一次' });
    await waitFor(() => h.db.turns.listTurns(sessionId, null, 1)[0]!.status !== 'running');

    const [task] = h.db.turns.listTasksByTurn(h.db.turns.listTurns(sessionId, null, 1)[0]!.id);
    expect(task!.run_id).toBeTruthy();
    const events = h.db.runs.listEvents(task!.run_id!);
    expect(events.length).toBeGreaterThan(0);
    // (run_id, seq) must be unique: the room path tags the per-run row rather
    // than inserting a second copy of every frame.
    expect(new Set(events.map((event) => event.seq)).size).toBe(events.length);
    expect(events.every((event) => event.session_id === sessionId)).toBe(true);
    expect(events.every((event) => event.room_seq !== null)).toBe(true);
  });

  it('publishes a failed task when its driver never starts', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, []);
    const workspace = h.db.workspaces.getWorkspace(h.workspaceId)!;
    const missing = createAgent(h.db, workspace, {
      workspaceId: h.workspaceId,
      name: '失踪运行时',
      kind: 'runtime',
      runtime: 'missing-runtime',
      readOnly: true,
    });
    addToSession(h.db, { id: sessionId, workspaceId: h.workspaceId }, missing.id);

    const response = await turns(h, sessionId, {
      prompt: '启动一下',
      mentions: [missing.id],
    });
    expect(response.status).toBe(202);
    const body = (await response.json()) as { turnId: string };
    await waitFor(() => h.db.turns.listTurns(sessionId, null, 1)[0]!.status !== 'running');

    const [task] = h.db.turns.listTasksByTurn(body.turnId);
    expect(task!.status).toBe('failed');
    expect(task!.run_id).toBeTruthy();
    expect(h.db.runs.getRun(task!.run_id!)!.status).toBe('failed');
    const events = h.db.runs.listRoomEvents(sessionId);
    expect(events.some((event) => {
      const payload = JSON.parse(event.payload) as { type?: string; code?: string };
      return payload.type === 'error' && payload.code === 'task_failed';
    })).toBe(true);
  });

  it('does not cancel siblings when one agent fails', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, ['审阅']);
    const review = h.db.agents.listSessionAgents(sessionId).find((row) => row.role === 'member')!;
    const leader = getLeader(h.db, sessionId)!;
    // The member runs on codex; make that one fail.
    h.failures.add('codex');

    await turns(h, sessionId, { prompt: '都上', mentions: [leader.id, review.agent_id] });
    await waitFor(() => h.db.turns.listTasksByTurn(h.db.turns.listTurns(sessionId, null, 1)[0]!.id)
      .every((task) => task.status !== 'queued' && task.status !== 'running'));

    const tasks = h.db.turns.listTasksByTurn(h.db.turns.listTurns(sessionId, null, 1)[0]!.id);
    const byAgent = new Map(tasks.map((task) => [task.agent_id, task.status]));
    expect(byAgent.get(leader.id)).toBe('done');
    expect(byAgent.get(review.agent_id)).toBe('failed');
  });

  it('closes the turn once its tasks settle', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, []);
    await turns(h, sessionId, { prompt: '一个任务' });
    await waitFor(() => h.db.turns.listTurns(sessionId, null, 1)[0]!.status !== 'running');
    expect(h.db.turns.listTurns(sessionId, null, 1)[0]!.status).toBe('done');
  });
});

describe('multiple writable agents and writer serialization', () => {
  it('allows adding a second writable member and switching an existing member to writable', async () => {
    const h = await startApi();
    const workspace = h.db.workspaces.getWorkspace(h.workspaceId)!;
    const sessionId = seedRoom(h, ['审阅']);
    const review = h.db.agents.listSessionAgents(sessionId).find((row) => row.role === 'member')!;
    const writer = createAgent(h.db, workspace, {
      workspaceId: h.workspaceId,
      name: '另一个写者',
      kind: 'runtime',
      runtime: 'codex',
      readOnly: false,
    });

    const response = await h.request('POST', `/api/sessions/${sessionId}/agents`, {
      agentId: writer.id,
    });
    expect(response.status).toBe(204);

    updateAgent(h.db, workspace, review.agent_id, { readOnly: false });
    expect(h.db.agents.getAgent(review.agent_id)!.read_only).toBe(0);
  });

  it('runs multiple writable local bots concurrently in the same room without blocking each other', async () => {
    const h = await startApi();
    const workspace = h.db.workspaces.getWorkspace(h.workspaceId)!;
    const sessionId = seedRoom(h, []);
    const leader = getLeader(h.db, sessionId)!;
    const secondWriter = createAgent(h.db, workspace, {
      workspaceId: h.workspaceId,
      name: '修复者',
      kind: 'runtime',
      runtime: 'codex',
      readOnly: false,
    });

    // Hold the leader (claude, writable) and verify the second writable bot
    // (codex) still starts and completes immediately in parallel.
    h.holds.add('claude');
    const res = await turns(h, sessionId, {
      prompt: '一起看看',
      mentions: [leader.id, secondWriter.id],
    });
    expect(res.status).toBe(202);

    try {
      await waitFor(() => h.starts.length === 2 && h.releases.size === 1);
      const secondWriterTask = h.db.turns
        .listTasksByTurn(h.db.turns.listTurns(sessionId, null, 1)[0]!.id)
        .find((t) => t.agent_id === secondWriter.id)!;
      expect(secondWriterTask.status).toBe('done');
    } finally {
      for (const release of h.releases.values()) release();
    }

    await waitFor(() => h.db.turns.listTurns(sessionId, null, 1)[0]!.status === 'done');
  });
});

describe('room projection into a task prompt', () => {
  it('shows what was committed before the snapshot, minus the agent itself', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, ['审阅']);
    const review = h.db.agents.listSessionAgents(sessionId).find((row) => row.role === 'member')!;
    const leader = getLeader(h.db, sessionId)!;

    // One batch: same snapshot, so neither sibling can see the other.
    await turns(h, sessionId, { prompt: '都上', mentions: [leader.id, review.agent_id] });
    await waitFor(() => h.db.turns.listTurns(sessionId, null, 1)[0]!.status !== 'running');
    expect(h.starts.every((start) => !start.prompt.includes('<room-context'))).toBe(true);

    // Addressed alone, the member sees the user and the leader — not itself.
    await turns(h, sessionId, { prompt: '审阅再看看', mentions: [review.agent_id] });
    await waitFor(() => h.db.turns.listTurns(sessionId, null, 1)[0]!.status !== 'running');

    const prompt = h.starts.at(-1)!.prompt;
    expect(prompt).toContain('<room-context');
    expect(prompt).toContain('[用户] 都上');
    expect(prompt).toContain('[默认] claude 回答');
    expect(prompt).not.toContain('[审阅] codex 回答');
    // The current question is the prompt itself, not a second copy in the block.
    expect(prompt.split('审阅再看看')).toHaveLength(2);

    // Its room cursor advanced to the point it was shown.
    const turn = h.db.turns.listTurns(sessionId, null, 1)[0]!;
    const [task] = h.db.turns.listTasksByTurn(turn.id);
    expect(h.db.agents.getAgentThread(sessionId, review.agent_id)!.last_seen_seq).toBe(
      task!.snapshot_seq,
    );

    // The leader's next turn sees the reviewer and not its own earlier answer.
    await turns(h, sessionId, { prompt: '默认怎么看', mentions: [leader.id] });
    await waitFor(() => h.db.turns.listTurns(sessionId, null, 1)[0]!.status !== 'running');
    const leaderPrompt = h.starts.at(-1)!.prompt;
    expect(leaderPrompt).toContain('[审阅] codex 回答');
    expect(leaderPrompt).not.toContain('[默认] claude 回答');
  });
});

describe('leader summon', () => {
  it('turns the leader’s @ into a supplement task that can see the main answer', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, ['审阅']);
    const review = h.db.agents.listSessionAgents(sessionId).find((row) => row.role === 'member')!;
    const leader = getLeader(h.db, sessionId)!;
    h.replies.set('claude', '我怀疑是连接池太小。\n@审阅 补充一下');

    await turns(h, sessionId, { prompt: '并发有问题吗' });
    await waitFor(() => h.db.turns.listTurns(sessionId, null, 1)[0]!.status !== 'running');

    const turn = h.db.turns.listTurns(sessionId, null, 1)[0]!;
    const tasks = h.db.turns.listTasksByTurn(turn.id);
    const main = tasks.find((task) => task.agent_id === leader.id)!;
    const summon = tasks.find((task) => task.agent_id === review.agent_id)!;

    expect(tasks).toHaveLength(2);
    expect(main.source).toBe('leader_default');
    expect(summon.source).toBe('summon');
    expect(summon.parent_task_id).toBe(main.id);
    // I25: the supplement was created after the main answer committed.
    const mainMessage = h.db.messages.listMessages(sessionId).find((m) => m.id === main.message_id)!;
    expect(summon.snapshot_seq!).toBeGreaterThanOrEqual(mainMessage.committed_seq!);

    const start = h.starts.at(-1)!;
    // The leader's answer is in the room projection exactly once; the task
    // prompt is only the instruction to supplement it.
    expect(start.prompt.match(/我怀疑是连接池太小/g)).toHaveLength(1);
    expect(start.prompt).toContain('[默认] 我怀疑是连接池太小');
    expect(summon.prompt).not.toContain('我怀疑是连接池太小');
    expect(turn.status).toBe('done');
  });

  it('lets the leader summon an online peer member', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, []);
    const workspace = h.db.workspaces.getWorkspace(h.workspaceId)!;
    const leader = getLeader(h.db, sessionId)!;

    h.db.peers.upsertPeer({
      id: 'peer_test',
      direction: 'out',
      server_id: 'server_test',
      remote_agent_id: 'remote-agent',
      label: '远端',
      base_url: 'http://127.0.0.1:1',
      fingerprint: null,
      token_cipher: 'test-token',
      last_seen_at: Date.now(),
      created_at: Date.now(),
    });
    const peer = createAgent(h.db, workspace, {
      workspaceId: h.workspaceId,
      name: '远端助手',
      kind: 'peer',
      peerId: 'peer_test',
      remoteAgentId: 'remote-agent',
      readOnly: true,
    });
    addToSession(h.db, { id: sessionId, workspaceId: h.workspaceId }, peer.id);

    const session = h.db.sessions.getSession(sessionId)!;
    const created = createTurn(h.db, {
      session,
      workspace,
      prompt: '看看这个问题',
      mentionIds: [],
    });
    const leaderTask = created.tasks.find((task) => task.agent_id === leader.id)!;
    expect(leaderTask.source).toBe('leader_default');

    h.replies.set('claude', `我先给结论。\n@${peer.name} 补充一下`);
    let peerCalls = 0;
    const deps: Parameters<typeof runTask>[1] = {
      publish() {},
      runPeerTask(_ctx, input) {
        peerCalls += 1;
        expect(input.task.source).toBe('summon');
        return {
          runId: 'peer-run-1',
          done: Promise.resolve({
            status: 'succeeded' as const,
            exitCode: 0,
            error: null,
            replyText: `@${leader.name} 远端补充完成`,
          }),
        };
      },
    };

    await runTask(h.ctx, deps, { session, workspace, task: leaderTask });
    await waitFor(() => peerCalls === 1);

    const summon = h.db
      .turns.listTasksByTurn(created.turn.id)
      .find((task) => task.agent_id === peer.id)!;
    expect(summon.source).toBe('summon');
    expect(summon.parent_task_id).toBe(leaderTask.id);
    // A peer writes on its own machine; it must not take this room's write slot.
    expect(summon.needs_write).toBe(0);
    await waitFor(() => h.db.turns.getTask(summon.id)?.status === 'done');

    // The summoned peer may reply to the leader once; that reply is a local
    // leader run and cannot start another remote run.
    await waitFor(() =>
      h.db.turns.listTasksByTurn(created.turn.id).some((task) => task.source === 'reply'),
    );
    const reply = h.db
      .turns.listTasksByTurn(created.turn.id)
      .find((task) => task.source === 'reply')!;
    expect(reply.agent_id).toBe(leader.id);
    expect(reply.parent_task_id).toBe(summon.id);
    await waitFor(() => h.db.turns.getTask(reply.id)?.status === 'done');
    expect(h.starts.filter((start) => start.agent?.id === peer.id)).toHaveLength(0);
  });

  it('lets a summoned member hand off to one unspoken member (depth 2)', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, ['甲', '乙']);
    const leader = getLeader(h.db, sessionId)!;
    const byName = new Map(
      h.db
        .agents.listSessionAgents(sessionId)
        .map((row) => [h.db.agents.getAgent(row.agent_id)!.name, row.agent_id] as const),
    );
    h.replies.set('claude', '先给结论。\n@甲 补充');
    h.replies.set('codex', '@乙 也看一下');

    await turns(h, sessionId, { prompt: '一起判断' });
    await waitFor(() => h.db.turns.listTurns(sessionId, null, 1)[0]!.status !== 'running');

    const turn = h.db.turns.listTurns(sessionId, null, 1)[0]!;
    const tasks = h.db.turns.listTasksByTurn(turn.id);
    expect(tasks.map((task) => task.source).sort()).toEqual([
      'leader_default',
      'summon',
      'summon',
    ]);
    const main = tasks.find((task) => task.source === 'leader_default')!;
    const first = tasks.find(
      (task) => task.source === 'summon' && task.parent_task_id === main.id,
    )!;
    const second = tasks.find((task) => task.source === 'summon' && task.id !== first.id)!;
    expect(first.agent_id).toBe(byName.get('甲'));
    expect(second.agent_id).toBe(byName.get('乙'));
    expect(second.parent_task_id).toBe(first.id);
    // 乙's own @乙 line is depth 3 and must not create anything else.
    expect(h.db.turns.getTask(second.id)?.status).not.toBe('failed');
  });

  it('caps every task created in one turn at eight', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, ['A', 'B', 'C', 'D', 'E', 'F']);
    const leader = getLeader(h.db, sessionId)!;
    // Leader summons three; each summoned member replies AND hands off to one
    // of D/E/F. That is 10 potential tasks, so the 8-task cap must bite.
    h.replies.set('claude', '先看结论。\n@A @B @C 各自补充');
    h.replies.set('codex', `@${leader.name} 收到\n@D\n@E\n@F`);

    await turns(h, sessionId, { prompt: '一起看' });
    await waitFor(() => h.db.turns.listTurns(sessionId, null, 1)[0]!.status !== 'running');
    await waitFor(() => {
      const running = h.db
        .turns.listTasksByTurn(h.db.turns.listTurns(sessionId, null, 1)[0]!.id)
        .some((task) => task.status === 'running' || task.status === 'queued');
      return !running;
    });

    const tasks = h.db.turns.listTasksByTurn(h.db.turns.listTurns(sessionId, null, 1)[0]!.id);
    expect(tasks).toHaveLength(8);
    expect(tasks.filter((task) => task.status === 'queued')).toHaveLength(0);
  });

  it('lets a summoned agent reply to the leader exactly once', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, ['审阅']);
    const review = h.db.agents.listSessionAgents(sessionId).find((row) => row.role === 'member')!;
    const leader = getLeader(h.db, sessionId)!;
    h.replies.set('claude', '我先给出主结论。\n@审阅 请你补充');
    h.replies.set('codex', `@${leader.name} 我的补充结论是 X`);

    const response = await turns(h, sessionId, { prompt: '一起判断一下' });
    expect(response.status).toBe(202);
    await waitFor(() => h.db.turns.listTurns(sessionId, null, 1)[0]!.status !== 'running');

    const tasks = h.db.turns.listTasksByTurn(h.db.turns.listTurns(sessionId, null, 1)[0]!.id);
    expect(tasks.map((task) => task.source).sort()).toEqual([
      'leader_default',
      'reply',
      'summon',
    ]);
    const summon = tasks.find((task) => task.source === 'summon')!;
    const reply = tasks.find((task) => task.source === 'reply')!;
    expect(reply.agent_id).toBe(leader.id);
    expect(reply.parent_task_id).toBe(summon.id);
    // The leader's reply task itself contains @审阅, but source=reply is a
    // terminal edge and must not spawn a fourth task.
    expect(tasks).toHaveLength(3);
  });

  it('does not let an explicitly addressed member summon back', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, ['审阅']);
    const review = h.db.agents.listSessionAgents(sessionId).find((row) => row.role === 'member')!;
    h.replies.set('codex', '好的。@默认 你也看看');

    await turns(h, sessionId, { prompt: '审阅看下', mentions: [review.agent_id] });
    await waitFor(() => h.db.turns.listTurns(sessionId, null, 1)[0]!.status !== 'running');

    const tasks = h.db.turns.listTasksByTurn(h.db.turns.listTurns(sessionId, null, 1)[0]!.id);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.source).toBe('mention');
  });

  it('caps at three, drops duplicates and never picks the leader itself', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, ['审阅', '记录', '性能', '安全']);
    const leader = getLeader(h.db, sessionId)!;
    h.replies.set('claude', '@审阅 @审阅 @记录 @性能 @安全 @默认 大家都看看');

    await turns(h, sessionId, { prompt: '都看看' });
    await waitFor(() => h.db.turns.listTurns(sessionId, null, 1)[0]!.status !== 'running');

    const summons = h.db
      .turns.listTasksByTurn(h.db.turns.listTurns(sessionId, null, 1)[0]!.id)
      .filter((task) => task.source === 'summon');
    expect(summons.map((task) => h.db.agents.getAgent(task.agent_id)!.name)).toEqual([
      '审阅',
      '记录',
      '性能',
    ]);
    expect(summons.some((task) => task.agent_id === leader.id)).toBe(false);
  });
});

describe('room stream', () => {
  it('carries frames for every task with a single session cursor', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, ['审阅']);
    const review = h.db.agents.listSessionAgents(sessionId).find((row) => row.role === 'member')!;
    const leader = getLeader(h.db, sessionId)!;

    const controller = new AbortController();
    const frames: { roomSeq: number; agentId: string | null }[] = [];
    const streamPromise = readRoomStream(h, sessionId, controller.signal, (frame) => frames.push(frame));

    await turns(h, sessionId, { prompt: '都上', mentions: [leader.id, review.agent_id] });
    await waitFor(() => {
      const agentIds = new Set(frames.map((frame) => frame.agentId).filter(Boolean));
      const settled = h.db.turns.listTasksByTurn(h.db.turns.listTurns(sessionId, null, 1)[0]!.id)
        .every((task) => task.status === 'done' || task.status === 'failed');
      return agentIds.size === 2 && settled;
    });
    controller.abort();
    await streamPromise;

    // Frames from both agents arrived on one connection...
    const agentIds = new Set(frames.map((frame) => frame.agentId).filter(Boolean));
    expect(agentIds.size).toBe(2);
    // ...and the cursor is strictly increasing, which is what makes resume work.
    const seqs = frames.map((frame) => frame.roomSeq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
  });

  it('replays from a cursor so a reconnecting client misses nothing', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, []);
    await turns(h, sessionId, { prompt: '第一句' });
    await waitFor(() => h.db.turns.listTurns(sessionId, null, 1)[0]!.status !== 'running');

    const controller = new AbortController();
    const frames: { roomSeq: number }[] = [];
    const streamPromise = readRoomStream(h, sessionId, controller.signal, (frame) => frames.push(frame), 0);
    await waitFor(() => frames.length > 0);
    controller.abort();
    await streamPromise;

    // Replay starts at 1 and never repeats a position.
    expect(frames[0]!.roomSeq).toBe(1);
    const seqs = frames.map((frame) => frame.roomSeq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  });

  it('broadcasts the committed user message before its run frames', async () => {
    const h = await startApi();
    const sessionId = seedRoom(h, []);
    const controller = new AbortController();
    const frames: Array<{
      roomSeq: number;
      agentId: string | null;
      event: { type: string; [key: string]: unknown };
    }> = [];
    const streamPromise = readRoomStream(
      h,
      sessionId,
      controller.signal,
      (frame) => frames.push(frame),
    );

    await turns(h, sessionId, {
      prompt: '另一端发出的问题',
      commandId: 'command-user-message',
    });
    await waitFor(() =>
      frames.some((frame) => frame.event.type === 'user_message') &&
      h.db.turns.listTurns(sessionId, null, 1)[0]?.status !== 'running',
    );
    controller.abort();
    await streamPromise;

    const user = frames.find((frame) => frame.event.type === 'user_message');
    expect(user).toMatchObject({
      agentId: null,
      event: {
        text: '另一端发出的问题',
        commandId: 'command-user-message',
      },
    });
    expect(user!.roomSeq).toBeLessThan(
      frames.find((frame) => frame.agentId !== null)!.roomSeq,
    );
    const saved = h.db.messages
      .listMessages(sessionId)
      .find((message) => message.content === '另一端发出的问题');
    expect(saved?.turn_id).toBe(user!.event.turnId);
  });

  it('404s for an unknown session', async () => {
    const h = await startApi();
    expect((await h.request('GET', '/api/sessions/nope/stream')).status).toBe(404);
  });
});

async function readRoomStream(
  h: Harness,
  sessionId: string,
  signal: AbortSignal,
  onFrame: (frame: {
    roomSeq: number;
    agentId: string | null;
    event: { type: string; [key: string]: unknown };
  }) => void,
  after?: number,
): Promise<void> {
  const url = new URL(`${h.base}/api/sessions/${sessionId}/stream`);
  if (after !== undefined) url.searchParams.set('after', String(after));
  const response = await fetch(url, { signal });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index = buffer.indexOf('\n\n');
      while (index >= 0) {
        const chunk = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        for (const line of chunk.split('\n')) {
          if (!line.startsWith('data:')) continue;
          try {
            onFrame(JSON.parse(line.slice(5).trim()));
          } catch {
            // Not every `data:` line is a frame we care about in this test.
          }
        }
        index = buffer.indexOf('\n\n');
      }
    }
  } catch {
    // aborted
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('timed out waiting for condition');
}

describe('direct chat with a chosen assistant', () => {
  it('creates the session with that assistant as leader', async () => {
    const h = await startApi();
    const workspace = h.db.workspaces.getWorkspace(h.workspaceId)!;
    const agent = createAgent(h.db, workspace, {
      workspaceId: h.workspaceId,
      name: '审阅',
      kind: 'runtime',
      runtime: 'claude',
    });

    const res = await h.request('POST', '/api/sessions', {
      workspaceId: h.workspaceId,
      agentId: agent.id,
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { session: { id: string; runtime: string } };
    expect(body.session.runtime).toBe('claude');
    expect(getLeader(h.db, body.session.id)?.id).toBe(agent.id);
    // The implicit stand-in leader is removed, not kept as an extra member.
    expect(h.db.agents.listSessionAgents(body.session.id)).toHaveLength(1);
  });

  it('allows a remote assistant to lead its own 1:1 chat', async () => {
    const h = await startApi();
    const workspace = h.db.workspaces.getWorkspace(h.workspaceId)!;
    const remote = createAgent(h.db, workspace, {
      workspaceId: h.workspaceId,
      name: '远端',
      kind: 'peer',
      peerId: 'connection-1',
      remoteAgentId: 'agent-1',
    });

    const res = await h.request('POST', '/api/sessions', {
      workspaceId: h.workspaceId,
      agentId: remote.id,
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { session: { id: string; runtime: string } };
    expect(body.session.runtime).toBe('peer');
    expect(getLeader(h.db, body.session.id)?.id).toBe(remote.id);
  });
});

describe('POST /api/sessions with a first prompt', () => {
  it('creates the session and starts its first turn in one request', async () => {
    const h = await startApi();
    const workspace = h.db.workspaces.getWorkspace(h.workspaceId)!;
    const agent = createAgent(h.db, workspace, {
      workspaceId: h.workspaceId,
      name: '审稿',
      kind: 'runtime',
      runtime: 'claude',
    });

    const res = await h.request('POST', '/api/sessions', {
      workspaceId: h.workspaceId,
      agentId: agent.id,
      prompt: '第一句',
      commandId: 'first-1',
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      session: { id: string };
      turn: { turnId: string; tasks: { agentId: string }[] };
    };
    expect(body.turn.tasks).toHaveLength(1);
    expect(body.turn.tasks[0]!.agentId).toBe(agent.id);
    // Same commit-then-run behavior as POST /turns.
    expect(
      h.db.messages.listMessages(body.session.id).filter((message) => message.role === 'user'),
    ).toHaveLength(1);
    await waitFor(() => h.starts.length === 1);
    expect(h.db.turns.listTurns(body.session.id, null, 1)[0]!.id).toBe(body.turn.turnId);
  });

  it('drops the created session when the first turn is rejected', async () => {
    const h = await startApi();
    const before = h.db.sessions.listAllSessions(h.workspaceId).length;

    const res = await h.request('POST', '/api/sessions', {
      workspaceId: h.workspaceId,
      runtime: 'claude',
      prompt: '带个坏附件',
      attachmentIds: ['missing'],
    });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { code: string }).code).toBe('attachment_not_found');
    // A rejected first turn must not leave an empty session for the client.
    expect(h.db.sessions.listAllSessions(h.workspaceId)).toHaveLength(before);
    expect(h.starts).toHaveLength(0);
  });

  it('creates only when no prompt is sent', async () => {
    const h = await startApi();
    const res = await h.request('POST', '/api/sessions', {
      workspaceId: h.workspaceId,
      runtime: 'claude',
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { turn?: unknown };
    expect(body.turn).toBeUndefined();
    expect(h.starts).toHaveLength(0);
  });

  it('carries a first-turn attachment through creation', async () => {
    const h = await startApi();
    const workspace = h.db.workspaces.getWorkspace(h.workspaceId)!;
    const agent = createAgent(h.db, workspace, {
      workspaceId: h.workspaceId,
      name: '看图',
      kind: 'runtime',
      runtime: 'claude',
    });
    const attachment = await h.attachments.saveImage(pngBytes(), 'image/png');

    const res = await h.request('POST', '/api/sessions', {
      workspaceId: h.workspaceId,
      agentId: agent.id,
      prompt: '看图',
      attachmentIds: [attachment.id],
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { session: { id: string }; turn: { turnId: string } };
    await waitFor(() => h.starts.length === 1);
    // The upload is owned by the newly created session, same as POST /turns.
    expect(h.attachments.get(attachment.id)?.sessionId).toBe(body.session.id);
    expect(h.starts[0]!.attachmentIds).toEqual([attachment.id]);
    expect(h.db.turns.listTurns(body.session.id, null, 1)[0]!.id).toBe(body.turn.turnId);
  });

  it('rolls back when the first turn image is unsupported', async () => {
    const h = await startApi();
    const workspace = h.db.workspaces.getWorkspace(h.workspaceId)!;
    const agent = createAgent(h.db, workspace, {
      workspaceId: h.workspaceId,
      name: '无图',
      kind: 'runtime',
      runtime: 'codex',
    });
    h.imageCapable.delete('codex');
    const attachment = await h.attachments.saveImage(pngBytes(), 'image/png');
    const before = h.db.sessions.listAllSessions(h.workspaceId).length;

    const res = await h.request('POST', '/api/sessions', {
      workspaceId: h.workspaceId,
      agentId: agent.id,
      prompt: '看图',
      attachmentIds: [attachment.id],
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe('attachments_unsupported_agent');
    expect(h.db.sessions.listAllSessions(h.workspaceId)).toHaveLength(before);
    expect(h.starts).toHaveLength(0);
  });
});

describe('group creation and leader handover', () => {
  function makeAgent(h: Harness, name: string, readOnly: boolean, runtime = 'claude') {
    const workspace = h.db.workspaces.getWorkspace(h.workspaceId)!;
    return createAgent(h.db, workspace, {
      workspaceId: h.workspaceId,
      name,
      kind: 'runtime',
      runtime,
      readOnly,
    });
  }

  async function createGroup(
    h: Harness,
    leaderId: string,
    memberIds: string[],
  ): Promise<Response> {
    return h.request('POST', '/api/sessions', {
      workspaceId: h.workspaceId,
      agentId: leaderId,
      memberAgentIds: memberIds,
    });
  }

  it('creates a room with a leader and explicit members', async () => {
    const h = await startApi();
    const leader = makeAgent(h, '主答', false);
    const review = makeAgent(h, '审阅', true);
    const risk = makeAgent(h, '风险', true);

    const res = await createGroup(h, leader.id, [review.id, risk.id]);
    expect(res.status).toBe(201);
    const body = (await res.json()) as { session: { id: string } };
    const roster = h.db.agents.listSessionAgents(body.session.id);
    expect(roster).toHaveLength(3);
    expect(roster.find((row) => row.role === 'leader')?.agent_id).toBe(leader.id);
    expect(h.db.sessions.getSession(body.session.id)?.runtime).toBe('claude');
  });

  it('uses the runtime implicit leader when no assistant is chosen', async () => {
    const h = await startApi();
    const member = makeAgent(h, '成员', true);
    const res = await h.request('POST', '/api/sessions', {
      workspaceId: h.workspaceId,
      memberAgentIds: [member.id],
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { session: { id: string } };
    const roster = h.db.agents.listSessionAgents(body.session.id);
    expect(roster).toHaveLength(2);
    const leader = getLeader(h.db, body.session.id)!;
    expect(leader.isImplicit).toBe(true);
    expect(leader.runtime).toBe(h.db.sessions.getSession(body.session.id)!.runtime);
    expect(roster.some((row) => row.role === 'member' && row.agent_id === member.id)).toBe(true);
  });

  it('allows a writable member under the implicit runtime leader', async () => {
    const h = await startApi();
    const member = makeAgent(h, '可写成员', false);
    const res = await h.request('POST', '/api/sessions', {
      workspaceId: h.workspaceId,
      memberAgentIds: [member.id],
    });
    expect(res.status).toBe(201);
  });

  it('lets a read-only leader invite one writable member', async () => {
    const h = await startApi();
    const leader = makeAgent(h, '只读主答', true);
    const writer = makeAgent(h, '可写成员', false);
    const res = await createGroup(h, leader.id, [writer.id]);
    expect(res.status).toBe(201);
  });

  it('allows creating a room with more than one writable member', async () => {
    const h = await startApi();
    const leader = makeAgent(h, '主答', false);
    const writer = makeAgent(h, '另一个写者', false);
    const res = await createGroup(h, leader.id, [writer.id]);
    expect(res.status).toBe(201);
  });

  it('hands the default-answer role to a member', async () => {
    const h = await startApi();
    const leader = makeAgent(h, '主答', false);
    const review = makeAgent(h, '审阅', true, 'codex');
    const created = (await (await createGroup(h, leader.id, [review.id])).json()) as {
      session: { id: string };
    };
    const sessionId = created.session.id;
    const hints: Array<{ type: string }> = [];
    h.ctx.sessionNotifier.subscribe(sessionId, (event) => hints.push(event));

    const res = await h.request('POST', `/api/sessions/${sessionId}/leader`, {
      agentId: review.id,
    });
    expect(res.status).toBe(200);
    expect(hints.some((event) => event.type === 'members_changed')).toBe(true);
    expect(getLeader(h.db, sessionId)?.id).toBe(review.id);
    // The mirror follows the new leader's backend for the scheduler/old readers.
    expect(h.db.sessions.getSession(sessionId)?.runtime).toBe('codex');

    // The old leader is now an ordinary member and can be removed.
    const removed = await h.request(
      'DELETE',
      `/api/sessions/${sessionId}/agents/${leader.id}`,
    );
    expect(removed.status).toBe(204);

    // The current leader cannot be removed without another handover.
    const blocked = await h.request(
      'DELETE',
      `/api/sessions/${sessionId}/agents/${review.id}`,
    );
    expect(blocked.status).toBe(409);
    expect(((await blocked.json()) as { code: string }).code).toBe('leader_required');
  });

  it('refuses to change the leader while a cabinet meeting is running', async () => {
    const h = await startApi();
    const leader = makeAgent(h, '主答', false);
    const review = makeAgent(h, '审阅', true);
    const created = (await (await createGroup(h, leader.id, [review.id])).json()) as {
      session: { id: string };
    };
    const sessionId = created.session.id;
    h.db.turns.createPanel({
      id: 'panel_test',
      sessionId,
      workspaceId: h.workspaceId,
      turnId: null,
      idea: 'x',
      status: 'debating',
      phase: 'diverge',
      round: 1,
      maxRounds: 2,
      now: Date.now(),
    });

    const res = await h.request('POST', `/api/sessions/${sessionId}/leader`, {
      agentId: review.id,
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe('panel_running');
  });

  it('does not leak the session leader model/parameters to a member on a different backend', async () => {
    const h = await startApi();
    const leader = makeAgent(h, '主答', false, 'claude');
    const review = makeAgent(h, '审阅', true, 'codex');
    const created = (await (await createGroup(h, leader.id, [review.id])).json()) as {
      session: { id: string };
    };
    const sessionId = created.session.id;
    // Composer chose a Claude model/parameter on the session (leader's backend).
    h.db.sessions.setSessionModelSelection(sessionId, 'claude-opus-4', { reasoningEffort: 'high' });

    const res = await h.request('POST', `/api/sessions/${sessionId}/turns`, {
      prompt: '@审阅 帮忙看一下',
      mentions: [review.id],
    });
    expect(res.status).toBe(202);
    await waitFor(() => h.starts.length === 1);

    const req = h.starts[0]!;
    expect(req.agentId).toBe(review.id);
    // Codex member must not inherit Claude's model or parameters.
    expect(req.model).toBeUndefined();
    expect(req.modelParameters).toBeUndefined();
  });

  it('locks a direct-bot session to 1:1 and ignores @ text without admitting other bots', async () => {
    const h = await startApi();
    const review = makeAgent(h, 'Review Bot', true, 'claude');
    const other = makeAgent(h, '其他 Bot', true, 'claude');

    const createdRes = await h.request('POST', '/api/sessions', {
      workspaceId: h.workspaceId,
      agentId: review.id,
    });
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()) as {
      session: { id: string; directAgentId?: string | null; directAgentName?: string | null };
    };
    const sessionId = created.session.id;
    expect(created.session.directAgentId).toBe(review.id);
    expect(created.session.directAgentName).toBe('Review Bot');

    // Adding another bot to a direct-bot session is rejected.
    const addRes = await h.request('POST', `/api/sessions/${sessionId}/agents`, {
      agentId: other.id,
    });
    expect(addRes.status).toBe(409);
    expect(((await addRes.json()) as { code: string }).code).toBe('direct_session');

    // Handing leadership away is rejected.
    const leaderRes = await h.request('POST', `/api/sessions/${sessionId}/leader`, {
      agentId: other.id,
    });
    expect(leaderRes.status).toBe(409);
    expect(((await leaderRes.json()) as { code: string }).code).toBe('direct_session');

    // Explicit mentions targeting another bot are rejected.
    const mentionRes = await h.request('POST', `/api/sessions/${sessionId}/turns`, {
      prompt: '@其他 Bot 帮我看下',
      mentions: [other.id],
    });
    expect(mentionRes.status).toBe(409);
    expect(((await mentionRes.json()) as { code: string }).code).toBe('direct_session');

    // Plain `@...` text still goes straight to the direct bot and does not admit anyone.
    const turnRes = await h.request('POST', `/api/sessions/${sessionId}/turns`, {
      prompt: '检查一下 @其他 Bot 和 @all 的代码注释',
    });
    expect(turnRes.status).toBe(202);
    const turnBody = (await turnRes.json()) as { addressed: Array<{ agentId: string }> };
    expect(turnBody.addressed.map((item) => item.agentId)).toEqual([review.id]);
    expect(h.db.agents.listSessionAgents(sessionId)).toHaveLength(1);

    // Deleting a Bot that only leads its own 1:1 direct-bot session succeeds and
    // removes that direct session instead of failing with `leader_required`.
    await waitFor(() => h.starts.length === 1);
    const delRes = await h.request('DELETE', `/api/agent-profiles/${review.id}`);
    expect(delRes.status).toBe(204);
    expect(h.db.sessions.getSession(sessionId)).toBeUndefined();
  });

  it('skips free-text @all and @member parsing when parseMentions is false', async () => {
    const h = await startApi();
    const leader = makeAgent(h, '主答', false, 'claude');
    const review = makeAgent(h, '审阅', true, 'claude');
    const created = (await (await createGroup(h, leader.id, [review.id])).json()) as {
      session: { id: string };
    };
    const sessionId = created.session.id;

    const turnRes = await h.request('POST', `/api/sessions/${sessionId}/turns`, {
      prompt: '是否存在这些问题：\n\n@all 和 @审阅 提到的边界问题',
      mentions: [],
      parseMentions: false,
    });
    expect(turnRes.status).toBe(202);
    const body = (await turnRes.json()) as { addressed: Array<{ agentId: string }> };
    expect(body.addressed.map((item) => item.agentId)).toEqual([leader.id]);

    const detailRes = await h.request('GET', `/api/sessions/${sessionId}`);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as { roomSeq?: number };
    expect(typeof detail.roomSeq).toBe('number');
  });

  it('reuses the existing 1:1 direct-bot session for the same workspace and Bot', async () => {
    const h = await startApi();
    const bot = makeAgent(h, '常驻审阅', true);

    const first = await h.request('POST', '/api/sessions', {
      workspaceId: h.workspaceId,
      agentId: bot.id,
    });
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as { session: { id: string; directAgentId: string } };

    const second = await h.request('POST', '/api/sessions', {
      workspaceId: h.workspaceId,
      agentId: bot.id,
      prompt: '第二台设备直接发消息',
    });
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as { session: { id: string } };
    expect(secondBody.session.id).toBe(firstBody.session.id);
    expect(h.db.sessions.listDirectBotSessions()).toHaveLength(1);
  });
});
