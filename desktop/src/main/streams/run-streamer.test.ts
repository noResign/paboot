import { describe, expect, it } from 'vitest';
import { RunStreamer, type StreamerDeps } from './run-streamer';
import type { StreamEvent } from '../../shared/ipc';

/** A 200 SSE response whose body is `text`, then closes. */
function sse(text: string): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function frame(runId: string, seq: number, event: unknown): string {
  return `id: ${seq}\ndata: ${JSON.stringify({ runId, seq, event })}\n\n`;
}

describe('RunStreamer initial attach', () => {
  it('retries a transient connection before surfacing a daemon error', async () => {
    let calls = 0;
    const client = {
      open: async () => {
        calls += 1;
        if (calls === 1) throw new Error('temporary network reset');
        return sse(
          frame('r-1', 1, { type: 'status', label: 'starting' }) +
            frame('r-1', 2, { type: 'status', label: 'succeeded', terminal: true }),
        );
      },
    } as unknown as StreamerDeps['client'];
    const events: StreamEvent[] = [];
    const sleeps: number[] = [];
    const deps: StreamerDeps = {
      client,
      emit: (event) => events.push(event),
      probeRunActive: async () => false,
      fetchEvents: async () => [],
      now: () => 0,
      random: () => 0,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      finished: () => {},
    };

    const result = await new RunStreamer('run-retry', deps).start({
      kind: 'attach',
      streamId: 'run-retry',
      connectionId: 'c1',
      runId: 'r-1',
      after: null,
    });

    expect(result).toMatchObject({ ok: true, streamId: 'run-retry' });
    expect(calls).toBe(2);
    expect(sleeps).toHaveLength(1);
    expect(events.some((event) => event.kind === 'done' && event.outcome === 'giveup')).toBe(false);
    expect(events.some((event) => event.kind === 'done' && event.outcome === 'finished')).toBe(true);
  });
});
