import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../src/app/context';
import { Db } from '../src/db/db';
import { applySchema } from '../src/db/schema/apply';
import { destroySession } from '../src/runs/session-destroy';

/**
 * Session deletion is a hand-written cascade (no foreign keys). These tests
 * make sure a new table carrying a session id cannot silently be left behind,
 * and that the cascade is atomic.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const sessionsRepoSource = fs.readFileSync(path.resolve(here, '../src/db/repos/sessions.ts'), 'utf8');

/**
 * Columns that reference a session but are deliberately NOT cleared by
 * `SessionRepo.deleteSession`, with the reason. Anything else must be deleted
 * there.
 */
const HANDLED_ELSEWHERE: Record<string, string> = {
  // The session row itself; `native_session_id` is the runtime's own id.
  'sessions.native_session_id': 'runtime-side id on the session row itself',
  'agent_threads.native_session_id': 'runtime-side id on a row deleted by session_id',
  // Deleted through ScheduledTaskRepo.deleteScheduledTasksForSession.
  'scheduled_tasks.session_id': 'deleteScheduledTasksForSession',
  // Deleted through the panel id (getPanelBySession) together with its agents.
  'panels.session_id': 'deleted by panel id',
  // Rows + files go together in destroySession after the DB commit.
  'attachments.session_id': 'AttachmentStore.deleteForSession in destroySession',
  // Provenance only: a todo outlives the chat it was captured from.
  'todos.source_session_id': 'provenance, todo outlives its source session',
  // Delegated children outlive their parent as standalone sessions; deleteSessionRows
  // detaches them via UPDATE sessions SET parent_session_id = NULL, delegation_batch_id = NULL.
  'sessions.parent_session_id': 'detached via UPDATE in deleteSessionRows so child work survives',
};

function sessionColumns(): string[] {
  const raw = new DatabaseSync(':memory:');
  try {
    applySchema(raw);
    const tables = raw
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
      .all() as Array<{ name: string }>;
    const out: string[] = [];
    for (const { name } of tables) {
      const cols = raw.prepare(`PRAGMA table_info(${JSON.stringify(name)})`).all() as Array<{ name: string }>;
      for (const col of cols) {
        if (col.name === 'session_id' || col.name.endsWith('_session_id')) out.push(`${name}.${col.name}`);
      }
    }
    return out.sort();
  } finally {
    raw.close();
  }
}

const dirs: string[] = [];
const dbs: Db[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function seed(): { db: Db; sessionId: string } {
  const workspacePath = fs.mkdtempSync(path.join(os.tmpdir(), 'paboot-session-delete-'));
  dirs.push(workspacePath);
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
  db.peers.insertPeerThread({
    peer_id: 'peer-1',
    thread_key: 'tk-1',
    agent_id: 'agent-1',
    session_id: session.id,
    created_at: Date.now(),
  });
  return { db, sessionId: session.id };
}

describe('session delete cascade', () => {
  it('clears every table that references a session (or documents why not)', () => {
    const missing = sessionColumns().filter((key) => {
      if (key in HANDLED_ELSEWHERE) return false;
      const [table, column] = key.split('.') as [string, string];
      const pattern = new RegExp(`DELETE FROM ${table} WHERE ${column} = \\?`);
      return !pattern.test(sessionsRepoSource);
    });
    expect(missing).toEqual([]);
  });

  it('keeps the allowlist free of stale entries', () => {
    const columns = new Set(sessionColumns());
    expect(Object.keys(HANDLED_ELSEWHERE).filter((key) => !columns.has(key))).toEqual([]);
  });

  it('drops the peer thread mapping with its hidden session', () => {
    const { db, sessionId } = seed();
    db.sessions.deleteSession(sessionId);
    expect(db.sessions.getSession(sessionId)).toBeUndefined();
    expect(db.peers.getPeerThreadBySession(sessionId)).toBeUndefined();
  });

  it('detaches delegated child sessions when deleting their parent', () => {
    const { db, sessionId } = seed();
    const parent = db.sessions.getSession(sessionId)!;
    const child = db.sessions.createSession({
      id: 'child-1',
      runtime: 'claude',
      workspaceId: parent.workspace_id!,
      permissionMode: 'auto',
      cwd: parent.cwd,
      parentSessionId: sessionId,
      delegationBatchId: 'batch-1',
    });
    db.sessions.deleteSession(sessionId);
    expect(db.sessions.getSession(sessionId)).toBeUndefined();
    const detached = db.sessions.getSession(child.id);
    expect(detached).toBeDefined();
    expect(detached?.parent_session_id).toBeNull();
    expect(detached?.delegation_batch_id).toBeNull();
  });

  it('joins an outer transaction so a rollback keeps the whole session', () => {
    const { db, sessionId } = seed();
    expect(() =>
      db.transaction(() => {
        db.sessions.deleteSession(sessionId);
        throw new Error('abort');
      }),
    ).toThrow('abort');
    expect(db.sessions.getSession(sessionId)).toBeDefined();
    expect(db.peers.getPeerThreadBySession(sessionId)).toBeDefined();
  });

  it('destroySession clears DB rows, in-memory state and attachments', async () => {
    const { db, sessionId } = seed();
    const clearSession = vi.fn();
    const removeSession = vi.fn();
    const deleteForSession = vi.fn(async () => {
      // Files go after the DB commit: the session is already gone here.
      expect(db.sessions.getSession(sessionId)).toBeUndefined();
      return 0;
    });
    const ctx = {
      db,
      permissions: { clearSession },
      spill: { removeSession },
      attachments: { deleteForSession },
    } as unknown as AppContext;
    await destroySession(ctx, sessionId);
    expect(db.sessions.getSession(sessionId)).toBeUndefined();
    expect(clearSession).toHaveBeenCalledWith(sessionId);
    expect(removeSession).toHaveBeenCalledWith(sessionId);
    expect(deleteForSession).toHaveBeenCalledWith(sessionId);
  });

  it('destroySession never rejects when attachment cleanup fails', async () => {
    const { db, sessionId } = seed();
    const ctx = {
      db,
      permissions: { clearSession: vi.fn() },
      attachments: { deleteForSession: vi.fn(async () => Promise.reject(new Error('disk'))) },
    } as unknown as AppContext;
    await expect(destroySession(ctx, sessionId)).resolves.toBeUndefined();
    expect(db.sessions.getSession(sessionId)).toBeUndefined();
  });
});
