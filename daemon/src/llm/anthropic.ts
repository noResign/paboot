import { aggregateCompletion } from './complete.js';
import {
  errorFromResponse,
  LlmRequestError,
  normalizeRequestError,
  type StreamRetryOptions,
  withStreamRetry,
} from './errors.js';
import { readSse, requestSse, type FetchLike, type SseEvent } from './sse.js';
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

export interface AnthropicProviderOptions {
  id: string;
  baseUrl: string;
  apiKey: string;
  fetch?: FetchLike;
  connectTimeoutMs?: number;
  idleTimeoutMs?: number;
  retry?: Omit<StreamRetryOptions, 'signal'>;
}

const ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_MAX_TOKENS = 16_384;
/**
 * Compatible Anthropic gateways backed by thinking-only models (e.g. DashScope
 * Qwen3-thinking / QwQ) translate an omitted `thinking` block into
 * `enable_thinking: false` and return 400/422 requiring `enable_thinking = True`.
 */
const ENABLE_THINKING_REQUIRED_RE =
  /enable_thinking[\s\S]*(?:restricted\s+to|must\s+be|only\s+supports?|requires?)\s*['"`]?true\b/i;
const forcedThinkingModeCache = new Map<string, 'thinking' | 'enable_thinking'>();

export class AnthropicProvider implements LlmProvider {
  readonly kind = 'anthropic' as const;
  readonly available: boolean;
  readonly unavailableReason: string | undefined;

  constructor(private readonly options: AnthropicProviderOptions) {
    this.available = options.apiKey.trim().length > 0;
    this.unavailableReason = this.available ? undefined : 'Anthropic API key is missing';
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
    const cacheKey = `${normalizedBaseUrl}::${request.model}`;
    const send = (
      includeThinking: boolean,
      forceThinking: boolean,
      enableThinkingField: boolean,
    ) => {
      const payload = buildAnthropicBody(request, {
        includeThinking,
        forceThinking,
        enableThinkingField,
      });
      return {
        sentThinking: payload['thinking'] !== undefined,
        promise: requestSse(
          `${normalizedBaseUrl}/v1/messages`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              accept: 'text/event-stream',
              'x-api-key': this.options.apiKey,
              'anthropic-version': ANTHROPIC_VERSION,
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

    const cachedMode = forcedThinkingModeCache.get(cacheKey);
    let includeThinking = true;
    let forceThinking = cachedMode === 'thinking' || cachedMode === 'enable_thinking';
    let enableThinkingField = cachedMode === 'enable_thinking';
    let current = send(includeThinking, forceThinking, enableThinkingField);
    let response = await current.promise;

    for (let attempt = 0; attempt < 2 && !response.ok; attempt += 1) {
      const body = await response.text().catch(() => '');
      const status = response.status;
      if ((status === 400 || status === 422) && ENABLE_THINKING_REQUIRED_RE.test(body)) {
        if (!forceThinking && !current.sentThinking) {
          forceThinking = true;
          forcedThinkingModeCache.set(cacheKey, 'thinking');
          current = send(true, forceThinking, enableThinkingField);
          response = await current.promise;
          continue;
        }
        if (!enableThinkingField) {
          forceThinking = true;
          enableThinkingField = true;
          forcedThinkingModeCache.set(cacheKey, 'enable_thinking');
          current = send(true, forceThinking, enableThinkingField);
          response = await current.promise;
          continue;
        }
      }
      if (
        status === 400 &&
        includeThinking &&
        (current.sentThinking || forceThinking || enableThinkingField) &&
        !ENABLE_THINKING_REQUIRED_RE.test(body) &&
        /thinking|budget_tokens|max_tokens/i.test(body)
      ) {
        includeThinking = false;
        forceThinking = false;
        enableThinkingField = false;
        forcedThinkingModeCache.delete(cacheKey);
        current = send(false, false, false);
        response = await current.promise;
        continue;
      }
      throw errorFromResponse(response, body);
    }
    if (!response.ok) {
      throw errorFromResponse(response, await response.text().catch(() => ''));
    }

    let stopReason: string | null = null;
    let sawFinish = false;
    let sawUsage = false;
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;

    for await (const event of readSse(response, {
      signal: request.signal,
      idleTimeoutMs: this.options.idleTimeoutMs,
    })) {
      const payload = parseAnthropicEvent(event);
      if (!payload) continue;
      const type = typeof payload['type'] === 'string' ? payload['type'] : event.event;

      switch (type) {
        case 'message_start': {
          const usage = asRecord(asRecord(payload['message'])?.['usage']);
          if (usage) {
            inputTokens = readNumber(usage, 'input_tokens') ?? inputTokens;
            outputTokens = readNumber(usage, 'output_tokens') ?? outputTokens;
            cacheReadTokens =
              readNumber(usage, 'cache_read_input_tokens') ?? cacheReadTokens;
            cacheWriteTokens =
              readNumber(usage, 'cache_creation_input_tokens') ?? cacheWriteTokens;
            sawUsage = true;
          }
          break;
        }
        case 'content_block_start': {
          const index = readNumber(payload, 'index') ?? 0;
          const block = asRecord(payload['content_block']);
          if (readString(block, 'type') === 'tool_use') {
            yield {
              type: 'tool_call_start',
              index,
              id: readString(block, 'id') ?? `tool_${index}`,
              name: readString(block, 'name') ?? 'unknown_tool',
            };
          }
          break;
        }
        case 'content_block_delta': {
          const index = readNumber(payload, 'index') ?? 0;
          const delta = asRecord(payload['delta']);
          const deltaType = readString(delta, 'type');
          if (deltaType === 'text_delta') {
            const text = readString(delta, 'text');
            if (text) yield { type: 'text_delta', text };
          } else if (deltaType === 'thinking_delta') {
            const text = readString(delta, 'thinking');
            if (text) yield { type: 'reasoning_delta', text, index };
          } else if (deltaType === 'signature_delta') {
            const signature = readString(delta, 'signature');
            if (signature) yield { type: 'reasoning_signature', signature, index };
          } else if (deltaType === 'input_json_delta') {
            const argsDelta = readString(delta, 'partial_json');
            if (argsDelta !== null) yield { type: 'tool_call_delta', index, argsDelta };
          }
          break;
        }
        case 'message_delta': {
          const delta = asRecord(payload['delta']);
          const nextStop = readString(delta, 'stop_reason');
          if (nextStop) stopReason = nextStop;
          const usage = asRecord(payload['usage']);
          if (usage) {
            outputTokens = readNumber(usage, 'output_tokens') ?? outputTokens;
            inputTokens = readNumber(usage, 'input_tokens') ?? inputTokens;
            cacheReadTokens =
              readNumber(usage, 'cache_read_input_tokens') ?? cacheReadTokens;
            cacheWriteTokens =
              readNumber(usage, 'cache_creation_input_tokens') ?? cacheWriteTokens;
            sawUsage = true;
          }
          break;
        }
        case 'message_stop': {
          if (sawUsage) {
            yield {
              type: 'usage',
              usage: usageSnapshot(inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens),
              contextTokens: inputTokens + cacheReadTokens + cacheWriteTokens,
            };
          }
          yield { type: 'finish', reason: mapAnthropicStopReason(stopReason), ...(stopReason ? { rawReason: stopReason } : {}) };
          sawFinish = true;
          break;
        }
        case 'error': {
          const error = asRecord(payload['error']);
          const detail = readString(error, 'message') ?? 'Anthropic stream error';
          const errorType = readString(error, 'type') ?? 'provider_error';
          const retryable = errorType === 'overloaded_error' || errorType === 'rate_limit_error';
          throw new LlmRequestError('provider', detail, { retryable });
        }
        case 'ping':
        default:
          break;
      }
      if (sawFinish) break;
    }

    if (!sawFinish) {
      throw new LlmRequestError('stream_incomplete', 'Anthropic stream ended without message_stop', {
        retryable: true,
      });
    }
  }
}

const CACHE_CONTROL = { type: 'ephemeral' } as const;

const ANTHROPIC_THINKING_BUDGETS: Record<NonNullable<LlmRequest['reasoningEffort']>, number> = {
  low: 2_048,
  medium: 8_192,
  high: 16_384,
  xhigh: 32_768,
};

function hasUnsignedAssistantToolUseInCurrentTurn(messages: readonly LlmMessage[]): boolean {
  // Anthropic requires every assistant message with tool_use in the active
  // tool-use turn (since the last non-tool_result user message) to start with
  // a signed thinking block when `thinking` is enabled. When transcripts carry
  // the signature we replay it and keep thinking active across tool steps; only
  // unsigned/legacy tool-use steps fall back to skipping `thinking`.
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]!;
    if (msg.role === 'user') {
      const isToolResultOnly =
        Array.isArray(msg.content) &&
        msg.content.length > 0 &&
        msg.content.every((b) => b.type === 'tool_result');
      if (!isToolResultOnly) break;
    } else if (msg.role === 'assistant' && Array.isArray(msg.content)) {
      const hasToolUse = msg.content.some((b) => b.type === 'tool_use');
      if (!hasToolUse) continue;
      const first = msg.content[0];
      const startsWithSignedThinking =
        first?.type === 'thinking' && Boolean(first.signature);
      if (!startsWithSignedThinking) return true;
    }
  }
  return false;
}

export function buildAnthropicBody(
  request: LlmRequest,
  options: {
    includeThinking?: boolean;
    forceThinking?: boolean;
    enableThinkingField?: boolean;
  } = {},
): Record<string, unknown> {
  const effectiveEffort = request.reasoningEffort ?? (options.forceThinking ? 'medium' : undefined);
  const allowThinking =
    options.includeThinking !== false &&
    Boolean(effectiveEffort) &&
    (options.forceThinking === true || !hasUnsignedAssistantToolUseInCurrentTurn(request.messages));
  const thinkingBudget =
    allowThinking && effectiveEffort ? ANTHROPIC_THINKING_BUDGETS[effectiveEffort] : undefined;
  // Strip historical thinking blocks whenever thinking is disabled (including
  // 400 fallback retries and unsigned-turn downgrades) so gateways that reject
  // thinking never see stale thinking blocks on retry.
  const messages = request.messages
    .map((message) => renderAnthropicMessage(message, thinkingBudget !== undefined))
    .filter((message): message is Record<string, unknown> => message !== null);
  // One breakpoint at the tail caches the whole prefix for the next step.
  if (request.promptCache && messages.length > 0) {
    applyCacheControl(messages[messages.length - 1]!);
  }
  let maxTokens = request.maxTokens ?? DEFAULT_MAX_TOKENS;
  if (thinkingBudget !== undefined && maxTokens <= thinkingBudget) {
    maxTokens = thinkingBudget + 4_096;
  }
  const body: Record<string, unknown> = {
    model: request.model,
    max_tokens: maxTokens,
    messages,
    stream: true,
  };
  if (thinkingBudget !== undefined) {
    body['thinking'] = { type: 'enabled', budget_tokens: thinkingBudget };
  }
  if (options.enableThinkingField === true) {
    body['enable_thinking'] = true;
  }
  const system = renderAnthropicSystem(request);
  if (system !== null) body['system'] = system;
  if (request.temperature !== undefined && thinkingBudget === undefined) {
    body['temperature'] = request.temperature;
  }
  if (request.tools.length > 0) {
    body['tools'] = request.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.inputSchema,
    }));
  }
  return body;
}

/**
 * Prefer the stable/dynamic split so the stable block (and the tool schemas
 * before it) stays cached even when dynamic sections change.
 */
function renderAnthropicSystem(request: LlmRequest): unknown[] | string | null {
  const parts = request.systemParts?.filter((part) => part.text.trim().length > 0) ?? [];
  if (parts.length > 0) {
    return parts.map((part) => ({
      type: 'text',
      text: part.text,
      ...(part.cache ? { cache_control: CACHE_CONTROL } : {}),
    }));
  }
  return request.system.trim() ? request.system : null;
}

function applyCacheControl(message: Record<string, unknown>): void {
  const content = message['content'];
  if (typeof content === 'string') {
    if (content.length > 0) {
      message['content'] = [{ type: 'text', text: content, cache_control: CACHE_CONTROL }];
    }
    return;
  }
  if (!Array.isArray(content)) return;
  for (let index = content.length - 1; index >= 0; index -= 1) {
    const block = content[index];
    if (!block || typeof block !== 'object') continue;
    const type = (block as Record<string, unknown>)['type'];
    if (type === 'text' || type === 'tool_result') {
      (block as Record<string, unknown>)['cache_control'] = CACHE_CONTROL;
      return;
    }
  }
}

function renderAnthropicMessage(
  message: LlmMessage,
  includeThinking: boolean,
): Record<string, unknown> | null {
  if (typeof message.content === 'string') {
    return { role: message.role, content: message.content };
  }
  const blocks = includeThinking
    ? message.content.filter((block) => block.type !== 'thinking' || Boolean(block.signature))
    : message.content.filter((block) => block.type !== 'thinking');
  // Deliberate downgrade: an aborted assistant turn containing only a thinking
  // block has no visible content left once thinking is stripped, and Anthropic
  // rejects empty `content: []` messages with 400.
  if (blocks.length === 0) return null;
  return {
    role: message.role,
    content: blocks.map(renderAnthropicBlock),
  };
}

function renderAnthropicBlock(block: LlmContentBlock): Record<string, unknown> {
  switch (block.type) {
    case 'text':
      return { type: 'text', text: block.text };
    case 'thinking':
      return { type: 'thinking', thinking: block.thinking, signature: block.signature ?? '' };
    case 'image':
      return {
        type: 'image',
        source: { type: 'base64', media_type: block.mediaType, data: block.data },
      };
    case 'tool_use':
      return { type: 'tool_use', id: block.id, name: block.name, input: block.input };
    case 'tool_result':
      return {
        type: 'tool_result',
        tool_use_id: block.toolUseId,
        content:
          block.images && block.images.length > 0
            ? [
                ...(block.content ? [{ type: 'text', text: block.content }] : []),
                ...block.images.map((image) => ({
                  type: 'image',
                  source: { type: 'base64', media_type: image.mediaType, data: image.data },
                })),
              ]
            : block.content,
        ...(block.isError ? { is_error: true } : {}),
      };
  }
}

function parseAnthropicEvent(event: SseEvent): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(event.data) as unknown;
    return asRecord(parsed);
  } catch (error) {
    throw new LlmRequestError('protocol', 'invalid Anthropic SSE JSON', {
      cause: error,
    });
  }
}

function mapAnthropicStopReason(reason: string | null): FinishReason {
  switch (reason) {
    case 'end_turn':
    case 'stop_sequence':
      return 'stop';
    case 'max_tokens':
      return 'length';
    case 'tool_use':
      return 'tool_use';
    case 'refusal':
      return 'content_filter';
    case null:
      return 'stop';
    default:
      return 'error';
  }
}

function usageSnapshot(
  inputTokens: number,
  outputTokens: number,
  cacheReadTokens: number,
  cacheWriteTokens: number,
): Usage {
  return {
    inputTokens,
    outputTokens,
    ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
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
