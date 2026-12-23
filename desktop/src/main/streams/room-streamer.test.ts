import { describe, expect, it } from 'vitest';
import { RoomStreamer, type RoomStreamerDeps } from './room-streamer';
import type { RoomStreamSpec, StreamEvent } from '../../shared/ipc';

function frame(runId: string, seq: number, event: unknown): string {
  return `id: ${seq}\ndata: ${JSON.stringify({ runId, seq, event })}\n\n`;
}

describe('RoomStreamer startup', () => {
  it('resolves once headers arrive, without waiting for the long-lived stream to end', async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(value) {
        controller = value;
        value.enqueue(
          new TextEncoder().encode(
            frame('r1', 1, { type: 'status', label: 'starting', runtime: 'claude' }),
          ),
        );
        // Deliberately stay open: a real room stream runs until the socket dies.
      },
    });
    const client = {
      open: async () => new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    } as unknown as RoomStreamerDeps['client'];
    const events: StreamEvent[] = [];
    const streamer = new RoomStreamer('room-1', {
      client,
      emit: (event) => events.push(event),
      sleep: async () => {},
      now: () => 0,
      finished: () => {},
    });
    const spec: RoomStreamSpec = {
      kind: 'room',
      streamId: 'room-1',
      connectionId: 'c1',
      sessionId: 's1',
      after: null,
    };

    const result = await Promise.race([
      streamer.start(spec),
      new Promise<{ ok: 'timeout' }>((resolve) => setTimeout(() => resolve({ ok: 'timeout' }), 100)),
    ]);

    expect(result).toMatchObject({ ok: true, streamId: 'room-1' });
    expect(events.some((event) => event.kind === 'frames')).toBe(true);
    streamer.cancel();
    controller.close();
  });

  it('retries a transient first connection instead of reporting the daemon offline', async () => {
    let calls = 0;
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const client = {
      open: async () => {
        calls += 1;
        if (calls === 1) throw new Error('temporary network reset');
        const body = new ReadableStream<Uint8Array>({
          start(value) {
            controller = value;
          },
        });
        return new Response(body, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    } as unknown as RoomStreamerDeps['client'];
    const sleeps: number[] = [];
    const streamer = new RoomStreamer('room-retry', {
      client,
      emit: () => {},
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      now: () => 0,
      finished: () => {},
    });

    const result = await streamer.start({
      kind: 'room',
      streamId: 'room-retry',
      connectionId: 'c1',
      sessionId: 's1',
      after: null,
    });

    expect(result).toMatchObject({ ok: true, streamId: 'room-retry' });
    expect(calls).toBe(2);
    expect(sleeps).toHaveLength(1);
    streamer.cancel();
    controller.close();
  });

  it('does not retry a definitive authorization failure', async () => {
    let calls = 0;
    const client = {
      open: async () => {
        calls += 1;
        return new Response(null, { status: 401 });
      },
    } as unknown as RoomStreamerDeps['client'];
    const streamer = new RoomStreamer('room-denied', {
      client,
      emit: () => {},
      sleep: async () => {
        throw new Error('authorization failures must not retry');
      },
      now: () => 0,
      finished: () => {},
    });

    const result = await streamer.start({
      kind: 'room',
      streamId: 'room-denied',
      connectionId: 'c1',
      sessionId: 's1',
      after: null,
    });

    expect(result).toMatchObject({ ok: false, httpCode: 401 });
    expect(calls).toBe(1);
  });

  it('batches bursts of text_delta frames across read chunks and flushes immediately on non-delta boundaries', async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(value) {
        controller = value;
      },
    });
    const client = {
      open: async () => new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    } as unknown as RoomStreamerDeps['client'];
    const frameBatches: number[] = [];
    const streamer = new RoomStreamer('room-batch', {
      client,
      emit: (event) => {
        if (event.kind === 'frames') frameBatches.push(event.frames.length);
      },
      sleep: async () => {},
      now: () => 0,
      finished: () => {},
    });

    const result = await streamer.start({
      kind: 'room',
      streamId: 'room-batch',
      connectionId: 'c1',
      sessionId: 's1',
      after: null,
    });
    expect(result).toMatchObject({ ok: true });

    const enc = new TextEncoder();
    // Enqueue three separate read chunks of text_delta within the same flush window,
    // followed by a terminal status frame that must flush everything together.
    controller.enqueue(enc.encode(frame('r1', 1, { type: 'text_delta', delta: 'a' })));
    controller.enqueue(enc.encode(frame('r1', 2, { type: 'text_delta', delta: 'b' })));
    controller.enqueue(enc.encode(frame('r1', 3, { type: 'text_delta', delta: 'c' })));
    controller.enqueue(enc.encode(frame('r1', 4, { type: 'status', label: 'succeeded', terminal: true })));

    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(frameBatches).toEqual([4]);
    streamer.cancel();
    controller.close();
  });
});
