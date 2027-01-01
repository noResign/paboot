import { aggregateCompletion } from './complete.js';
import {
  errorFromResponse,
  LlmRequestError,
  type StreamRetryOptions,
  withStreamRetry,
} from './errors.js';
import { readSse, requestSse, type FetchLike } from './sse.js';
import type {
  FinishReason,
  LlmChunk,
  LlmCompletion,
  LlmContentBlock,
  LlmMessage,
  LlmProvider,
  LlmRequest,
  Usage,
} from './types.js';

export interface OpenAIProviderOptions {
  id: string;
  baseUrl: string;
  apiKey: string;
  fetch?: FetchLike;
  connectTimeoutMs?: number;
  idleTimeoutMs?: number;
  retry?: Omit<StreamRetryOptions, 'signal'>;
  /** Some compatible gateways reject stream_options; allow disabling usage chunks. */
  includeStreamUsage?: boolean;
  /** Older/newer gateways differ between max_tokens and max_completion_tokens. */
  maxTokensField?: 'max_tokens' | 'max_completion_tokens';
}

const DEFAULT_MAX_TOKENS = 16_384;
/**
 * Compatible gateways (e.g. DashScope Qwen3-thinking / QwQ) reject requests
 * unless `enable_thinking: true` is explicitly sent, returning HTTP 400/422
 * such as "The value of the enable_thinking parameter is restricted to True.".
 */
const ENABLE_THINKING_REQUIRED_RE =
  /enable_thinking[\s\S]*(?:restricted\s+to|must\s+be|only\s+supports?|requires?)\s*['"`]?true\b/i;
/** Remember `(baseUrl::model)` pairs that required `enable_thinking: true`. */
const enableThinkingCache = new Set<string>();
/** Remember `(baseUrl::model)` pairs whose gateway rejects `reasoning_content` on assistant messages. */
const rejectReasoningContentCache = new Set<string>();

interface PendingToolCall {
  index: number;
  id: string;
  name: string;
  args: string;
  started: boolean;
}

export class OpenAIProvider implements LlmProvider {
  readonly kind = 'openai' as const;
  readonly available: boolean;
  readonly unavailableReason: string | undefined;

  constructor(private readonly options: OpenAIProviderOptions) {
    this.available = options.apiKey.trim().length > 0;
    this.unavailableReason = this.available ? undefined : 'OpenAI-compatible API key is missing';
  }

  get id(): string {
    return this.options.id;
  }

  stream(request: LlmRequest): AsyncIterable<LlmChunk> {
    return withStreamRetry(() => this.streamOnce(request), {
      ...this.options.retry,
      signal: request.signal,
    });
  }

  async complete(request: LlmRequest): Promise<LlmCompletion> {
    return aggregateCompletion(this.stream(request));
  }

  private async *streamOnce(request: LlmRequest): AsyncGenerator<LlmChunk> {
    const normalizedBaseUrl = trimTrailingSlash(this.options.baseUrl);
    const url = `${normalizedBaseUrl}/v1/chat/completions`;
    const cacheKey = `${normalizedBaseUrl}::${request.model}`;
    const includeStreamUsage = this.options.includeStreamUsage ?? true;
    const send = (
      maxTokensField: 'max_tokens' | 'max_completion_tokens',
      includeReasoningEffort: boolean,
      enableThinking: boolean,
      includeReasoningContent: boolean,
    ) => {
      const payload = buildOpenAIBody(request, {
        includeStreamUsage,
        maxTokensField,
        includeReasoningEffort,
        enableThinking,
        includeReasoningContent,
      });
      const sentReasoningContent =
        Array.isArray(payload['messages']) &&
        payload['messages'].some(
          (msg) =>
            typeof msg === 'object' &&
            msg !== null &&
            (msg as Record<string, unknown>)['reasoning_content'] !== undefined,
        );
      return {
        sentReasoningContent,
        promise: requestSse(
          url,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              accept: 'text/event-stream',
              authorization: `Bearer ${this.options.apiKey}`,
            },
            body: JSON.stringify(payload),
          },
          {
            signal: request.signal,
            connectTimeoutMs: this.options.connectTimeoutMs,
            idleTimeoutMs: this.options.idleTimeoutMs,
            fetch: this.options.fetch,
          },
        ),
      };
    };

    // Newer OpenAI models reject `max_tokens`; older compatible gateways reject
    // `max_completion_tokens`, `reasoning_effort`, or `reasoning_content`, while
    // thinking-only models (e.g. Qwen3-thinking / QwQ on DashScope) require
    // `enable_thinking: true`. Adapt and retry before any token is generated
    // when a 400/422 names the field.
    let activeMaxTokensField: 'max_tokens' | 'max_completion_tokens' =
      this.options.maxTokensField ?? 'max_completion_tokens';
    let includeReasoningEffort = Boolean(request.reasoningEffort);
    let enableThinking = enableThinkingCache.has(cacheKey);
    let includeReasoningContent = !rejectReasoningContentCache.has(cacheKey);
    let current = send(
      activeMaxTokensField,
      includeReasoningEffort,
      enableThinking,
      includeReasoningContent,
    );
    let response = await current.promise;
    for (let attempt = 0; attempt < 4 && !response.ok; attempt += 1) {
      const body = await response.text().catch(() => '');
      const status = response.status;
      if (
        (status === 400 || status === 422) &&
        activeMaxTokensField === 'max_completion_tokens' &&
        /max_completion_tokens/i.test(body)
      ) {
        activeMaxTokensField = 'max_tokens';
        current = send(activeMaxTokensField, includeReasoningEffort, enableThinking, includeReasoningContent);
        response = await current.promise;
        continue;
      }
      if (
        (status === 400 || status === 422) &&
        includeReasoningEffort &&
        /reasoning_effort/i.test(body)
      ) {
        includeReasoningEffort = false;
        current = send(activeMaxTokensField, includeReasoningEffort, enableThinking, includeReasoningContent);
        response = await current.promise;
        continue;
      }
      if (
        (status === 400 || status === 422) &&
        includeReasoningContent &&
        current.sentReasoningContent &&
        /reasoning_content/i.test(body)
      ) {
        includeReasoningContent = false;
        rejectReasoningContentCache.add(cacheKey);
        current = send(activeMaxTokensField, includeReasoningEffort, enableThinking, includeReasoningContent);
        response = await current.promise;
        continue;
      }
      if (
        (status === 400 || status === 422) &&
        !enableThinking &&
        ENABLE_THINKING_REQUIRED_RE.test(body)
      ) {
        enableThinking = true;
        enableThinkingCache.add(cacheKey);
        current = send(activeMaxTokensField, includeReasoningEffort, enableThinking, includeReasoningContent);
        response = await current.promise;
        continue;
      }
      if (
        (status === 400 || status === 422) &&
        enableThinking &&
        /enable_thinking/i.test(body) &&
        !ENABLE_THINKING_REQUIRED_RE.test(body)
      ) {
        enableThinking = false;
        enableThinkingCache.delete(cacheKey);
        current = send(activeMaxTokensField, includeReasoningEffort, enableThinking, includeReasoningContent);
        response = await current.promise;
        continue;
      }
      throw errorFromResponse(response, body);
    }
    if (!response.ok) {
      throw errorFromResponse(response, await response.text().catch(() => ''));
    }

    const tools = new Map<number, PendingToolCall>();
    let finishReason: FinishReason | null = null;
    let rawFinishReason: string | null = null;
    let sawDone = false;
    let usage: Usage | null = null;
    let contextTokens: number | null = null;
    let sawAnyData = false;

    for await (const event of readSse(response, {
      signal: request.signal,
      idleTimeoutMs: this.options.idleTimeoutMs,
    })) {
      if (event.data.trim() === '[DONE]') {
        sawDone = true;
        break;
      }
      if (event.data.trim() === '') continue;
      sawAnyData = true;
      const payload = parseOpenAIEvent(event.data);

      if (payload['error'] !== undefined) {
        const error = asRecord(payload['error']);
        throw new LlmRequestError(
          'provider',
          readString(error, 'message') ?? 'OpenAI-compatible stream error',
          { retryable: false },
        );
      }

      const usageRecord = asRecord(payload['usage']);
      if (usageRecord) {
        usage = openAIUsage(usageRecord);
        contextTokens =
          usage.inputTokens +
          (usage.cacheReadTokens ?? 0) +
          (usage.cacheWriteTokens ?? 0);
      }

      const choices = Array.isArray(payload['choices']) ? payload['choices'] : [];
      const choice = asRecord(choices[0]);
      if (!choice) continue;
      const delta = asRecord(choice['delta']);
      const raw = readString(choice, 'finish_reason');
      if (raw !== null) {
        rawFinishReason = raw;
        finishReason = mapOpenAIFinishReason(raw);
      }

      if (delta) {
        const text = readString(delta, 'content');
        if (text) yield { type: 'text_delta', text };
        const reasoning = readString(delta, 'reasoning_content');
        if (reasoning) yield { type: 'reasoning_delta', text: reasoning };

        const calls = Array.isArray(delta['tool_calls']) ? delta['tool_calls'] : [];
        for (const rawCall of calls) {
          const call = asRecord(rawCall);
          if (!call) continue;
          const index = readNumber(call, 'index') ?? 0;
          const fn = asRecord(call['function']);
          const pending = tools.get(index) ?? {
            index,
            id: `call_${index}`,
            name: '',
            args: '',
            started: false,
          };
          const id = readString(call, 'id');
          if (id) pending.id = id;
          const name = readString(fn, 'name');
          if (name) pending.name = name;
          const argsDelta = readString(fn, 'arguments');
          if (argsDelta) pending.args += argsDelta;
          tools.set(index, pending);

          if (!pending.started && pending.name) {
            pending.started = true;
            yield {
              type: 'tool_call_start',
              index,
              id: pending.id,
              name: pending.name,
            };
            if (pending.args) {
              yield { type: 'tool_call_delta', index, argsDelta: pending.args };
              pending.args = '';
            }
          } else if (pending.started && argsDelta) {
            yield { type: 'tool_call_delta', index, argsDelta };
          }
        }
      }
    }

    for (const tool of tools.values()) {
      if (!tool.started || !tool.name) {
        throw new LlmRequestError('protocol', 'OpenAI stream ended with an incomplete tool call');
      }
    }
    if (!sawDone && finishReason === null) {
      throw new LlmRequestError(
        'stream_incomplete',
        sawAnyData ? 'OpenAI stream ended before [DONE]' : 'OpenAI stream returned no data',
        { retryable: !sawAnyData },
      );
    }
    if (usage) {
      yield {
        type: 'usage',
        usage,
        contextTokens: contextTokens ?? usage.inputTokens,
      };
    }
    yield {
      type: 'finish',
      reason: finishReason ?? (tools.size > 0 ? 'tool_use' : 'stop'),
      ...(rawFinishReason ? { rawReason: rawFinishReason } : {}),
    };
  }
}

export function buildOpenAIBody(
  request: LlmRequest,
  options: {
    includeStreamUsage?: boolean;
    maxTokensField?: 'max_tokens' | 'max_completion_tokens';
    includeReasoningEffort?: boolean;
    enableThinking?: boolean;
    includeReasoningContent?: boolean;
  } = {},
): Record<string, unknown> {
  const messages: Record<string, unknown>[] = [];
  if (request.system.trim()) {
    messages.push({ role: 'system', content: request.system });
  }
  // OpenAI-compatible thinking models (e.g. DeepSeek V3.2 / Flash / Reasoner)
  // require assistant `reasoning_content` to be echoed back across tool-call
  // steps within the same user turn, and cleared once a new user turn starts.
  const activeTurnStart = findActiveTurnStart(request.messages);
  for (let index = 0; index < request.messages.length; index += 1) {
    const message = request.messages[index]!;
    const includeReasoning =
      options.includeReasoningContent !== false && index > activeTurnStart;
    messages.push(...renderOpenAIMessages(message, includeReasoning));
  }

  const body: Record<string, unknown> = {
    model: request.model,
    messages,
    stream: true,
  };
  const maxTokens = request.maxTokens ?? DEFAULT_MAX_TOKENS;
  body[options.maxTokensField ?? 'max_completion_tokens'] = maxTokens;
  if (options.includeStreamUsage !== false) {
    body['stream_options'] = { include_usage: true };
  }
  if (request.temperature !== undefined) body['temperature'] = request.temperature;
  if (options.includeReasoningEffort !== false && request.reasoningEffort) {
    body['reasoning_effort'] =
      request.reasoningEffort === 'xhigh' ? 'high' : request.reasoningEffort;
  }
  if (options.enableThinking === true) {
    body['enable_thinking'] = true;
  }
  if (request.tools.length > 0) {
    body['tools'] = request.tools.map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.inputSchema,
      },
    }));
  }
  return body;
}

function findActiveTurnStart(messages: readonly LlmMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const msg = messages[index]!;
    if (msg.role !== 'user') continue;
    const isToolResultOnly =
      Array.isArray(msg.content) &&
      msg.content.length > 0 &&
      msg.content.every((block) => block.type === 'tool_result');
    if (!isToolResultOnly) return index;
  }
  return -1;
}

function renderOpenAIMessages(
  message: LlmMessage,
  includeReasoningContent = false,
): Record<string, unknown>[] {
  if (typeof message.content === 'string') {
    return [{ role: message.role, content: message.content }];
  }
  if (message.role === 'assistant') {
    const text = message.content
      .filter((block): block is Extract<LlmContentBlock, { type: 'text' }> => block.type === 'text')
      .map((block) => block.text)
      .join('');
    const reasoning = includeReasoningContent
      ? message.content
          .filter((block): block is Extract<LlmContentBlock, { type: 'thinking' }> => block.type === 'thinking')
          .map((block) => block.thinking)
          .join('')
      : '';
    const toolCalls = message.content
      .filter((block): block is Extract<LlmContentBlock, { type: 'tool_use' }> => block.type === 'tool_use')
      .map((block) => ({
        id: block.id,
        type: 'function',
        function: { name: block.name, arguments: JSON.stringify(block.input ?? {}) },
      }));
    return [
      {
        role: 'assistant',
        content: text || null,
        ...(reasoning ? { reasoning_content: reasoning } : {}),
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      },
    ];
  }

  // OpenAI represents tool results as their own role, before any remaining user
  // content from the same neutral message. Images returned by tool calls cannot
  // sit inside `role: "tool"` across OpenAI-compatible gateways, so attach them
  // in the trailing `role: "user"` message right after the tool results.
  const out: Record<string, unknown>[] = [];
  const toolImages: Extract<LlmContentBlock, { type: 'image' }>[] = [];
  for (const block of message.content) {
    if (block.type === 'tool_result') {
      out.push({
        role: 'tool',
        tool_call_id: block.toolUseId,
        content: block.content,
      });
      if (block.images?.length) toolImages.push(...block.images);
    }
  }
  const userContent = [
    ...message.content
      .filter((block) => block.type !== 'tool_result')
      .map(renderOpenAIUserBlock),
    ...toolImages.map(renderOpenAIUserBlock),
  ];
  if (userContent.length > 0) out.push({ role: 'user', content: userContent });
  return out;
}

function renderOpenAIUserBlock(block: LlmContentBlock): Record<string, unknown> {
  switch (block.type) {
    case 'text':
      return { type: 'text', text: block.text };
    case 'image':
      return {
        type: 'image_url',
        image_url: { url: `data:${block.mediaType};base64,${block.data}` },
      };
    case 'thinking':
    case 'tool_use':
    case 'tool_result':
      // Handled by the assistant/tool-result branches above (OpenAI ignores Anthropic thinking blocks).
      return { type: 'text', text: '' };
  }
}

function parseOpenAIEvent(data: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(data) as unknown;
    const record = asRecord(parsed);
    if (!record) throw new Error('event is not an object');
    return record;
  } catch (error) {
    throw new LlmRequestError('protocol', 'invalid OpenAI-compatible SSE JSON', {
      cause: error,
    });
  }
}

function mapOpenAIFinishReason(reason: string): FinishReason {
  switch (reason) {
    case 'stop':
      return 'stop';
    case 'length':
      return 'length';
    case 'tool_calls':
    case 'function_call':
      return 'tool_use';
    case 'content_filter':
      return 'content_filter';
    default:
      return 'error';
  }
}

function openAIUsage(usage: Record<string, unknown>): Usage {
  const input = readNumber(usage, 'prompt_tokens') ?? 0;
  const output = readNumber(usage, 'completion_tokens') ?? 0;
  const promptDetails = asRecord(usage['prompt_tokens_details']);
  const completionDetails = asRecord(usage['completion_tokens_details']);
  const cacheRead = readNumber(promptDetails, 'cached_tokens') ?? 0;
  const reasoning = readNumber(completionDetails, 'reasoning_tokens') ?? 0;
  return {
    inputTokens: Math.max(0, input - cacheRead),
    outputTokens: output,
    ...(cacheRead > 0 ? { cacheReadTokens: cacheRead } : {}),
    ...(reasoning > 0 ? { reasoningTokens: reasoning } : {}),
  };
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readString(record: Record<string, unknown> | null, key: string): string | null {
  const value = record?.[key];
  return typeof value === 'string' ? value : null;
}

function readNumber(record: Record<string, unknown> | null, key: string): number | null {
  const value = record?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
