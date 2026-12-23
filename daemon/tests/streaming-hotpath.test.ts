import { describe, expect, it, vi } from 'vitest';
import type { ServerResponse } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Db } from '../src/db/db.js';
import { applySchema } from '../src/db/schema/apply.js';
import { writeSseFrame } from '../src/http/sse.js';
import {
  addRoomSubscriber,
  broadcast,
  removeRoomSubscriber,
  type RoomFrame,
  type Subscriber,
} from '../src/rooms/session-events.js';
import type { AppContext } from '../src/app/context.js';

function tempDbPath(): { dir: string; file: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paboot-hotpath-'));
  return { dir, file: path.join(dir, 'test.db') };
}

describe('streaming hotpath optimizations', () => {
  it('enables WAL with synchronous = NORMAL to avoid per-delta fsync stalls', () => {
    const { dir, file } = tempDbPath();
    try {
      const sql = new DatabaseSync(file);
      try {
        applySchema(sql);
        const journal = sql.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
        const sync = sql.prepare('PRAGMA synchronous').get() as { synchronous: number };
        expect(journal.journal_mode.toLowerCase()).toBe('wal');
        // 1 === NORMAL in SQLite
        expect(sync.synchronous).toBe(1);
      } finally {
        sql.close();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('allocates monotonic room_seq in memory and skips redundant UPDATE when already persisted', () => {
    const { dir, file } = tempDbPath();
    const db = new Db(file);
    try {
      const session = db.sessions.createSession({
        id: 'sess-hotpath',
        runtime: 'builtin',
        workspaceId: 'ws-hotpath',
        permissionMode: 'auto',
        cwd: dir,
        title: 'hotpath',
      });
      db.runs.createRun({
        id: 'run-1',
        sessionId: session.id,
        runtime: 'builtin',
        model: null,
        status: 'running',
        prompt: 'hi',
      });

      const received: RoomFrame[] = [];
      const subscriber: Subscriber = {
        sessionId: session.id,
        write: (frame) => received.push(frame),
        close: () => {},
      };
      addRoomSubscriber(subscriber);

      try {
        const ctx = { db } as unknown as AppContext;
        const appendRoomSpy = vi.spyOn(db.runs, 'appendRoomEvent');

        // Simulate startSessionRun's single-INSERT room path:
        const seq1 = db.runs.allocateRoomSeq(session.id);
        const seq2 = db.runs.allocateRoomSeq(session.id);
        expect(seq1).toBe(1);
        expect(seq2).toBe(2);
        expect(db.runs.nextRoomSeq(session.id)).toBe(3);

        db.runs.appendEvent('run-1', 1, 'text_delta', { type: 'text_delta', delta: 'a' }, {
          sessionId: session.id,
          roomSeq: seq1,
        });
        broadcast(ctx, session.id, {
          runId: 'run-1',
          seq: 1,
          roomSeq: seq1,
          taskId: 't-1',
          agentId: 'a-1',
          event: { type: 'text_delta', delta: 'a' },
        });

        db.runs.appendEvent('run-1', 2, 'text_delta', { type: 'text_delta', delta: 'b' }, {
          sessionId: session.id,
          roomSeq: seq2,
        });
        broadcast(ctx, session.id, {
          runId: 'run-1',
          seq: 2,
          roomSeq: seq2,
          taskId: 't-1',
          agentId: 'a-1',
          event: { type: 'text_delta', delta: 'b' },
        });

        // Pre-persisted frames must not trigger a second UPDATE transaction.
        expect(appendRoomSpy).not.toHaveBeenCalled();

        // Replay returns both rows in order without duplicates.
        const replayed = db.runs.listRoomEvents(session.id, 0);
        expect(replayed.map((r) => [r.seq, r.room_seq])).toEqual([
          [1, 1],
          [2, 2],
        ]);
        expect(received.map((f) => f.roomSeq)).toEqual([1, 2]);
      } finally {
        removeRoomSubscriber(subscriber);
      }
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes one SSE frame in a single res.write call', () => {
    const writes: string[] = [];
    const res = {
      writableEnded: false,
      write(chunk: string) {
        writes.push(chunk);
        return true;
      },
    } as unknown as ServerResponse;

    writeSseFrame(res, {
      runId: 'r-1',
      seq: 3,
      roomSeq: 12,
      event: { type: 'text_delta', delta: 'hello' },
    });

    expect(writes).toHaveLength(1);
    expect(writes[0]).toBe(
      `id: 12\ndata: ${JSON.stringify({
        runId: 'r-1',
        seq: 3,
        roomSeq: 12,
        event: { type: 'text_delta', delta: 'hello' },
      })}\n\n`,
    );
  });
});
