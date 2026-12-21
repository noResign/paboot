import { sanitizeErrorMessage } from '../../../llm/errors.js';
import { isReadOnlyBash } from '../../../permissions/command-safety.js';
import type { ModelPrice } from '../../../llm/catalog.js';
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
import type { PromptCompileResult } from '../prompt.js';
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
} from '../transcript/render.js';
import {
  budgetExhaustedReason,
  createBudgetUsage,
} from '../budget.js';
import type {
  AgentEventSink,
  AgentRunContext,
  ModelSnapshot,
  ToolDescriptor,
} from '../types.js';
import type { ToolExecutor } from '../tools/executor.js';
import type { ToolCallRequest, ToolResult } from '../tools/types.js';
import { estimateRequestTokens, type TokenCalibrator } from '../tokens.js';
import { consumeAssistantStream, type AssistantStreamResult } from './stream.js';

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
    const usage = createBudgetUsage();
    const descriptorByName = new Map(
      this.deps.toolDescriptors.map((descriptor) => [descriptor.name, descriptor]),
    );
    const toolSchemas = this.deps.modelSnapshot.supportsTools
      ? this.deps.toolDescriptors.map(toToolSchema)
      : [];
    const price = this.deps.modelSnapshot.price;
    let sawCost = false;
    // `usage` is the cumulative per-run total on the wire; the transcript keeps
    // each model step's own usage separately for history/debugging.
    const totalUsage: Usage = { inputTokens: 0, outputTokens: 0 };
    let hasUsage = false;
    let lastContextTokens: number | null = null;
    let lastContextWindow: number | null = null;
    // Reuse assembled context across pure-read steps so the system prompt prefix
    // stays byte-identical for KV caching and we skip repeated disk scans.
    let cachedContext: AgentContextAssembly | null = null;
    let contextDirty = true;
    // Doom-loop detector: track repeated identical failing calls and error streaks.
    const exactFailureCounts = new Map<string, number>();
    let consecutiveErrorSteps = 0;

    try {
      for (;;) {
        if (agent.signal.aborted) {
          emitTurnEnd(agent.eventSink, 'cancelled');
          return { status: 'cancelled', error: 'cancelled' };
        }
        const exhausted = budgetExhaustedReason(agent.budget, usage);
        // If only `tool_calls` ran out while at least one step remains, give the
        // model a tool-free final step to wrap up instead of hard-failing.
        const stepCap = agent.budget.maxSteps;
        const toolBudgetWrapUp =
          exhausted === 'tool_calls' && (stepCap === null || usage.steps < stepCap);
        if (exhausted && !toolBudgetWrapUp) {
          emitTurnEnd(agent.eventSink, `budget_exceeded:${exhausted}`);
          return { status: 'failed', error: `agent budget exceeded: ${exhausted}` };
        }
        const finalStepWrapUp =
          toolBudgetWrapUp ||
          (usage.steps > 0 && stepCap !== null && stepCap >= 2 && usage.steps === stepCap - 1);

        if (!cachedContext || contextDirty) {
          cachedContext = await this.deps.assembleContext(this.deps.toolDescriptors);
          contextDirty = false;
        }
        const context = cachedContext;
        const activeTools = finalStepWrapUp ? [] : toolSchemas;
        const loaded = await this.loadMessages(
          context,
          activeTools,
          lastContextTokens,
          agent.signal,
        );
        const messages = loaded.messages;
        const wrapUpNote = finalStepWrapUp
          ? 'Step/tool budget reached. Do not call any tools; provide a concise final answer summarizing completed work and anything remaining.'
          : null;
        const systemText = withRuntimeContext(context, loaded.summary, wrapUpNote);
        const systemParts = buildSystemParts(context, loaded.summary, wrapUpNote);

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

        const request: LlmRequest = {
          provider: this.deps.provider.id,
          model: this.deps.model,
          system: systemText,
          ...(systemParts.length > 0 ? { systemParts } : {}),
          messages,
          tools: activeTools,
          promptCache: true,
          ...(this.deps.modelSnapshot.maxOutput ? { maxTokens: this.deps.modelSnapshot.maxOutput } : {}),
          ...(this.deps.reasoningEffort ? { reasoningEffort: this.deps.reasoningEffort } : {}),
          signal: agent.signal,
        };
        const requestEstimate = estimateRequestTokens({
          system: systemText,
          messages,
          tools: activeTools,
        });
        // [debug] snapshot the exact model request for the live page
        const stepNumber = usage.steps + 1;
        if (this.deps.debugStep) {
          try {
            this.deps.debugStep({
              runId: agent.runId,
              step: stepNumber,
              provider: this.deps.provider.id,
              model: this.deps.model,
              request,
              context,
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
        usage.steps += 1;
        let stepCostUsd: number | null = null;
        if (step.usage) {
          hasUsage = true;
          usage.inputTokens += step.usage.inputTokens;
          usage.outputTokens += step.usage.outputTokens;
          totalUsage.inputTokens += step.usage.inputTokens;
          totalUsage.outputTokens += step.usage.outputTokens;
          if (step.usage.cacheReadTokens !== undefined) {
            totalUsage.cacheReadTokens =
              (totalUsage.cacheReadTokens ?? 0) + step.usage.cacheReadTokens;
          }
          if (step.usage.cacheWriteTokens !== undefined) {
            totalUsage.cacheWriteTokens =
              (totalUsage.cacheWriteTokens ?? 0) + step.usage.cacheWriteTokens;
          }
          stepCostUsd = costOfUsage(step.usage, price);
          if (stepCostUsd !== null) {
            usage.costUsd += stepCostUsd;
            sawCost = true;
          }
          const factorBefore = this.deps.tokenCalibrator.currentFactor;
          this.deps.tokenCalibrator.observe(
            step.contextTokens ??
              step.usage.inputTokens +
                (step.usage.cacheReadTokens ?? 0) +
                (step.usage.cacheWriteTokens ?? 0),
            requestEstimate,
          );
          if (Math.abs(this.deps.tokenCalibrator.currentFactor - factorBefore) > 1e-6) {
            contextDirty = true;
          }
          // Mid-run we refresh only the context indicator. The usage line is the
          // run's final total, emitted once when the turn ends — the same timing
          // as Claude (result frame) and Codex (turn/completed), so the token
          // counter does not tick up while the agent is still calling tools.
          lastContextTokens = step.contextTokens ?? null;
          lastContextWindow = this.deps.modelSnapshot.contextWindow ?? null;
          agent.eventSink.emit({
            type: 'usage',
            usage: null,
            ...(step.contextTokens !== null
              ? { contextTokens: step.contextTokens, contextWindow: lastContextWindow }
              : {}),
          });
        }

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
            step: usage.steps,
            provider: this.deps.provider.id,
            model: this.deps.model,
            usage: step.usage
              ? { ...step.usage, ...(stepCostUsd === null ? {} : { costUsd: stepCostUsd }) }
              : undefined,
          });
        }

        if (step.toolCalls.length === 0) {
          agent.eventSink.emit({
            type: 'usage',
            usage: hasUsage ? wireUsage(totalUsage) : null,
            // The wire contract is a per-run cumulative cost, not this step's.
            costUsd: sawCost ? usage.costUsd : null,
            stopReason: step.finishReason,
            ...(lastContextTokens !== null ? { contextTokens: lastContextTokens } : {}),
            contextWindow: lastContextWindow,
          });
          emitTurnEnd(agent.eventSink, step.finishReason);
          return { status: 'succeeded', error: null };
        }

        const afterStepBudget = budgetExhaustedReason(agent.budget, usage);
        if (afterStepBudget && (afterStepBudget !== 'tool_calls' || finalStepWrapUp)) {
          this.persistMissingToolResults(
            agent,
            step.toolCalls,
            `agent budget exceeded before tool execution: ${afterStepBudget}`,
            usage.steps,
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
          toolCap === null || toolCap - usage.toolCalls >= step.toolCalls.length;
        if (!agent.signal.aborted && batchFitsBudget && parsedCalls.every((parsed) => parsed.ok)) {
          usage.toolCalls += step.toolCalls.length;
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
            const result = this.applyDoomLoopNote(
              rawCall.name,
              rawCall.arguments,
              results[index]!,
              exactFailureCounts,
              consecutiveErrorSteps,
            );
            if (!result.isError) stepHadSuccess = true;
            if (
              !result.interrupted &&
              mayMutateContext(descriptorByName.get(rawCall.name), rawCall.name, parsedCall.input)
            ) {
              contextDirty = true;
            }
            this.appendToolResult(agent, parsedCall.id, result, usage.steps);
          }
          consecutiveErrorSteps = stepHadSuccess ? 0 : consecutiveErrorSteps + 1;
          if (agent.signal.aborted || results.some((result) => result.interrupted)) {
            emitTurnEnd(agent.eventSink, 'cancelled');
            return { status: 'cancelled', error: 'cancelled' };
          }
          continue;
        }

        let serialHadSuccess = false;
        for (let index = 0; index < step.toolCalls.length; index += 1) {
          const call = step.toolCalls[index]!;
          if (agent.signal.aborted) {
            this.persistMissingToolResults(
              agent,
              step.toolCalls.slice(index),
              'run cancelled before this tool started',
              usage.steps,
            );
            emitTurnEnd(agent.eventSink, 'cancelled');
            return { status: 'cancelled', error: 'cancelled' };
          }
          if (toolCap !== null && usage.toolCalls >= toolCap) {
            this.persistMissingToolResults(
              agent,
              step.toolCalls.slice(index),
              'agent budget exceeded before tool execution: tool_calls',
              usage.steps,
            );
            if (stepCap === null || usage.steps < stepCap) {
              break;
            }
            emitTurnEnd(agent.eventSink, 'budget_exceeded:tool_calls');
            return { status: 'failed', error: 'agent budget exceeded: tool_calls' };
          }
          usage.toolCalls += 1;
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
          result = this.applyDoomLoopNote(
            call.name,
            call.arguments,
            result,
            exactFailureCounts,
            consecutiveErrorSteps,
          );
          if (!result.isError) serialHadSuccess = true;
          if (
            parsed.ok &&
            !result.interrupted &&
            mayMutateContext(descriptorByName.get(call.name), call.name, parsed.input)
          ) {
            contextDirty = true;
          }
          this.appendToolResult(agent, call.id, result, usage.steps);
          if (result.interrupted || agent.signal.aborted) {
            // The assistant message already contains every tool call in this
            // batch. Any call that never produced a result must still get one,
            // otherwise the next provider request rejects the transcript.
            this.persistMissingToolResults(
              agent,
              step.toolCalls.slice(index + 1),
              'run cancelled before this tool started',
              usage.steps,
            );
            emitTurnEnd(agent.eventSink, 'cancelled');
            return { status: 'cancelled', error: 'cancelled' };
          }
        }
        consecutiveErrorSteps = serialHadSuccess ? 0 : consecutiveErrorSteps + 1;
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

  private applyDoomLoopNote(
    toolName: string,
    rawArgs: string,
    result: ToolResult,
    exactFailureCounts: Map<string, number>,
    consecutiveErrorSteps: number,
  ): ToolResult {
    const key = `${toolName}:${rawArgs.trim()}`;
    if (!result.isError || result.interrupted) {
      exactFailureCounts.delete(key);
      return result;
    }
    const count = (exactFailureCounts.get(key) ?? 0) + 1;
    exactFailureCounts.set(key, count);
    if (count >= 3) {
      return {
        ...result,
        content:
          `${result.content}\n\n` +
          `[system note: This exact ${toolName} call has failed ${count} times in a row. Stop repeating the same arguments — inspect the error or surrounding files, or try a different approach.]`,
      };
    }
    if (consecutiveErrorSteps >= 4) {
      return {
        ...result,
        content:
          `${result.content}\n\n` +
          '[system note: Multiple consecutive tool steps failed. Pause and re-check your assumptions or read the relevant context before retrying.]',
      };
    }
    return result;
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

function withSummary(system: string, summary: string | null): string {
  if (!summary) return system;
  const block = `## Earlier conversation summary\n${summary}`;
  return system.trim() ? `${system}\n\n${block}` : block;
}

/**
 * Runtime context (environment / docs / knowledge / skills / memory index)
 * belongs to the system channel now, not to a user-role transcript message.
 */
function withRuntimeContext(
  context: AgentContextAssembly,
  summary: string | null,
  extraNote: string | null = null,
): string {
  // Only fall back to `system.text` for legacy test mocks that populate `text`
  // without `stableText`/`tailText`; otherwise a tail-only prompt would duplicate `tailText`.
  const head = context.system.stableText || (context.system.tailText ? '' : context.system.text);
  const combined = [
    head,
    context.runtimeContext.text.trim(),
    context.system.tailText ?? '',
    context.system.dynamicText,
    extraNote ?? '',
  ]
    .filter((text) => text.trim().length > 0)
    .join('\n\n');
  return withSummary(combined, summary);
}

/**
 * Split system text into a cacheable stable block (policy + runtime context +
 * tail style rules) and a dynamic block (compaction summary / wrap-up notice).
 * Placing tail sections (e.g. reply style) after runtime context preserves the
 * full stable cache prefix while keeping them at the end for recency attention.
 */
function buildSystemParts(
  context: AgentContextAssembly,
  summary: string | null,
  extraNote: string | null = null,
): LlmSystemPart[] {
  const parts: LlmSystemPart[] = [];
  const head = context.system.stableText || (context.system.tailText ? '' : context.system.text);
  const stable = [
    head,
    context.runtimeContext.text.trim(),
    context.system.tailText ?? '',
  ]
    .filter((text) => text.trim().length > 0)
    .join('\n\n');
  if (stable) parts.push({ text: stable, cache: true });
  const dynamic = [
    context.system.dynamicText,
    summary ? `## Earlier conversation summary\n${summary}` : '',
    extraNote ?? '',
  ]
    .filter((text) => text.trim().length > 0)
    .join('\n\n');
  if (dynamic) parts.push({ text: dynamic });
  return parts;
}

const CONTEXT_READONLY_MEMORY_TOOLS = new Set([
  'mcp__paboot_memory__search_memory',
  'mcp__paboot_memory__memory_timeline',
  'mcp__paboot_memory__memory_source',
]);

const CONTEXT_MUTATING_PLAN_TOOLS = new Set([
  'mcp__paboot_plans__save_plan',
  'mcp__paboot_plans__update_plan',
  'mcp__paboot_plans__delete_plan',
]);

/**
 * Decide whether executing this tool may have mutated any source backing
 * `runtimeContext` (workspace files, project docs, skills, plans, or memory).
 * Unrelated MCP servers (such as `paboot_tasks`, `paboot_todos`, or custom
 * external MCP tools) do not invalidate the assembled prompt context cache.
 */
function mayMutateContext(
  descriptor: ToolDescriptor | undefined,
  toolName: string,
  input: unknown,
): boolean {
  if (!descriptor) return false;
  if (descriptor.mutatesContext !== undefined) return descriptor.mutatesContext;
  switch (descriptor.sideEffect) {
    case 'read':
    case 'network':
    case 'control':
      return false;
    case 'write':
      return true;
    case 'execute': {
      const cmd =
        typeof input === 'object' && input !== null && 'command' in input
          ? (input as { command?: unknown }).command
          : undefined;
      return !(typeof cmd === 'string' && isReadOnlyBash(cmd));
    }
    case 'mcp': {
      if (toolName.startsWith('mcp__paboot_memory__')) {
        return !CONTEXT_READONLY_MEMORY_TOOLS.has(toolName);
      }
      if (toolName.startsWith('mcp__paboot_plans__')) {
        return CONTEXT_MUTATING_PLAN_TOOLS.has(toolName);
      }
      return false;
    }
  }
}

function readErrorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

function toToolSchema(tool: ToolDescriptor): ToolSchema {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  };
}

function parseToolInput(raw: string): { ok: true; input: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, input: raw.trim() ? JSON.parse(raw) : {} };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function emitTurnEnd(events: AgentEventSink, stopReason: string): void {
  events.emit({ type: 'turn_end', stopReason });
}

/** Cost for one model step from the catalog price, or null when unknown. */
function costOfUsage(usage: Usage, price: ModelPrice | undefined): number | null {
  if (!price) return null;
  const inputTokens =
    usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0);
  return (
    (inputTokens * price.inputPerMTok + usage.outputTokens * price.outputPerMTok) /
    1_000_000
  );
}

/** The wire `usage` blob other runtimes already emit (snake_case). */
function wireUsage(usage: Usage): Record<string, number> {
  return {
    input_tokens: usage.inputTokens,
    output_tokens: usage.outputTokens,
    ...(usage.cacheReadTokens === undefined
      ? {}
      : { cache_read_input_tokens: usage.cacheReadTokens }),
    ...(usage.cacheWriteTokens === undefined
      ? {}
      : { cache_creation_input_tokens: usage.cacheWriteTokens }),
  };
}
