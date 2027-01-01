import http, { type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';

import { AnthropicProvider, buildAnthropicBody } from '../src/llm/anthropic';
import { LlmRequestError } from '../src/llm/errors';
import { aggregateCompletion } from '../src/llm/complete';
import type { LlmChunk, LlmRequest, LlmToolCall } from '../src/llm/types';

const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

function request(signal = new AbortController().signal): LlmRequest {
  return {
    provider: 'anthropic',
    model: 'claude-sonnet-4-6',
    system: 'You are paboot.',
    messages: [{ role: 'user', content: 'read the file' }],
    tools: [
      {
        name: 'Read',
        description: 'Read a text file',
        inputSchema: {
          type: 'object',
          properties: { file_path: { type: 'string' } },
          required: ['file_path'],
        },
      },
    ],
    maxTokens: 512,
    signal,
  };
}

async function listen(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  server.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function collect(stream: AsyncIterable<LlmChunk>): Promise<LlmChunk[]> {
  const chunks: LlmChunk[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

const anthropicFrames = [
  'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":12,"cache_read_input_tokens":3}}}\n\n',
  'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hello "}}\n\n',
  'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"tool-1","name":"Read","input":{}}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"file_path\\":"}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"\\"src/a.ts\\"}"}}\n\n',
  'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":9}}\n\n',
  'event: message_stop\ndata: {"type":"message_stop"}\n\n',
];

describe('Anthropic provider', () => {
  it('streams text, tool deltas, usage and finish; complete() aggregates the same stream', async () => {
    let capturedBody: Record<string, unknown> | null = null;
    let capturedHeaders: http.IncomingHttpHeaders | null = null;
    const baseUrl = await listen((req, res) => {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        capturedBody = JSON.parse(body) as Record<string, unknown>;
        capturedHeaders = req.headers;
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (const frame of anthropicFrames) {
          const middle = Math.floor(frame.length / 2);
          res.write(frame.slice(0, middle));
          res.write(frame.slice(middle));
        }
        res.end();
      });
    });
    const provider = new AnthropicProvider({
      id: 'anthropic',
      baseUrl,
      apiKey: 'sk-ant-test',
      retry: { sleep: async () => undefined },
    });

    const chunks = await collect(provider.stream(request()));
    expect(chunks).toContainEqual({ type: 'text_delta', text: 'hello ' });
    expect(chunks).toContainEqual({
      type: 'tool_call_start',
      index: 1,
      id: 'tool-1',
      name: 'Read',
    });
    expect(chunks).toContainEqual({
      type: 'usage',
      usage: { inputTokens: 12, outputTokens: 9, cacheReadTokens: 3 },
      contextTokens: 15,
    });
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: 'tool_use' });

    expect(capturedHeaders).toMatchObject({
      'x-api-key': 'sk-ant-test',
      'anthropic-version': '2023-06-01',
    });
    expect(capturedBody).toMatchObject({
      model: 'claude-sonnet-4-6',
      system: 'You are paboot.',
      max_tokens: 512,
      stream: true,
      tools: [
        {
          name: 'Read',
          description: 'Read a text file',
          input_schema: expect.any(Object),
        },
      ],
    });

    const completion = await provider.complete(request());
    expect(completion.text).toBe('hello ');
    expect(completion.finishReason).toBe('tool_use');
    expect(completion.toolCalls).toEqual<LlmToolCall[]>([
      { id: 'tool-1', name: 'Read', arguments: '{"file_path":"src/a.ts"}' },
    ]);
    expect(completion.usage).toMatchObject({ inputTokens: 12, outputTokens: 9 });
  });

  it('classifies auth failures and never retries them', async () => {
    let calls = 0;
    const baseUrl = await listen((_req, res) => {
      calls += 1;
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'bad key sk-ant-secret-12345678' } }));
    });
    const provider = new AnthropicProvider({
      id: 'anthropic',
      baseUrl,
      apiKey: 'sk-ant-test',
      retry: { sleep: async () => undefined },
    });

    const error = await collect(provider.stream(request())).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(LlmRequestError);
    expect(error).toMatchObject({ code: 'auth', retryable: false });
    expect(String((error as Error).message)).not.toContain('sk-ant-secret');
    expect(calls).toBe(1);
  });

  it('retries a retryable failure only before any chunk is emitted', async () => {
    let calls = 0;
    const baseUrl = await listen((_req, res) => {
      calls += 1;
      if (calls === 1) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'temporary' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(anthropicFrames.join(''));
    });
    const provider = new AnthropicProvider({
      id: 'anthropic',
      baseUrl,
      apiKey: 'sk-ant-test',
      retry: { sleep: async () => undefined, maxAttempts: 2 },
    });

    const chunks = await collect(provider.stream(request()));
    expect(calls).toBe(2);
    expect(chunks.some((chunk) => chunk.type === 'text_delta')).toBe(true);
  });

  it('fails a stream that ends before message_stop', async () => {
    const baseUrl = await listen((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(anthropicFrames.slice(0, 3).join(''));
    });
    const provider = new AnthropicProvider({
      id: 'anthropic',
      baseUrl,
      apiKey: 'sk-ant-test',
      retry: { sleep: async () => undefined },
    });

    await expect(collect(provider.stream(request()))).rejects.toMatchObject({
      code: 'stream_incomplete',
    });
  });

  it('renders image and tool-result neutral blocks into Anthropic messages', () => {
    const signal = new AbortController().signal;
    const body = buildAnthropicBody({
      ...request(signal),
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'look' },
            { type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=' },
          ],
        },
        {
          role: 'user',
          content: [
            { type: 'tool_result', toolUseId: 'tool-1', content: 'file body', isError: false },
            {
              type: 'tool_result',
              toolUseId: 'tool-2',
              content: '[image: a.png]',
              images: [{ type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=' }],
            },
          ],
        },
      ],
    });

    expect(body['messages']).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'look' },
          {
            type: 'image',
            source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' },
          },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'tool-1', content: 'file body' },
          {
            type: 'tool_result',
            tool_use_id: 'tool-2',
            content: [
              { type: 'text', text: '[image: a.png]' },
              {
                type: 'image',
                source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' },
              },
            ],
          },
        ],
      },
    ]);
  });

  it('adds prompt-cache breakpoints when asked', () => {
    const body = buildAnthropicBody({
      ...request(),
      system: 'stable\n\ndynamic',
      systemParts: [{ text: 'stable', cache: true }, { text: 'dynamic' }],
      promptCache: true,
    });
    expect(body['system']).toEqual([
      { type: 'text', text: 'stable', cache_control: { type: 'ephemeral' } },
      { type: 'text', text: 'dynamic' },
    ]);
    const messages = body['messages'] as Array<{ content: unknown }>;
    expect(messages.at(-1)!.content).toEqual([
      { type: 'text', text: 'read the file', cache_control: { type: 'ephemeral' } },
    ]);
  });

  it('leaves plain requests free of cache_control', () => {
    const body = buildAnthropicBody(request());
    expect(body['system']).toBe('You are paboot.');
    expect(JSON.stringify(body)).not.toContain('cache_control');
  });

  it('maps reasoningEffort to Anthropic extended thinking and retries without it on 400', async () => {
    const body = buildAnthropicBody({ ...request(), reasoningEffort: 'high', temperature: 0.7 });
    expect(body['thinking']).toEqual({ type: 'enabled', budget_tokens: 16_384 });
    expect(body['max_tokens']).toBeGreaterThan(16_384);
    expect(body).not.toHaveProperty('temperature');

    const bodies: Array<Record<string, unknown>> = [];
    let calls = 0;
    const baseUrl = await listen((req, res) => {
      let raw = '';
      req.setEncoding('utf8');
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        calls += 1;
        bodies.push(JSON.parse(raw) as Record<string, unknown>);
        if (calls === 1) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'thinking is not supported for this model' } }));
          return;
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(anthropicFrames.join(''));
      });
    });
    const provider = new AnthropicProvider({
      id: 'anthropic',
      baseUrl,
      apiKey: 'sk-ant-test',
      retry: { sleep: async () => undefined },
    });

    const chunks = await collect(provider.stream({ ...request(), reasoningEffort: 'low' }));
    expect(calls).toBe(2);
    expect(bodies[0]).toHaveProperty('thinking');
    expect(bodies[1]).not.toHaveProperty('thinking');
    expect(chunks.some((chunk) => chunk.type === 'text_delta')).toBe(true);
  });

  it('enables thinking and retries when an Anthropic-compatible gateway requires enable_thinking = True', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const baseUrl = await listen((req, res) => {
      let raw = '';
      req.setEncoding('utf8');
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        bodies.push(parsed);
        if (!parsed['thinking']) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              error: {
                message: 'The value of the enable_thinking parameter is restricted to True.',
              },
            }),
          );
          return;
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(anthropicFrames.join(''));
      });
    });

    const provider = new AnthropicProvider({
      id: 'dashscope-anthropic',
      baseUrl,
      apiKey: 'sk-test',
      retry: { sleep: async () => undefined },
    });

    const first = await collect(provider.stream({ ...request(), model: 'qwen3-thinking' }));
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).not.toHaveProperty('thinking');
    expect(bodies[1]).toMatchObject({ thinking: { type: 'enabled', budget_tokens: 8_192 } });
    expect(first.some((chunk) => chunk.type === 'text_delta')).toBe(true);

    // Subsequent call remembers the requirement and avoids another 400.
    const second = await collect(provider.stream({ ...request(), model: 'qwen3-thinking' }));
    expect(bodies).toHaveLength(3);
    expect(bodies[2]).toMatchObject({ thinking: { type: 'enabled', budget_tokens: 8_192 } });
    expect(second.some((chunk) => chunk.type === 'text_delta')).toBe(true);
  });

  it('aggregates a hand-built chunk stream', async () => {
    async function* chunks(): AsyncIterable<LlmChunk> {
      yield { type: 'reasoning_delta', text: 'think' };
      yield { type: 'text_delta', text: 'answer' };
      yield { type: 'finish', reason: 'stop' };
    }
    await expect(aggregateCompletion(chunks())).resolves.toMatchObject({
      text: 'answer',
      reasoning: 'think',
      finishReason: 'stop',
      toolCalls: [],
    });
  });

  it('keeps thinking enabled across tool-use continuation when signed thinking block is present', () => {
    const withSigned = buildAnthropicBody({
      ...request(),
      reasoningEffort: 'medium',
      messages: [
        { role: 'user', content: 'check file' },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'let me inspect', signature: 'sig-abc' },
            { type: 'tool_use', id: 'tu-1', name: 'Read', input: { file_path: 'a.ts' } },
          ],
        },
        {
          role: 'user',
          content: [{ type: 'tool_result', toolUseId: 'tu-1', content: 'ok' }],
        },
      ],
    });
    expect(withSigned['thinking']).toEqual({ type: 'enabled', budget_tokens: 8_192 });
    const assistant = (withSigned['messages'] as Array<{ content: unknown[] }>)[1]!;
    expect(assistant.content[0]).toEqual({
      type: 'thinking',
      thinking: 'let me inspect',
      signature: 'sig-abc',
    });

    const withoutSigned = buildAnthropicBody({
      ...request(),
      reasoningEffort: 'medium',
      messages: [
        { role: 'user', content: 'check file' },
        {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'tu-1', name: 'Read', input: { file_path: 'a.ts' } }],
        },
        {
          role: 'user',
          content: [{ type: 'tool_result', toolUseId: 'tu-1', content: 'ok' }],
        },
      ],
    });
    expect(withoutSigned).not.toHaveProperty('thinking');

    // Downgrade path (`includeThinking: false`) must strip historical thinking
    // blocks as well so retry requests never fail again with 400.
    const downgraded = buildAnthropicBody(
      {
        ...request(),
        reasoningEffort: 'medium',
        messages: [
          { role: 'user', content: 'check file' },
          {
            role: 'assistant',
            content: [
              { type: 'thinking', thinking: 'secret', signature: 'sig-abc' },
              { type: 'text', text: 'done' },
            ],
          },
          { role: 'user', content: 'next' },
        ],
      },
      { includeThinking: false },
    );
    expect(downgraded).not.toHaveProperty('thinking');
    const downgradedAssistant = (downgraded['messages'] as Array<{ content: unknown[] }>)[1]!;
    expect(downgradedAssistant.content).toEqual([{ type: 'text', text: 'done' }]);
  });

  it('retries with thinking block first when unsigned tool_use omitted thinking, and evicts stale cache on policy change', async () => {
    const bodies: Record<string, unknown>[] = [];
    let rejectThinking = false;
    const baseUrl = await listen((req, res) => {
      let raw = '';
      req.on('data', (chunk) => {
        raw += String(chunk);
      });
      req.on('end', () => {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        bodies.push(parsed);
        if (rejectThinking && (parsed['thinking'] || parsed['enable_thinking'])) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'thinking budget_tokens is not supported' } }));
          return;
        }
        if (!rejectThinking && !parsed['thinking']) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'enable_thinking is restricted to True' } }));
          return;
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(anthropicFrames.join(''));
      });
    });

    const provider = new AnthropicProvider({
      id: 'dashscope-edge',
      baseUrl,
      apiKey: 'sk-test',
      retry: { sleep: async () => undefined },
    });

    // Path A: reasoningEffort is set, but unsigned assistant tool_use omitted thinking on first attempt.
    await collect(
      provider.stream({
        ...request(),
        model: 'qwen3-edge-thinking',
        reasoningEffort: 'medium',
        messages: [
          { role: 'user', content: 'check file' },
          {
            role: 'assistant',
            content: [{ type: 'tool_use', id: 'tu-1', name: 'Read', input: { file_path: 'a.ts' } }],
          },
          {
            role: 'user',
            content: [{ type: 'tool_result', toolUseId: 'tu-1', content: 'ok' }],
          },
        ],
      }),
    );
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).not.toHaveProperty('thinking');
    expect(bodies[1]).toMatchObject({ thinking: { type: 'enabled', budget_tokens: 8_192 } });
    expect(bodies[1]).not.toHaveProperty('enable_thinking');

    // Path B: server later rejects thinking; request without reasoningEffort still downgrades & clears cache.
    rejectThinking = true;
    await collect(provider.stream({ ...request(), model: 'qwen3-edge-thinking' }));
    expect(bodies).toHaveLength(4);
    expect(bodies[2]).toHaveProperty('thinking');
    expect(bodies[3]).not.toHaveProperty('thinking');
    expect(bodies[3]).not.toHaveProperty('enable_thinking');

    // Next call starts clean without hitting the evicted cache entry.
    await collect(provider.stream({ ...request(), model: 'qwen3-edge-thinking' }));
    expect(bodies).toHaveLength(5);
    expect(bodies[4]).not.toHaveProperty('thinking');
  });

  it('strips unsigned thinking blocks even when forceThinking is enabled', () => {
    const body = buildAnthropicBody(
      {
        ...request(),
        messages: [
          { role: 'user', content: 'check' },
          {
            role: 'assistant',
            content: [
              { type: 'thinking', thinking: 'unsigned reasoning' },
              { type: 'tool_use', id: 'tu-1', name: 'Read', input: { file_path: 'a.ts' } },
            ],
          },
          {
            role: 'user',
            content: [{ type: 'tool_result', toolUseId: 'tu-1', content: 'ok' }],
          },
        ],
      },
      { forceThinking: true },
    );

    const assistant = (body['messages'] as Array<{ content: unknown[] }>)[1]!;
    expect(assistant.content).toEqual([
      { type: 'tool_use', id: 'tu-1', name: 'Read', input: { file_path: 'a.ts' } },
    ]);
  });
});
