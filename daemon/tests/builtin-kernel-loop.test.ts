import { describe, expect, it } from 'vitest';
import { applyDoomLoopNote, createDoomLoopState } from '../src/runtimes/builtin/kernel/doom-loop';
import {
  afterStepBudgetExceeded,
  createRunLoopState,
  decideStepGate,
} from '../src/runtimes/builtin/kernel/loop-state';
import {
  composeSystemPrompt,
  FINAL_STEP_WRAP_UP_NOTE,
} from '../src/runtimes/builtin/kernel/prompt';
import type { AgentContextAssembly } from '../src/runtimes/builtin/context/assembly';
import type { AgentBudget, AgentBudgetUsage } from '../src/runtimes/builtin/types';
import type { ToolResult } from '../src/runtimes/builtin/tools/types';

function budget(partial: Partial<AgentBudget> = {}): AgentBudget {
  return { maxSteps: null, maxToolCalls: null, ...partial };
}

function usage(partial: Partial<AgentBudgetUsage> = {}): AgentBudgetUsage {
  return {
    steps: 0,
    toolCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    startedAt: 0,
    ...partial,
  };
}

function toolResult(partial: Partial<ToolResult> = {}): ToolResult {
  return { content: 'failed body', isError: true, ...partial };
}

describe('kernel step gate', () => {
  it('starts with zeroed usage and a clean context cache', () => {
    const state = createRunLoopState();
    expect(state.usage.steps).toBe(0);
    expect(state.usage.toolCalls).toBe(0);
    expect(state.contextDirty).toBe(true);
    expect(state.cachedContext).toBeNull();
    expect(state.doomLoop.exactFailureCounts.size).toBe(0);
  });

  it('cancels before checking budgets when the signal is already aborted', () => {
    expect(decideStepGate(true, budget({ maxSteps: 0 }), usage({ steps: 1 }))).toEqual({
      kind: 'cancelled',
    });
  });

  it('fails when steps or non-tool budgets are exhausted', () => {
    expect(decideStepGate(false, budget({ maxSteps: 2 }), usage({ steps: 2 }))).toEqual({
      kind: 'failed',
      exhausted: 'steps',
    });
    expect(
      decideStepGate(false, budget({ maxInputTokens: 10 }), usage({ inputTokens: 10 })),
    ).toEqual({ kind: 'failed', exhausted: 'input_tokens' });
    expect(
      decideStepGate(false, budget({ deadlineAt: Date.now() - 1 }), usage()),
    ).toEqual({ kind: 'failed', exhausted: 'deadline' });
  });

  it('allows a tool-free wrap-up step when only tool_calls ran out and steps remain', () => {
    expect(
      decideStepGate(false, budget({ maxSteps: 3, maxToolCalls: 1 }), usage({ steps: 1, toolCalls: 1 })),
    ).toEqual({ kind: 'proceed', finalStepWrapUp: true });
    expect(
      decideStepGate(false, budget({ maxSteps: null, maxToolCalls: 1 }), usage({ toolCalls: 1 })),
    ).toEqual({ kind: 'proceed', finalStepWrapUp: true });
  });

  it('reserves the last allowed step for wrap-up when the step cap is at least 2', () => {
    expect(decideStepGate(false, budget({ maxSteps: 3 }), usage({ steps: 2 }))).toEqual({
      kind: 'proceed',
      finalStepWrapUp: true,
    });
    expect(decideStepGate(false, budget({ maxSteps: 3 }), usage({ steps: 1 }))).toEqual({
      kind: 'proceed',
      finalStepWrapUp: false,
    });
    expect(decideStepGate(false, budget({ maxSteps: 1 }), usage({ steps: 0 }))).toEqual({
      kind: 'proceed',
      finalStepWrapUp: false,
    });
  });

  it('defers tool_calls checks to the tool loop unless the step is a wrap-up step', () => {
    const b = budget({ maxSteps: 5, maxToolCalls: 2 });
    const u = usage({ steps: 1, toolCalls: 2 });
    // tool_calls exhaustion without a wrap-up step is handled per call in the serial loop.
    expect(afterStepBudgetExceeded(b, u, false)).toBeNull();
    // On a wrap-up step, tool_calls is fatal after the step instead of running tools.
    expect(afterStepBudgetExceeded(b, u, true)).toBe('tool_calls');
    expect(afterStepBudgetExceeded(b, usage({ inputTokens: 10 }), true)).toBeNull();
    expect(afterStepBudgetExceeded(budget({ maxInputTokens: 5 }), usage({ inputTokens: 5 }), true)).toBe(
      'input_tokens',
    );
  });
});

describe('doom loop detector', () => {
  it('adds an exact-call note on the third identical failure', () => {
    const state = createDoomLoopState();
    const first = applyDoomLoopNote('Read', '{"path":"a"}', toolResult(), state);
    expect(first.content).toBe('failed body');
    const second = applyDoomLoopNote('Read', '{"path":"a"}', toolResult(), state);
    expect(second.content).toBe('failed body');
    const third = applyDoomLoopNote('Read', '{"path":"a"}', toolResult(), state);
    expect(third.content).toContain('This exact Read call has failed 3 times in a row.');
    expect(third.isError).toBe(true);
  });

  it('resets the exact-failure streak on success or interruption', () => {
    const state = createDoomLoopState();
    applyDoomLoopNote('Read', '{"path":"a"}', toolResult(), state);
    applyDoomLoopNote('Read', '{"path":"a"}', toolResult(), state);
    applyDoomLoopNote('Read', '{"path":"a"}', toolResult({ isError: false, content: 'ok' }), state);
    const afterSuccess = applyDoomLoopNote('Read', '{"path":"a"}', toolResult(), state);
    expect(afterSuccess.content).toBe('failed body');

    applyDoomLoopNote('Read', '{"path":"b"}', toolResult(), state);
    applyDoomLoopNote('Read', '{"path":"b"}', toolResult(), state);
    applyDoomLoopNote('Read', '{"path":"b"}', toolResult({ interrupted: true }), state);
    const afterInterrupt = applyDoomLoopNote('Read', '{"path":"b"}', toolResult(), state);
    expect(afterInterrupt.content).toBe('failed body');
  });

  it('adds a consecutive-error note once an error streak reaches 4 steps', () => {
    const state = createDoomLoopState();
    state.consecutiveErrorSteps = 4;
    const note = applyDoomLoopNote('Grep', '{}', toolResult(), state);
    expect(note.content).toContain('Multiple consecutive tool steps failed.');
  });

  it('prefers the exact-call note when both thresholds are reached', () => {
    const state = createDoomLoopState();
    state.consecutiveErrorSteps = 4;
    applyDoomLoopNote('Grep', '{}', toolResult(), state);
    applyDoomLoopNote('Grep', '{}', toolResult(), state);
    const note = applyDoomLoopNote('Grep', '{}', toolResult(), state);
    expect(note.content).toContain('This exact Grep call has failed 3 times in a row.');
    expect(note.content).not.toContain('Multiple consecutive tool steps failed.');
  });
});

describe('system prompt composition', () => {
  const context = {
    system: { stableText: 'stable', dynamicText: 'dynamic', tailText: 'tail', text: 'legacy' },
    runtimeContext: { text: 'runtime' },
  } as unknown as AgentContextAssembly;

  it('appends the wrap-up note to both system text and dynamic parts without changing the stable cache block', () => {
    const { systemText, systemParts } = composeSystemPrompt(context, null, true);
    expect(systemText).toContain(FINAL_STEP_WRAP_UP_NOTE);
    expect(systemParts[0]).toEqual({ text: 'stable\n\nruntime\n\ntail', cache: true });
    expect(systemParts[1]?.text).toContain(FINAL_STEP_WRAP_UP_NOTE);
    expect(systemParts[1]?.cache).toBeUndefined();
  });

  it('omits the wrap-up note on normal steps and keeps the summary in the dynamic part', () => {
    const { systemText, systemParts } = composeSystemPrompt(context, 'earlier', false);
    expect(systemText).not.toContain(FINAL_STEP_WRAP_UP_NOTE);
    expect(systemText).toContain('## Earlier conversation summary\nearlier');
    expect(systemParts).toHaveLength(2);
    expect(systemParts[1]?.text).toContain('## Earlier conversation summary\nearlier');
  });
});
