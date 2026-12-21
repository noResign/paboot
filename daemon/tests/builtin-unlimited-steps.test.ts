import { describe, expect, it } from 'vitest';
import type { LlmProvider, LlmRequest } from '../src/llm/types';
import type { AgentContextAssembly } from '../src/runtimes/builtin/context/assembly';
import { AgentKernel } from '../src/runtimes/builtin/kernel/agent';
import type { TranscriptStore } from '../src/runtimes/builtin/transcript/store';
import type { TokenCalibrator } from '../src/runtimes/builtin/tokens';
import type {
  AgentRunContext,
  ToolCallRequest,
  ToolDescriptor,
  ToolResult,
} from '../src/runtimes/builtin/types';

/**
 * The shipped default uses a high step circuit-breaker (`maxSteps: 1000`) with
 * uncapped tool calls (`maxToolCalls: null`), and `builtin.json` accepts `null`
 * or `0` to lift either ceiling completely. These tests pin both halves —
 * unlimited when unset, and clean wrap-up when capped.
 */

const READ_TOOL: ToolDescriptor = {
  name: 'Read',
  title: 'Read',
  description: 'read a file',
  inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
  source: { kind: 'native', id: 'builtin' },
  sideEffect: 'read',
  concurrencySafe: true,
};

function fakeTranscript(): TranscriptStore {
  let seq = 0;
  return {
    getOrCreateThread: () => ({ id: 't-1', sessionId: 's-1', agentId: 'builtin' }),
    getThread: () => undefined,
    append: (input: Record<string, unknown>) => {
      seq += 1;
      return { ...input, id: seq, seq };
    },
    list: () => [],
    latestContext: () => null,
    appendCompaction: () => ({}),
    listCompactions: () => [],
  } as unknown as TranscriptStore;
}

function assembly(): AgentContextAssembly {
  return {
    agentId: 'builtin',
    presetId: 'builtin-default',
    presetVersion: 1,
    contextVersion: 'ctx-1',
    system: {
      stableText: 'stable',
      dynamicText: '',
      text: 'SYSTEM',
      sections: [],
      omitted: [],
      overBudget: false,
      version: 'sys-1',
    },
    runtimeContext: {
      text: '',
      contributions: [],
      omitted: [],
      overBudget: false,
      version: 'rt-1',
    },
  } as unknown as AgentContextAssembly;
}

function calibrator(): TokenCalibrator {
  return { measure: (text: string) => text.length, observe: () => undefined, currentFactor: 1 } as unknown as TokenCalibrator;
}

/** One tool call per step until `stopAfter`, then a plain text finish. */
function steppingProvider(requests: LlmRequest[], stopAfter = Number.POSITIVE_INFINITY): LlmProvider {
  return {
    id: 'fake',
    kind: 'openai',
    available: true,
    async *stream(request) {
      requests.push(request);
      const step = requests.length;
      // A wrap-up step arrives with `tools: []`; answer it with prose.
      if (step > stopAfter || (request.tools ?? []).length === 0) {
        yield { type: 'text_delta', text: 'done' };
        yield { type: 'finish', reason: 'stop' };
        return;
      }
      yield { type: 'tool_call_start', index: 0, id: `call-${step}`, name: 'Read' };
      yield { type: 'tool_call_delta', index: 0, argsDelta: '{"path":"a.ts"}' };
      yield { type: 'finish', reason: 'tool_calls' };
    },
    async complete() {
      throw new Error('not used');
    },
  } as unknown as LlmProvider;
}

const executor = {
  executeBatch: async (calls: readonly ToolCallRequest[]): Promise<ToolResult[]> =>
    calls.map(() => ({ content: 'ok', isError: false })),
  execute: async (): Promise<ToolResult> => ({ content: 'ok', isError: false }),
};

function agentContext(overrides: Partial<AgentRunContext['budget']> = {}): AgentRunContext {
  return {
    runId: 'r-1',
    sessionId: 's-1',
    actor: { id: 'builtin', name: 'Builtin', role: 'assistant' },
    workspace: { id: 'w-1', name: 'w', family: 'dev' },
    cwd: '/tmp',
    extraDirs: [],
    pathPolicy: { mode: 'local', grants: [], denyRoots: [] },
    permissionMode: 'ask',
    signal: new AbortController().signal,
    budget: { maxSteps: null, maxToolCalls: null, ...overrides },
    eventSink: { emit: () => undefined },
    permissionBroker: { request: async () => ({ status: 'allowed' }) },
  } as unknown as AgentRunContext;
}

function kernelFor(provider: LlmProvider): AgentKernel {
  return new AgentKernel({
    provider,
    model: 'fake-1',
    modelSnapshot: { provider: 'fake', model: 'fake-1', supportsTools: true, supportsImages: false },
    threadId: 't-1',
    transcript: fakeTranscript(),
    toolDescriptors: [READ_TOOL],
    toolExecutor: executor as never,
    assembleContext: async () => assembly(),
    tokenCalibrator: calibrator(),
  });
}

describe('builtin step budget', () => {
  it('keeps going past 200 steps when the ceiling is unset', async () => {
    const requests: LlmRequest[] = [];
    const result = await kernelFor(steppingProvider(requests, 250)).run(agentContext());

    expect(result).toEqual({ status: 'succeeded', error: null });
    // 250 tool-call steps plus the final prose step.
    expect(requests).toHaveLength(251);
  });

  it('stops at the ceiling a deployment sets, wrapped up instead of looping', async () => {
    const requests: LlmRequest[] = [];
    const result = await kernelFor(steppingProvider(requests)).run(agentContext({ maxSteps: 3 }));

    expect(result).toEqual({ status: 'succeeded', error: null });
    // 3 model calls: the third already runs tool-free as the wrap-up step, so
    // the run ends with prose instead of a `budget_exceeded` hard failure.
    expect(requests).toHaveLength(3);
    expect(requests[2]?.tools ?? []).toEqual([]);
  });

  it('still treats a tool-call ceiling as a wrap-up, not a hard failure', async () => {
    const requests: LlmRequest[] = [];
    const result = await kernelFor(steppingProvider(requests, 2)).run(
      agentContext({ maxToolCalls: 2 }),
    );

    expect(result).toEqual({ status: 'succeeded', error: null });
    // 2 tool steps, then one wrap-up step with no tools offered.
    expect(requests).toHaveLength(3);
    expect(requests[2]?.tools ?? []).toEqual([]);
  });

  it('terminates if a model keeps emitting tool calls during a tool-budget wrap-up with no step ceiling', async () => {
    const requests: LlmRequest[] = [];
    const stubbornProvider: LlmProvider = {
      id: 'fake',
      kind: 'openai',
      available: true,
      async *stream(request) {
        requests.push(request);
        const step = requests.length;
        yield { type: 'tool_call_start', index: 0, id: `call-${step}`, name: 'Read' };
        yield { type: 'tool_call_delta', index: 0, argsDelta: '{"path":"a.ts"}' };
        yield { type: 'finish', reason: 'tool_calls' };
      },
      async complete() {
        throw new Error('not used');
      },
    } as unknown as LlmProvider;

    const result = await kernelFor(stubbornProvider).run(
      agentContext({ maxSteps: null, maxToolCalls: 2 }),
    );

    expect(result).toEqual({ status: 'failed', error: 'agent budget exceeded: tool_calls' });
    // 2 allowed tool steps + 1 wrap-up attempt that still tried to call a tool.
    expect(requests).toHaveLength(3);
  });
});
