import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../src/app/context';
import { Db } from '../src/db/db';
import { deleteAcpSession } from '../src/runtimes/acp-session-delete';
import { deleteClaudeSession } from '../src/runtimes/claude/sessions';
import type { StdioRpcConnection } from '../src/runtimes/stdio-rpc';
import type { RuntimeDriver } from '../src/runtimes/RuntimeDriver';
import { cleanupNativeSessions, collectNativeSessions } from '../src/runs/native-session-cleanup';
import { destroySession } from '../src/runs/session-destroy';

const dirs: string[] = [];
const dbs: Db[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function touch(file: string, body = '{}'): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

const ID = '0b9a4a52-6a3e-4c1f-9f54-1c2d3e4f5a6b';
const OTHER = '11111111-2222-4333-8444-555555555555';

describe('deleteClaudeSession', () => {
  it('removes only the files named after the session id', async () => {
    const home = tmp('paboot-claude-home-');
    touch(path.join(home, 'projects', '-Users-me-a', `${ID}.jsonl`));
    touch(path.join(home, 'projects', '-Users-me-a', ID, 'subagents', 'x.jsonl'));
    touch(path.join(home, 'projects', '-Users-me-b', `${ID}.jsonl`));
    touch(path.join(home, 'projects', '-Users-me-a', `${OTHER}.jsonl`));
    touch(path.join(home, 'file-history', ID, 'v1'));
    touch(path.join(home, 'session-env', ID, 'env'));
    touch(path.join(home, 'todos', `${ID}-agent-${ID}.json`));
    touch(path.join(home, 'todos', `${OTHER}-agent-${OTHER}.json`));

    await expect(deleteClaudeSession(home, ID)).resolves.toBe('deleted');

    expect(fs.existsSync(path.join(home, 'projects', '-Users-me-a', `${ID}.jsonl`))).toBe(false);
    expect(fs.existsSync(path.join(home, 'projects', '-Users-me-a', ID))).toBe(false);
    expect(fs.existsSync(path.join(home, 'projects', '-Users-me-b', `${ID}.jsonl`))).toBe(false);
    expect(fs.existsSync(path.join(home, 'file-history', ID))).toBe(false);
    expect(fs.existsSync(path.join(home, 'session-env', ID))).toBe(false);
    expect(fs.existsSync(path.join(home, 'todos', `${ID}-agent-${ID}.json`))).toBe(false);
    // Neighbours survive.
    expect(fs.existsSync(path.join(home, 'projects', '-Users-me-a', `${OTHER}.jsonl`))).toBe(true);
    expect(fs.existsSync(path.join(home, 'todos', `${OTHER}-agent-${OTHER}.json`))).toBe(true);
  });

  it('is idempotent and refuses ids that are not uuids', async () => {
    const home = tmp('paboot-claude-home-');
    await expect(deleteClaudeSession(home, ID)).resolves.toBe('deleted');
    await expect(deleteClaudeSession(home, '../projects')).rejects.toThrow(/non-uuid/);
    await expect(deleteClaudeSession(home, '*')).rejects.toThrow(/non-uuid/);
  });
});

function fakeConn(): { conn: StdioRpcConnection; request: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> } {
  const request = vi.fn(async () => ({}));
  const close = vi.fn(async () => undefined);
  return { conn: { request, close } as unknown as StdioRpcConnection, request, close };
}

describe('deleteAcpSession', () => {
  it('leaves the session alone when the agent does not advertise delete', async () => {
    const { conn, request, close } = fakeConn();
    const result = await deleteAcpSession({
      sessionId: 's-1',
      spawn: () => conn,
      initialize: async () => ({ deleteSession: false }),
    });
    expect(result).toBe('unsupported');
    expect(request).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
  });

  it('calls session/delete when advertised and always closes the agent', async () => {
    const { conn, request, close } = fakeConn();
    const result = await deleteAcpSession({
      sessionId: 's-1',
      spawn: () => conn,
      initialize: async () => ({ deleteSession: true }),
    });
    expect(result).toBe('deleted');
    expect(request).toHaveBeenCalledWith('session/delete', { sessionId: 's-1' }, 30_000);
    expect(close).toHaveBeenCalled();

    const failing = fakeConn();
    failing.request.mockRejectedValueOnce(new Error('boom'));
    await expect(
      deleteAcpSession({
        sessionId: 's-2',
        spawn: () => failing.conn,
        initialize: async () => ({ deleteSession: true }),
      }),
    ).rejects.toThrow('boom');
    expect(failing.close).toHaveBeenCalled();
  });
});

function seed(): { db: Db; sessionId: string; workspacePath: string } {
  const workspacePath = tmp('paboot-native-ws-');
  const db = new Db(':memory:');
  dbs.push(db);
  const workspace = db.workspaces.createWorkspace({ name: 'demo', path: workspacePath });
  const session = db.sessions.createSession({
    id: 's1',
    runtime: 'claude',
    workspaceId: workspace.id,
    permissionMode: 'ask',
    cwd: workspace.path,
  });
  db.sessions.setNativeSessionId(session.id, ID);
  return { db, sessionId: session.id, workspacePath };
}

function ctxWith(db: Db, drivers: Record<string, Partial<RuntimeDriver>>): AppContext {
  return {
    db,
    permissions: { clearSession: vi.fn() },
    registry: { driver: (id: string) => (drivers[id] ? ({ id, ...drivers[id] } as RuntimeDriver) : undefined) },
  } as unknown as AppContext;
}

describe('native session cleanup', () => {
  it('collects each runtime conversation of the session once', () => {
    const { db, sessionId, workspacePath } = seed();
    const refs = collectNativeSessions(ctxWith(db, {}), sessionId);
    expect(refs).toEqual([{ runtime: 'claude', nativeSessionId: ID, cwd: workspacePath }]);
  });

  it('skips conversations another session still references', async () => {
    const { db, workspacePath } = seed();
    const deleteNativeSession = vi.fn(async () => 'deleted' as const);
    // s1 still holds ID: it must not be deleted on behalf of someone else.
    await cleanupNativeSessions(ctxWith(db, { claude: { deleteNativeSession } }), [
      { runtime: 'claude', nativeSessionId: ID, cwd: workspacePath },
      { runtime: 'claude', nativeSessionId: OTHER, cwd: workspacePath },
      { runtime: 'builtin', nativeSessionId: 'transcript-1', cwd: workspacePath },
    ]);
    expect(deleteNativeSession).toHaveBeenCalledTimes(1);
    expect(deleteNativeSession).toHaveBeenCalledWith({ nativeSessionId: OTHER, cwd: workspacePath });
  });

  it('waits for cancelled runs to exit and survives driver failures', async () => {
    const { db, workspacePath } = seed();
    const order: string[] = [];
    let exit!: () => void;
    const runExited = new Promise<void>((resolve) => {
      exit = () => {
        order.push('run exited');
        resolve();
      };
    });
    const deleteNativeSession = vi.fn(async () => {
      order.push('delete');
      throw new Error('cli missing');
    });
    const done = cleanupNativeSessions(
      ctxWith(db, { codex: { deleteNativeSession } }),
      [{ runtime: 'codex', nativeSessionId: 'thr-1', cwd: workspacePath }],
      [runExited],
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(deleteNativeSession).not.toHaveBeenCalled();
    exit();
    await expect(done).resolves.toBeUndefined();
    expect(order).toEqual(['run exited', 'delete']);
  });

  it('a hung delete does not block later cleanups forever', async () => {
    vi.useFakeTimers();
    try {
      const { db, workspacePath } = seed();
      const hung = vi.fn(() => new Promise<'deleted'>(() => {}));
      const quick = vi.fn(async () => 'deleted' as const);
      const ctx = ctxWith(db, { codex: { deleteNativeSession: hung }, claude: { deleteNativeSession: quick } });
      void cleanupNativeSessions(ctx, [{ runtime: 'codex', nativeSessionId: 'thr-hung', cwd: workspacePath }]);
      const second = cleanupNativeSessions(ctx, [
        { runtime: 'claude', nativeSessionId: OTHER, cwd: workspacePath },
      ]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(hung).toHaveBeenCalled();
      expect(quick).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(3 * 60_000);
      await second;
      expect(quick).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('destroySession deletes the runtime conversation after the rows are gone', async () => {
    const { db, sessionId, workspacePath } = seed();
    const deleteNativeSession = vi.fn(async () => {
      expect(db.sessions.getSession(sessionId)).toBeUndefined();
      return 'deleted' as const;
    });
    await destroySession(ctxWith(db, { claude: { deleteNativeSession } }), sessionId);
    await vi.waitFor(() =>
      expect(deleteNativeSession).toHaveBeenCalledWith({ nativeSessionId: ID, cwd: workspacePath }),
    );
  });
});
