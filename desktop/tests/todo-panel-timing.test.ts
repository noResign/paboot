import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Guard for the todo strip's "no flash" rule.
 *
 * Both halves are invisible to a unit test — they are *where* a value is read,
 * not what it computes — and both are easy to undo by accident while tidying up
 * ("this belongs in an effect"). The failure they prevent is user-visible: a
 * dismissed strip reappearing for a frame, which reads as the app ignoring the
 * user's click.
 */
const TRANSCRIPT = resolve(import.meta.dirname, '../src/renderer/src/features/chat/Transcript.tsx');
const RUN_TRACE = resolve(import.meta.dirname, '../src/renderer/src/features/chat/RunTrace.tsx');
const VIEW = resolve(import.meta.dirname, '../src/renderer/src/features/chat/ChatView.tsx');

function source(path: string): string {
  return readFileSync(path, 'utf8');
}

describe('inline per-run steps checklist', () => {
  it('mounts task steps inline inside RunTrace instead of a floating session-wide TodoPanel', () => {
    const viewCode = source(VIEW);
    expect(viewCode).not.toMatch(/<TodoPanel\b/);

    const transcriptCode = source(TRANSCRIPT);
    expect(transcriptCode).toMatch(/todos=\{message\.todos\}/);

    const traceCode = source(RUN_TRACE);
    expect(traceCode).toMatch(/TraceStepsCard/);
    expect(traceCode).toMatch(/TraceStepsPill/);
  });
});
