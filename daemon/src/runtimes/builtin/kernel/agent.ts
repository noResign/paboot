import type { ModelPrice } from '../../../llm/catalog.js';
import { sanitizeErrorMessage } from '../../../llm/errors.js';
import type {
  FinishReason,
  LlmMessage,
  LlmProvider,
  LlmRequest,
  LlmSystemPart,
  ToolSchema,
  Usage,
} from '../../../llm/types.js';
import type { NativeCompaction } from '../../../types/transcript.js';
import type { AgentContextAssembly } from '../context/assembly.js';
import {
  findKeepBoundary,
  planCompaction,
  type CompactionPlan,
  type CompactionSettings,
} from '../compact.js';
import type { TranscriptStore } from '../transcript/store.js';
import {
  renderTranscriptMessages,
  type TranscriptImageResolver,
  type TranscriptToolImageResolver,
} from '../transcript/render.js';
import type {
  AgentEventSink,
  AgentRunContext,
  ModelSnapshot,
  ToolDescriptor,
} from '../types.js';
import type { ToolExecutor } from '../tools/executor.js';
import type { ToolResult } from '../tools/types.js';
import { estimateRequestTokens, type TokenCalibrator } from '../tokens.js';
import { mayMutateContext } from './context-invalidation.js';
import { applyDoomLoopNote } from './doom-loop.js';
import {
  afterStepBudgetExceeded,
  createRunLoopState,
  decideStepGate,
  type RunLoopState,
} from './loop-state.js';
import { composeSystemPrompt, withRuntimeContext } from './prompt.js';
import {
  buildStepRequest,
  parseToolInput,
  readErrorCode,
  toToolSchema,
} from './request.js';
import { consumeAssistantStream, type AssistantStreamResult } from './stream.js';
import { costOfUsage, wireUsage } from './usage.js';

/** One model step, exposed for the live debug page (no persistence). */
export interface KernelStepDebugRecord {
  runId: string;
  step: number;
  provider: string;
  model: string;
  request: LlmRequest;
  context: AgentContextAssembly;
  estimatedTokens: number;
}

/** Outcome of one model step, recorded after the stream settles. */
export interface KernelStepDebugResult {
  runId: string;
  step: number;
  status: 'ok' | 'error' | 'cancelled';
  durationMs: number;
  finishReason?: FinishReason;
  rawFinishReason?: string;
  usage?: Usage | null;
  textChars: number;
  reasoningChars: number;
  toolCallCount: number;
  /** Short assistant text preview; never the full response. */
  preview?: string;
  error?: { code?: string; message: string };
}

export interface AgentKernelDeps {
  provider: LlmProvider;
  model: string;
  modelSnapshot: ModelSnapshot;
  reasoningEffort?: LlmRequest['reasoningEffort'];
  threadId: string;
  transcript: TranscriptStore;
  toolDescriptors: readonly ToolDescriptor[];
  toolExecutor: ToolExecutor;
  assembleContext: (tools: readonly ToolDescriptor[]) => Promise<AgentContextAssembly>;
  /** Learns this model's real token density from provider usage. */
  tokenCalibrator: TokenCalibrator;
  /** Automatic history compaction; omit to disable. */
  compaction?: {
    settings: CompactionSettings;
    /** Window used when the provider catalogue has no contextWindow. */
    contextWindow: number;
    /** Persist a summary for one plan; null keeps the history uncompacted. */
    summarize: (
      plan: CompactionPlan,
      previous: NativeCompaction | null,
      signal: AbortSignal,
    ) => Promise<NativeCompaction | null>;
  };
  resolveImage?: TranscriptImageResolver;
  resolveToolImage?: TranscriptToolImageResolver;
  /** [debug] Debug observability; failures never break the run. */
  debugStep?: (record: KernelStepDebugRecord) => void;
  debugStepResult?: (result: KernelStepDebugResult) => void;
}

export interface AgentKernelResult {
  status: 'succeeded' | 'failed' | 'cancelled';
  error: string | null;
}

/** One turn of the builtin agent: model steps + tool execution until stop. */
export class AgentKernel {
  constructor(private readonly deps: AgentKernelDeps) {}

  async run(agent: AgentRunContext): Promise<AgentKernelResult> {
    const state = createRunLoopState();
    const descriptorByName = new Map(
      this.deps.toolDescriptors.map((descriptor) => [descriptor.name, descriptor]),
    );
    const toolSchemas = this.deps.modelSnapshot.supportsTools
      ? this.deps.toolDescriptors.map(toToolSchema)
      : [];
    const price = this.deps.modelSnapshot.price;

    try {
      for (;;) {
        const gate = decideStepGate(agent.signal.aborted, agent.budget, state.usage);
        if (gate.kind === 'cancelled') {
          emitTurnEnd(agent.eventSink, 'cancelled');
          return { status: 'cancelled', error: 'cancelled' };
        }
        if (gate.kind === 'failed') {
          emitTurnEnd(agent.eventSink, `budget_exceeded:${gate.exhausted}`);
          return { status: 'failed', error: `agent budget exceeded: ${gate.exhausted}` };
        }
        const finalStepWrapUp = gate.finalStepWrapUp;

        const context = await this.resolveContext(state);
        const activeTools: ToolSchema[] = finalStepWrapUp ? [] : toolSchemas;
        const loaded = await this.loadMessages(
          context,
          activeTools,
          state.lastContextTokens,
          agent.signal,
        );
        const messages = loaded.messages;
        const { systemText, systemParts } = composeSystemPrompt(
          context,
          loaded.summary,
          finalStepWrapUp,
        );

        if (loaded.compacted) {
          agent.eventSink.emit({
            type: 'context_compacted',
            beforeTokens: loaded.compacted.beforeTokens,
            afterTokens: loaded.compacted.afterTokens,
          });
        }

        agent.eventSink.emit({
          type: 'status',
          label: 'working',
          model: `${this.deps.provider.id}:${this.deps.model}`,
          sessionId: agent.sessionId ?? null,
          runtime: 'builtin',
        });

        const step = await this.runModelStep(agent, state, price, {
          context,
          messages,
          activeTools,
          systemText,
          systemParts,
        });

        if (step.toolCalls.length === 0) {
          this.emitFinalUsage(agent, state, step.finishReason);
          emitTurnEnd(agent.eventSink, step.finishReason);
          return { status: 'succeeded', error: null };
        }

        const early = await this.executeToolCalls(
          agent,
          state,
          step,
          descriptorByName,
          finalStepWrapUp,
        );
        if (early) return early;
      }
    } catch (error) {
      if (agent.signal.aborted) {
        emitTurnEnd(agent.eventSink, 'cancelled');
        return { status: 'cancelled', error: 'cancelled' };
      }
      return {
        status: 'failed',
        error: sanitizeErrorMessage(error instanceof Error ? error.message : String(error)),
      };
    }
  }

  /** Reuse assembled context across pure-read steps to keep the prompt prefix cache-stable. */
  private async resolveContext(state: RunLoopState): Promise<AgentContextAssembly> {
    if (!state.cachedContext || state.contextDirty) {
      state.cachedContext = await this.deps.assembleContext(this.deps.toolDescriptors);
      state.contextDirty = false;
    }
    return state.cachedContext;
  }

  /** Build, snapshot, stream and persist one model step; account its usage. */
  private async runModelStep(
    agent: AgentRunContext,
    state: RunLoopState,
    price: ModelPrice | undefined,
    input: {
      context: AgentContextAssembly;
      messages: LlmMessage[];
      activeTools: ToolSchema[];
      systemText: string;
      systemParts: LlmSystemPart[];
    },
  ): Promise<AssistantStreamResult> {
    const request: LlmRequest = buildStepRequest({
      providerId: this.deps.provider.id,
      model: this.deps.model,
      modelSnapshot: this.deps.modelSnapshot,
      reasoningEffort: this.deps.reasoningEffort,
      systemText: input.systemText,
      systemParts: input.systemParts,
      messages: input.messages,
      tools: input.activeTools,
      signal: agent.signal,
    });
    const requestEstimate = estimateRequestTokens({
      system: input.systemText,
      messages: input.messages,
      tools: input.activeTools,
    });
    // [debug] snapshot the exact model request for the live page
    const stepNumber = state.usage.steps + 1;
    if (this.deps.debugStep) {
      try {
        this.deps.debugStep({
          runId: agent.runId,
          step: stepNumber,
          provider: this.deps.provider.id,
          model: this.deps.model,
          request,
          context: input.context,
          estimatedTokens: requestEstimate.tokens,
        });
      } catch {
        // Debug capture must never break the model call.
      }
    }

    const startedAt = Date.now();
    let step: AssistantStreamResult;
    try {
      step = await consumeAssistantStream(this.deps.provider.stream(request), agent.eventSink);
    } catch (err) {
      this.emitStepResult({
        runId: agent.runId,
        step: stepNumber,
        status: agent.signal.aborted ? 'cancelled' : 'error',
        durationMs: Date.now() - startedAt,
        textChars: 0,
        reasoningChars: 0,
        toolCallCount: 0,
        error: {
          ...(readErrorCode(err) ? { code: readErrorCode(err) } : {}),
          message: sanitizeErrorMessage(err instanceof Error ? err.message : String(err)),
        },
      });
      throw err;
    }
    this.emitStepResult({
      runId: agent.runId,
      step: stepNumber,
      status: 'ok',
      durationMs: Date.now() - startedAt,
      finishReason: step.finishReason,
      ...(step.rawFinishReason ? { rawFinishReason: step.rawFinishReason } : {}),
      usage: step.usage,
      textChars: step.text.length,
      reasoningChars: step.reasoning.length,
      toolCallCount: step.toolCalls.length,
      ...(step.text ? { preview: step.text.slice(0, 500) } : {}),
    });
    state.usage.steps += 1;
    let stepCostUsd: number | null = null;
    if (step.usage) {
      stepCostUsd = this.accountStepUsage(agent, state, step, requestEstimate, price);
    }
    this.appendAssistantStep(agent, state, step, stepCostUsd);
    return step;
  }

  /** Fold one step's usage into run totals, calibrate tokens, emit the context indicator. */
  private accountStepUsage(
    agent: AgentRunContext,
    state: RunLoopState,
    step: AssistantStreamResult,
    requestEstimate: ReturnType<typeof estimateRequestTokens>,
    price: ModelPrice | undefined,
  ): number | null {
    const usage = step.usage;
    if (!usage) return null;
    let stepCostUsd: number | null = null;
    state.hasUsage = true;
    state.usage.inputTokens += usage.inputTokens;
    state.usage.outputTokens += usage.outputTokens;
    state.totalUsage.inputTokens += usage.inputTokens;
    state.totalUsage.outputTokens += usage.outputTokens;
    if (usage.cacheReadTokens !== undefined) {
      state.totalUsage.cacheReadTokens =
        (state.totalUsage.cacheReadTokens ?? 0) + usage.cacheReadTokens;
    }
    if (usage.cacheWriteTokens !== undefined) {
      state.totalUsage.cacheWriteTokens =
        (state.totalUsage.cacheWriteTokens ?? 0) + usage.cacheWriteTokens;
    }
    stepCostUsd = costOfUsage(usage, price);
    if (stepCostUsd !== null) {
      state.usage.costUsd += stepCostUsd;
      state.sawCost = true;
    }
    const factorBefore = this.deps.tokenCalibrator.currentFactor;
    this.deps.tokenCalibrator.observe(
      step.contextTokens ??
        usage.inputTokens +
          (usage.cacheReadTokens ?? 0) +
          (usage.cacheWriteTokens ?? 0),
      requestEstimate,
    );
    if (Math.abs(this.deps.tokenCalibrator.currentFactor - factorBefore) > 1e-6) {
      state.contextDirty = true;
    }
    // Mid-run we refresh only the context indicator. The usage line is the
    // run's final total, emitted once when the turn ends — the same timing
    // as Claude (result frame) and Codex (turn/completed), so the token
    // counter does not tick up while the agent is still calling tools.
    state.lastContextTokens = step.contextTokens ?? null;
    state.lastContextWindow = this.deps.modelSnapshot.contextWindow ?? null;
    agent.eventSink.emit({
      type: 'usage',
      usage: null,
      ...(step.contextTokens !== null
        ? { contextTokens: step.contextTokens, contextWindow: state.lastContextWindow }
        : {}),
    });
    return stepCostUsd;
  }

  /** Persist the assistant blocks of one model step into the transcript. */
  private appendAssistantStep(
    agent: AgentRunContext,
    state: RunLoopState,
    step: AssistantStreamResult,
    stepCostUsd: number | null,
  ): void {
    const assistantBlocks = [
      // Keep per-block reasoning first so signed Anthropic thinking blocks
      // precede text/tool_use with their original individual signatures.
      ...step.reasoningBlocks.map((block) => ({
        type: 'reasoning' as const,
        text: block.text,
        provider: this.deps.provider.id,
        ...(block.signature ? { signature: block.signature } : {}),
      })),
      ...(step.text ? [{ type: 'text' as const, text: step.text }] : []),
      ...step.toolCalls.map((call) => ({
        type: 'tool_call' as const,
        id: call.id,
        name: call.name,
        arguments: call.arguments,
      })),
    ];
    if (assistantBlocks.length > 0) {
      this.deps.transcript.append({
        threadId: this.deps.threadId,
        role: 'assistant',
        blocks: assistantBlocks,
        source: { kind: 'model', provider: this.deps.provider.id, model: this.deps.model },
        runId: agent.runId,
        step: state.usage.steps,
        provider: this.deps.provider.id,
        model: this.deps.model,
        usage: step.usage
          ? { ...step.usage, ...(stepCostUsd === null ? {} : { costUsd: stepCostUsd }) }
          : undefined,
      });
    }
  }

  /** Emit the per-run cumulative usage line when the turn ends. */
  private emitFinalUsage(
    agent: AgentRunContext,
    state: RunLoopState,
    finishReason: FinishReason,
  ): void {
    agent.eventSink.emit({
      type: 'usage',
      usage: state.hasUsage ? wireUsage(state.totalUsage) : null,
      // The wire contract is a per-run cumulative cost, not this step's.
      costUsd: state.sawCost ? state.usage.costUsd : null,
      stopReason: finishReason,
      ...(state.lastContextTokens !== null ? { contextTokens: state.lastContextTokens } : {}),
      contextWindow: state.lastContextWindow,
    });
  }

  /**
   * Execute the tool calls of one step and persist their results.
   * Returns an early run result (failed/cancelled) or null to continue the loop.
   */
  private async executeToolCalls(
    agent: AgentRunContext,
    state: RunLoopState,
    step: AssistantStreamResult,
    descriptorByName: Map<string, ToolDescriptor>,
    finalStepWrapUp: boolean,
  ): Promise<AgentKernelResult | null> {
    const afterStepBudget = afterStepBudgetExceeded(
      agent.budget,
      state.usage,
      finalStepWrapUp,
    );
    if (afterStepBudget) {
      this.persistMissingToolResults(
        agent,
        step.toolCalls,
        `agent budget exceeded before tool execution: ${afterStepBudget}`,
        state.usage.steps,
      );
      emitTurnEnd(agent.eventSink, `budget_exceeded:${afterStepBudget}`);
      return { status: 'failed', error: `agent budget exceeded: ${afterStepBudget}` };
    }

    // Fast path: a fully parsed batch that fits the budget goes through the
    // executor once. Consecutive concurrency-safe reads run in parallel;
    // writes and shell commands act as serial barriers inside executeBatch.
    const parsedCalls = step.toolCalls.map((call) => parseToolInput(call.arguments));
    const toolCap = agent.budget.maxToolCalls;
    const batchFitsBudget =
      toolCap === null || toolCap - state.usage.toolCalls >= step.toolCalls.length;
    if (!agent.signal.aborted && batchFitsBudget && parsedCalls.every((parsed) => parsed.ok)) {
      state.usage.toolCalls += step.toolCalls.length;
      const calls = step.toolCalls.map((call, index) => ({
        id: call.id,
        name: call.name,
        input: (parsedCalls[index] as { ok: true; input: unknown }).input,
      }));
      const results = await this.deps.toolExecutor.executeBatch(calls, agent);
      let stepHadSuccess = false;
      for (let index = 0; index < results.length; index += 1) {
        const rawCall = step.toolCalls[index]!;
        const parsedCall = calls[index]!;
        const result = applyDoomLoopNote(
          rawCall.name,
          rawCall.arguments,
          results[index]!,
          state.doomLoop,
        );
        if (!result.isError) stepHadSuccess = true;
        if (
          !result.interrupted &&
          mayMutateContext(descriptorByName.get(rawCall.name), rawCall.name, parsedCall.input)
        ) {
          state.contextDirty = true;
        }
        this.appendToolResult(agent, parsedCall.id, result, state.usage.steps);
      }
      state.doomLoop.consecutiveErrorSteps = stepHadSuccess
        ? 0
        : state.doomLoop.consecutiveErrorSteps + 1;
      if (agent.signal.aborted || results.some((result) => result.interrupted)) {
        emitTurnEnd(agent.eventSink, 'cancelled');
        return { status: 'cancelled', error: 'cancelled' };
      }
      return null;
    }

    let serialHadSuccess = false;
    for (let index = 0; index < step.toolCalls.length; index += 1) {
      const call = step.toolCalls[index]!;
      if (agent.signal.aborted) {
        this.persistMissingToolResults(
          agent,
          step.toolCalls.slice(index),
          'run cancelled before this tool started',
          state.usage.steps,
        );
        emitTurnEnd(agent.eventSink, 'cancelled');
        return { status: 'cancelled', error: 'cancelled' };
      }
      if (toolCap !== null && state.usage.toolCalls >= toolCap) {
        this.persistMissingToolResults(
          agent,
          step.toolCalls.slice(index),
          'agent budget exceeded before tool execution: tool_calls',
          state.usage.steps,
        );
        if (agent.budget.maxSteps === null || state.usage.steps < agent.budget.maxSteps) {
          break;
        }
        emitTurnEnd(agent.eventSink, 'budget_exceeded:tool_calls');
        return { status: 'failed', error: 'agent budget exceeded: tool_calls' };
      }
      state.usage.toolCalls += 1;
      const parsed = parseToolInput(call.arguments);
      let result: ToolResult;
      if (!parsed.ok) {
        agent.eventSink.emit({
          type: 'tool_use',
          id: call.id,
          name: call.name,
          input: call.arguments,
        });
        result = {
          content: `invalid tool arguments JSON: ${parsed.error}`,
          isError: true,
        };
        agent.eventSink.emit({
          type: 'tool_result',
          toolUseId: call.id,
          content: result.content,
          isError: true,
        });
      } else {
        result = await this.deps.toolExecutor.execute(
          { id: call.id, name: call.name, input: parsed.input },
          agent,
        );
      }
      result = applyDoomLoopNote(call.name, call.arguments, result, state.doomLoop);
      if (!result.isError) serialHadSuccess = true;
      if (
        parsed.ok &&
        !result.interrupted &&
        mayMutateContext(descriptorByName.get(call.name), call.name, parsed.input)
      ) {
        state.contextDirty = true;
      }
      this.appendToolResult(agent, call.id, result, state.usage.steps);
      if (result.interrupted || agent.signal.aborted) {
        // The assistant message already contains every tool call in this
        // batch. Any call that never produced a result must still get one,
        // otherwise the next provider request rejects the transcript.
        this.persistMissingToolResults(
          agent,
          step.toolCalls.slice(index + 1),
          'run cancelled before this tool started',
          state.usage.steps,
        );
        emitTurnEnd(agent.eventSink, 'cancelled');
        return { status: 'cancelled', error: 'cancelled' };
      }
    }
    state.doomLoop.consecutiveErrorSteps = serialHadSuccess
      ? 0
      : state.doomLoop.consecutiveErrorSteps + 1;
    return null;
  }

  /** [debug] Record the step outcome; a broken sink never affects the run. */
  private emitStepResult(result: KernelStepDebugResult): void {
    if (!this.deps.debugStepResult) return;
    try {
      this.deps.debugStepResult(result);
    } catch {
      // Debug capture must never break the run.
    }
  }

  private renderOptions(prune?: {
    pruneToolResultsThroughSeq: number;
    toolResultKeepBytes: number;
  }): Parameters<typeof renderTranscriptMessages>[1] {
    return {
      supportsImages: this.deps.modelSnapshot.supportsImages,
      provider: this.deps.provider.id,
      ...(this.deps.resolveImage ? { resolveImage: this.deps.resolveImage } : {}),
      ...(this.deps.resolveToolImage ? { resolveToolImage: this.deps.resolveToolImage } : {}),
      ...(prune ?? {}),
    };
  }

  /**
   * Load the transcript for the next model call, compacting it first when the
   * context is near the window. Compaction is best-effort and mutates only the
   * compaction table; the raw transcript stays append-only.
   */
  private async loadMessages(
    context: AgentContextAssembly,
    tools: readonly ToolSchema[],
    lastContextTokens: number | null,
    signal: AbortSignal,
  ): Promise<{
    messages: LlmMessage[];
    summary: string | null;
    compacted?: { beforeTokens: number; afterTokens: number };
  }> {
    const compaction = this.deps.compaction;
    if (!compaction) {
      return {
        messages: await renderTranscriptMessages(
          this.deps.transcript.list(this.deps.threadId),
          this.renderOptions(),
        ),
        summary: null,
      };
    }

    const read = async (boundary: number, pruneThrough: number | null): Promise<LlmMessage[]> => {
      const list = this.deps.transcript.list(this.deps.threadId, boundary);
      return renderTranscriptMessages(
        list,
        this.renderOptions(
          pruneThrough === null
            ? undefined
            : {
                pruneToolResultsThroughSeq: pruneThrough,
                toolResultKeepBytes: compaction.settings.toolResultKeepBytes,
              },
        ),
      );
    };

    let latest = this.deps.transcript.listCompactions(this.deps.threadId).at(-1) ?? null;
    let messages = await read(latest?.throughSeq ?? 0, null);
    const settings = compaction.settings;
    if (!settings.enabled) return { messages, summary: latest?.summary ?? null };

    const window = this.deps.modelSnapshot.contextWindow ?? compaction.contextWindow;
    const triggerTokens = Math.floor(window * settings.triggerAt);
    const keepTokens = Math.floor(window * settings.keepRecentRatio);
    const measure = this.deps.tokenCalibrator.measure;
    const estimate = (list: LlmMessage[], summary: string | null): number =>
      estimateRequestTokens({
        system: withRuntimeContext(context, summary),
        messages: list,
        tools,
        measure,
      }).tokens;

    const triggered =
      lastContextTokens !== null
        ? lastContextTokens >= triggerTokens
        : estimate(messages, latest?.summary ?? null) >= triggerTokens;
    if (!triggered) return { messages, summary: latest?.summary ?? null };

    const baseSeq = latest?.throughSeq ?? 0;
    const active = this.deps.transcript.list(this.deps.threadId, baseSeq);
    const keep = findKeepBoundary(active, keepTokens, measure);

    // Stage 1: replace oversized old tool results; skip the summary when that
    // alone brings the request under the prune target.
    let usable = messages;
    if (settings.pruneOldToolResults && keep && keep.throughSeq > baseSeq) {
      usable = await read(baseSeq, keep.throughSeq);
      const pruneTarget = Math.floor(window * settings.toolResultPruneTarget);
      if (estimate(usable, latest?.summary ?? null) <= pruneTarget) {
        return { messages: usable, summary: latest?.summary ?? null };
      }
    }

    // Stage 2: summarize the older prefix.
    const plan = planCompaction(active, keepTokens, settings.minCompactTokens, measure);
    if (!plan) return { messages: usable, summary: latest?.summary ?? null };
    const written = await compaction.summarize(plan, latest, signal);
    if (!written) return { messages: usable, summary: latest?.summary ?? null };

    const beforeTokens =
      lastContextTokens ?? estimate(messages, latest?.summary ?? null);
    latest = written;
    messages = await read(written.throughSeq, null);
    return {
      messages,
      summary: written.summary,
      compacted: {
        beforeTokens: Math.max(0, Math.round(beforeTokens)),
        afterTokens: Math.max(0, Math.round(estimate(messages, written.summary))),
      },
    };
  }

  private appendToolResult(
    agent: AgentRunContext,
    callId: string,
    result: ToolResult,
    step: number,
  ): void {
    this.deps.transcript.append({
      threadId: this.deps.threadId,
      role: 'tool',
      blocks: [{
        type: 'tool_result',
        toolUseId: callId,
        content: result.content,
        ...(result.images && result.images.length > 0 ? { images: result.images } : {}),
        ...(result.isError ? { isError: true } : {}),
      }],
      source: { kind: 'tool', callId },
      runId: agent.runId,
      step,
    });
  }

  private persistMissingToolResults(
    agent: AgentRunContext,
    calls: readonly { id: string; name: string; arguments: string }[],
    reason: string,
    step: number,
  ): void {
    for (const call of calls) {
      this.persistSyntheticToolResult(agent, call, `tool call was not executed: ${reason}`, step);
    }
  }

  private persistSyntheticToolResult(
    agent: AgentRunContext,
    call: { id: string; name: string; arguments: string },
    content: string,
    step: number,
  ): void {
    agent.eventSink.emit({ type: 'tool_use', id: call.id, name: call.name, input: call.arguments });
    const result: ToolResult = { content, isError: true, interrupted: true };
    agent.eventSink.emit({
      type: 'tool_result',
      toolUseId: call.id,
      content,
      isError: true,
      interrupted: true,
    });
    this.appendToolResult(agent, call.id, result, step);
  }
}

function emitTurnEnd(events: AgentEventSink, stopReason: string): void {
  events.emit({ type: 'turn_end', stopReason });
}
