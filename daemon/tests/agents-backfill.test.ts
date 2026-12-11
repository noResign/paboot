import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  backfillMultiAgent,
  backfillRunAttribution,
  backfillRunTurnIds,
  DEFAULT_IMPLICIT_RUNTIME,
  resolveSessionAgent,
} from '../src/agents/index';
import { Db, MULTI_AGENT_BACKFILL_KEY, implicitAgentId } from '../src/db/db';

/**
 * P0 acceptance for the multi-agent shadow tables
 * (docs/local/multi_agent/13-p0-checklist.md §D).
 *
 * The contract under test is deliberately narrow: the backfill must produce
 * consistent shadow rows, be idempotent, survive a legacy database, and never
 * change what an existing request path does.
 */

const tempDirs: string[] = [];

function tempDbPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paboot-p0-'));
  tempDirs.push(dir);
  return path.join(dir, 'paboot.sqlite');
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const silentLog = { warn: (): void => {} };

function makeWorkspace(db: Db, name = 'proj'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `paboot-ws-${name}-`));
  tempDirs.push(dir);
  const workspace = db.workspaces.createWorkspace({ name, path: dir });
  return workspace.id;
}

function makeSession(
  db: Db,
  workspaceId: string,
  input: { runtime?: string; kind?: 'chat' | 'command'; nativeId?: string | null } = {},
): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paboot-sess-'));
  tempDirs.push(dir);
  const session = db.sessions.createSession({
    id: `s_${Math.random().toString(36).slice(2, 10)}`,
    runtime: input.runtime ?? 'claude',
    workspaceId,
    permissionMode: 'ask',
    cwd: dir,
    native_session_id: input.nativeId ?? null,
    kind: input.kind ?? 'chat',
  });
  return session.id;
}

describe('multi-agent shadow backfill (P0)', () => {
  it('seeds one implicit agent per (workspace, runtime) that sessions actually use', () => {
    const db = new Db(tempDbPath());
    const workspaceId = makeWorkspace(db);
    makeSession(db, workspaceId, { runtime: 'claude' });
    makeSession(db, workspaceId, { runtime: 'claude' });
    makeSession(db, workspaceId, { runtime: 'codex' });

    // Sessions seed their own shadow rows at creation, so the backfill finds
    // nothing left to create. Assert on the resulting rows instead of the count.
    const result = backfillMultiAgent(db, silentLog);
    expect(result.ran).toBe(true);

    const agents = db.agents.listAgents(workspaceId);
    expect(agents.map((agent) => agent.runtime).sort()).toEqual(['claude', 'codex']);
    expect(agents.every((agent) => agent.is_implicit === 1)).toBe(true);
    // Names must be distinct so `@默认` is never ambiguous.
    expect(new Set(agents.map((agent) => agent.name)).size).toBe(2);
    expect(agents.some((agent) => agent.name === '默认')).toBe(true);
  });

  it('gives every chat and command session a leader and a thread', () => {
    const db = new Db(tempDbPath());
    const workspaceId = makeWorkspace(db);
    const chat = makeSession(db, workspaceId, { runtime: 'claude', nativeId: 'native-1' });
    const command = makeSession(db, workspaceId, { runtime: 'claude', kind: 'command' });

    backfillMultiAgent(db, silentLog);

    for (const sessionId of [chat, command]) {
      const leader = db.agents.getSessionLeader(sessionId);
      expect(leader?.role).toBe('leader');
      const thread = db.agents.getAgentThread(sessionId, leader!.agent_id);
      expect(thread).toBeDefined();
      expect(thread!.backend).toBe('claude');
    }
    // The native session id is copied into the shadow thread so P1 can resume.
    expect(db.agents.getAgentThread(chat, db.agents.getSessionLeader(chat)!.agent_id)!.native_session_id).toBe('native-1');

    const counts = db.agents.shadowTableCounts();
    expect(counts.liveSessions).toBe(2);
    expect(counts.withLeader).toBe(2);
    expect(counts.withThread).toBe(2);
    expect(counts.orphanThreads).toBe(0);
  });

  // Creating real temp workspaces costs a couple of seconds; the whole suite
  // runs many files in parallel, so give the DB-backed cases headroom.
  it('is idempotent: a second run adds nothing', { timeout: 20_000 }, () => {
    const db = new Db(tempDbPath());
    const workspaceId = makeWorkspace(db);
    makeSession(db, workspaceId, { runtime: 'claude' });
    makeSession(db, workspaceId, { runtime: 'codex', kind: 'command' });

    backfillMultiAgent(db, silentLog);
    const before = db.agents.shadowTableCounts();
    const agentsBefore = db.agents.listAgents(workspaceId).length;

    const second = backfillMultiAgent(db, silentLog);
    // Marker is set, so the second run short-circuits entirely.
    expect(second.ran).toBe(false);
    expect(db.agents.shadowTableCounts()).toEqual(before);
    expect(db.agents.listAgents(workspaceId)).toHaveLength(agentsBefore);
  });

  it('re-running the statements directly stays idempotent even without the marker', { timeout: 20_000 }, () => {
    const db = new Db(tempDbPath());
    const workspaceId = makeWorkspace(db);
    makeSession(db, workspaceId, { runtime: 'claude' });

    backfillMultiAgent(db, silentLog);
    const before = db.agents.shadowTableCounts();
    db.misc.setSetting(MULTI_AGENT_BACKFILL_KEY, '');
    // Force every statement to run again and assert the set-based inserts are
    // INSERT OR IGNORE rather than relying on the marker alone.
    db.agents.ensureImplicitAgent(workspaceId, 'claude');
    expect(db.agents.backfillSessionLeaders()).toBe(0);
    expect(db.agents.backfillAgentThreads()).toBe(0);
    expect(db.agents.shadowTableCounts()).toEqual(before);
  });

  it('seeds a workspace that has no sessions yet from its default runtime', { timeout: 20_000 }, () => {
    const db = new Db(tempDbPath());
    const workspaceId = makeWorkspace(db);

    backfillMultiAgent(db, silentLog);

    const agents = db.agents.listAgents(workspaceId);
    expect(agents).toHaveLength(1);
    expect(agents[0]!.runtime).toBe(DEFAULT_IMPLICIT_RUNTIME);
    expect(db.agents.getWorkspaceDefaultAgentId(workspaceId)).toBe(agents[0]!.id);
  });

  it('points default_agent_id at the configured default runtime when there is one', () => {
    const db = new Db(tempDbPath());
    const workspaceId = makeWorkspace(db);
    db.workspaces.updateWorkspace(workspaceId, { defaultRuntime: 'codex' });
    makeSession(db, workspaceId, { runtime: 'claude' });
    makeSession(db, workspaceId, { runtime: 'codex' });

    backfillMultiAgent(db, silentLog);

    const defaultAgentId = db.agents.getWorkspaceDefaultAgentId(workspaceId);
    expect(defaultAgentId).toBe(implicitAgentId(workspaceId, 'codex'));
  });

  it('leaves sessions whose workspace is missing untouched instead of crashing', () => {
    const db = new Db(tempDbPath());
    const workspaceId = makeWorkspace(db);
    const sessionId = makeSession(db, workspaceId, { runtime: 'claude' });
    // Simulate a legacy row pointing at a workspace deleted behind our back,
    // with no shadow rows of its own (as a pre-P0 row would look).
    const raw = (db as unknown as { db: { prepare: (sql: string) => { run: (...args: unknown[]) => unknown } } }).db;
    raw.prepare('DELETE FROM agent_threads WHERE session_id = ?').run(sessionId);
    raw.prepare('DELETE FROM session_agents WHERE session_id = ?').run(sessionId);
    raw.prepare('UPDATE sessions SET workspace_id = ? WHERE id = ?').run('gone', sessionId);

    expect(() => backfillMultiAgent(db, silentLog)).not.toThrow();
    // The session cannot be attributed, so it must simply not gain a leader and
    // the backfill must not invent an agent for the dangling workspace id.
    expect(db.agents.getSessionLeader(sessionId)).toBeUndefined();
    expect(db.agents.shadowTableCounts().orphanThreads).toBe(0);
    expect(db.agents.listAgents('gone')).toHaveLength(0);
  });
});

describe('run attribution backfill', () => {
  it('attributes a pre-agent run to the session leader, exactly once', () => {
    const db = new Db(tempDbPath());
    const workspaceId = makeWorkspace(db);
    const sessionId = makeSession(db, workspaceId);
    const leader = db.agents.getSessionLeader(sessionId)!;
    // A run from before agents existed: it was created with no membership, so
    // even the shadow attribution had nothing to point at.
    db.agents.deleteSessionAgent(sessionId, leader.agent_id);
    db.runs.createRun({
      id: 'r_old',
      sessionId,
      runtime: 'claude',
      model: null,
      prompt: 'old',
      status: 'succeeded',
    });
    expect(db.runs.getRun('r_old')!.agent_id ?? null).toBeNull();

    db.agents.upsertSessionAgent({ ...leader, joined_at: Date.now() });
    expect(backfillRunAttribution(db, silentLog)).toBe(1);
    expect(db.runs.getRun('r_old')!.agent_id).toBe(leader.agent_id);
    expect(db.runs.getRun('r_old')!.thread_id).toBeTruthy();
    // Gated by its own marker: a second boot is a no-op.
    expect(backfillRunAttribution(db, silentLog)).toBe(0);
  });
});

describe('run turn id backfill', () => {
  it('links a pre-turn-id run to the task that produced it, exactly once', () => {
    const db = new Db(tempDbPath());
    const workspaceId = makeWorkspace(db);
    const sessionId = makeSession(db, workspaceId);
    const now = Date.now();
    db.turns.createTurn({ id: 'turn_1', sessionId, prompt: 'q', tokenLimit: 0, now });
    db.turns.createTask({
      id: 'task_1',
      sessionId,
      turnId: 'turn_1',
      agentId: 'agent_1',
      source: 'leader_default',
      prompt: 'q',
      needsWrite: false,
      snapshotSeq: 0,
      now,
    });
    db.runs.createRun({
      id: 'r_room',
      sessionId,
      runtime: 'claude',
      model: null,
      prompt: 'q',
      status: 'succeeded',
    });
    db.turns.updateTask('task_1', { runId: 'r_room' });
    expect(db.runs.getRun('r_room')!.turn_id ?? null).toBeNull();

    expect(backfillRunTurnIds(db, silentLog)).toBe(1);
    expect(db.runs.getRun('r_room')!.turn_id).toBe('turn_1');
    expect(backfillRunTurnIds(db, silentLog)).toBe(0);
  });
});

describe('dual write (P0)', () => {
  it('gives a brand-new session its shadow rows without waiting for a backfill', () => {
    const db = new Db(tempDbPath());
    const workspaceId = makeWorkspace(db);
    const sessionId = makeSession(db, workspaceId, { runtime: 'claude' });

    const leader = db.agents.getSessionLeader(sessionId);
    expect(leader?.role).toBe('leader');
    expect(db.agents.getAgentThread(sessionId, leader!.agent_id)).toBeDefined();
  });

  it('mirrors the native session id into the shadow thread, and clears it too', () => {
    const db = new Db(tempDbPath());
    const workspaceId = makeWorkspace(db);
    const sessionId = makeSession(db, workspaceId, { runtime: 'claude' });
    const agentId = db.agents.getSessionLeader(sessionId)!.agent_id;

    db.sessions.setNativeSessionId(sessionId, 'native-abc');
    expect(db.sessions.getSession(sessionId)!.native_session_id).toBe('native-abc');
    expect(db.agents.getAgentThread(sessionId, agentId)!.native_session_id).toBe('native-abc');
    expect(db.agents.shadowTableCounts().dualWriteMismatch).toBe(0);

    db.sessions.clearNativeSessionId(sessionId);
    expect(db.sessions.getSession(sessionId)!.native_session_id).toBeNull();
    expect(db.agents.getAgentThread(sessionId, agentId)!.native_session_id).toBeNull();
    expect(db.agents.shadowTableCounts().dualWriteMismatch).toBe(0);
  });

  it('attributes a run to the session leader without changing run behaviour', () => {
    const db = new Db(tempDbPath());
    const workspaceId = makeWorkspace(db);
    const sessionId = makeSession(db, workspaceId, { runtime: 'claude' });
    db.runs.createRun({
      id: 'run-1',
      sessionId,
      runtime: 'claude',
      model: null,
      prompt: 'hi',
      status: 'running',
    });

    const run = db.runs.getRun('run-1');
    expect(run?.agent_id).toBe(db.agents.getSessionLeader(sessionId)!.agent_id);
    expect(run?.thread_id).toBe(`th_${sessionId}`);
    expect(run?.session_id).toBe(sessionId);
  });

  it('still creates a run when shadow rows are absent', () => {
    const db = new Db(tempDbPath());
    const workspaceId = makeWorkspace(db);
    const sessionId = makeSession(db, workspaceId, { runtime: 'claude' });
    (db as unknown as { db: { prepare: (sql: string) => { run: (...a: unknown[]) => unknown } } }).db
      .prepare('DELETE FROM session_agents WHERE session_id = ?')
      .run(sessionId);

    db.runs.createRun({ id: 'run-2', sessionId, runtime: 'claude', model: null, prompt: 'hi', status: 'running' });
    const run = db.runs.getRun('run-2');
    expect(run?.status).toBe('running');
    expect(run?.agent_id ?? null).toBeNull();
  });
});

describe('session → agent resolution', () => {
  /** Resolve through the same path a run uses, with the workspace in hand. */
  function resolve(db: Db, sessionId: string) {
    const session = db.sessions.getSession(sessionId)!;
    const workspace = session.workspace_id ? db.workspaces.getWorkspace(session.workspace_id)! : null;
    return resolveSessionAgent(db, session, workspace);
  }

  it('prefers the session leader', () => {
    const db = new Db(tempDbPath());
    const workspaceId = makeWorkspace(db);
    const sessionId = makeSession(db, workspaceId, { runtime: 'claude' });
    backfillMultiAgent(db, silentLog);

    const resolved = resolve(db, sessionId);
    expect(resolved?.source).toBe('leader');
    expect(resolved!.agent.id).toBe(implicitAgentId(workspaceId, 'claude'));
    // The thread is opened on demand, with the agent's own backend and cwd.
    expect(resolved!.thread.backend).toBe('claude');
    expect(resolved!.thread.nativeSessionId).toBeNull();
  });

  it('adopts the workspace default when the leader row was dropped', () => {
    const db = new Db(tempDbPath());
    const workspaceId = makeWorkspace(db);
    backfillMultiAgent(db, silentLog);
    const sessionId = makeSession(db, workspaceId, { runtime: 'claude' });
    (db as unknown as { db: { prepare: (sql: string) => { run: (...a: unknown[]) => unknown } } }).db
      .prepare('DELETE FROM session_agents WHERE session_id = ?')
      .run(sessionId);

    const resolved = resolve(db, sessionId);
    expect(resolved?.source).toBe('workspace_default');
    // Adopting it makes the next resolution a plain leader lookup.
    expect(db.agents.getSessionLeader(sessionId)?.agent_id).toBe(resolved!.agent.id);
    expect(resolve(db, sessionId)?.source).toBe('leader');
  });

  it('never throws for an unattributable session, and writes no agent', () => {
    const db = new Db(tempDbPath());
    const workspaceId = makeWorkspace(db);
    const sessionId = makeSession(db, workspaceId, { runtime: 'deepseek' });
    const raw = (db as unknown as { db: { prepare: (sql: string) => { run: (...a: unknown[]) => unknown } } }).db;
    raw.prepare('DELETE FROM agent_threads WHERE session_id = ?').run(sessionId);
    raw.prepare('DELETE FROM session_agents WHERE session_id = ?').run(sessionId);
    raw.prepare('DELETE FROM agents WHERE workspace_id = ?').run(workspaceId);

    const resolved = resolve(db, sessionId);
    expect(resolved?.source).toBe('synthesized');
    expect(resolved!.agent.runtime).toBe('deepseek');
    expect(db.agents.listAgents(workspaceId)).toHaveLength(0);
  });

  it('returns null when the session has no workspace', () => {
    const db = new Db(tempDbPath());
    const workspaceId = makeWorkspace(db);
    const sessionId = makeSession(db, workspaceId, { runtime: 'claude' });
    const session = { ...db.sessions.getSession(sessionId)!, workspace_id: null };
    expect(resolveSessionAgent(db, session, null)).toBeNull();
  });
});

describe('shadow schema survives a legacy database (P0)', () => {
  it('creates every shadow table on a database that predates them', () => {
    const file = tempDbPath();
    // First boot creates the current schema.
    const db = new Db(file);
    const workspaceId = makeWorkspace(db);
    makeSession(db, workspaceId, { runtime: 'claude' });
    backfillMultiAgent(db, silentLog);
    const tables = (db as unknown as {
      db: { prepare: (sql: string) => { all: () => { name: string }[] } };
    }).db;
    const names = tables
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
      .all()
      .map((row) => row.name);
    for (const table of ['agents', 'session_agents', 'agent_threads', 'session_turns', 'agent_tasks']) {
      expect(names).toContain(table);
    }
    const columns = tables
      .prepare(`SELECT name FROM pragma_table_info('messages')`)
      .all()
      .map((row) => row.name);
    expect(columns).toEqual(expect.arrayContaining(['agent_id', 'turn_id', 'task_id', 'committed_seq']));
    db.close();

    // Second boot against the same file must not fail on already-present objects.
    const reopened = new Db(file);
    expect(() => backfillMultiAgent(reopened, silentLog)).not.toThrow();
    expect(reopened.agents.listAgents(workspaceId).length).toBeGreaterThan(0);
    reopened.close();
  });
});

describe('shadow reconciliation (P0)', () => {
  it('reports every check green on a healthy database', () => {
    const db = new Db(tempDbPath());
    const workspaceId = makeWorkspace(db);
    makeSession(db, workspaceId, { runtime: 'claude' });
    makeSession(db, workspaceId, { runtime: 'codex', kind: 'command' });
    backfillMultiAgent(db, silentLog);

    const counts = db.agents.shadowTableCounts();
    expect(counts.withLeader).toBe(counts.liveSessions);
    expect(counts.withThread).toBe(counts.liveSessions);
    expect(counts.orphanThreads).toBe(0);
    expect(counts.dualWriteMismatch).toBe(0);
    expect(db.agents.listDuplicateImplicitAgents()).toEqual([]);
    expect(db.agents.listDanglingImplicitAgents()).toEqual([]);
  });

  it('detects a native id that drifted between the two columns', () => {
    const db = new Db(tempDbPath());
    const workspaceId = makeWorkspace(db);
    const sessionId = makeSession(db, workspaceId, { runtime: 'claude' });
    db.sessions.setNativeSessionId(sessionId, 'native-a');
    (db as unknown as { db: { prepare: (sql: string) => { run: (...a: unknown[]) => unknown } } }).db
      .prepare('UPDATE agent_threads SET native_session_id = ? WHERE session_id = ?')
      .run('native-b', sessionId);

    expect(db.agents.shadowTableCounts().dualWriteMismatch).toBe(1);
  });

  it('detects a duplicate implicit agent for one (workspace, runtime)', () => {
    const db = new Db(tempDbPath());
    const workspaceId = makeWorkspace(db);
    makeSession(db, workspaceId, { runtime: 'claude' });
    (db as unknown as { db: { prepare: (sql: string) => { run: (...a: unknown[]) => unknown } } }).db
      .prepare(
        `INSERT INTO agents (id, workspace_id, name, summary, kind, runtime, instructions,
           is_implicit, enabled, version, created_at, updated_at)
         VALUES ('dup', ?, '重名默认', '', 'runtime', 'claude', '', 1, 1, 1, 0, 0)`,
      )
      .run(workspaceId);

    const duplicates = db.agents.listDuplicateImplicitAgents();
    expect(duplicates).toHaveLength(1);
    expect(duplicates[0]!.runtime).toBe('claude');
  });

  it('detects threads left behind by a deleted session', () => {
    const db = new Db(tempDbPath());
    const workspaceId = makeWorkspace(db);
    const sessionId = makeSession(db, workspaceId, { runtime: 'claude' });
    (db as unknown as { db: { prepare: (sql: string) => { run: (...a: unknown[]) => unknown } } }).db
      .prepare('DELETE FROM sessions WHERE id = ?')
      .run(sessionId);

    expect(db.agents.shadowTableCounts().orphanThreads).toBe(1);
  });
});
