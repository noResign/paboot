import http, { type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';

import { buildOpenAIBody, OpenAIProvider } from '../src/llm/openai';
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
    provider: 'deepseek',
    model: 'deepseek-chat',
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
    maxTokens: 256,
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

const openAIFrames = [
  'data: {"choices":[{"delta":{"content":"Hi "},"finish_reason":null}]}\n\n',
  'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"Read","arguments":"{\\"file"}}]}}]}\n\n',
  'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"_path\\":\\"x\\"}"}}]}}]}\n\n',
  'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
  'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":4,"prompt_tokens_details":{"cached_tokens":2}}}\n\n',
  'data: [DONE]\n\n',
];

describe('OpenAI-compatible provider', () => {
  it('streams text, tool call arguments, usage and finish; complete() aggregates the same stream', async () => {
    let capturedBody: Record<string, unknown> | null = null;
    let capturedAuth: string | undefined;
    const baseUrl = await listen((req, res) => {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        capturedBody = JSON.parse(body) as Record<string, unknown>;
        capturedAuth = req.headers.authorization;
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (const frame of openAIFrames) {
          const middle = Math.floor(frame.length / 3);
          res.write(frame.slice(0, middle));
          res.write(frame.slice(middle, middle * 2));
          res.write(frame.slice(middle * 2));
        }
        res.end();
      });
    });
    const provider = new OpenAIProvider({
      id: 'deepseek',
      baseUrl,
      apiKey: 'sk-test',
    });

    const chunks = await collect(provider.stream(request()));
    expect(chunks).toContainEqual({ type: 'text_delta', text: 'Hi ' });
    expect(chunks).toContainEqual({
      type: 'tool_call_start',
      index: 0,
      id: 'call_1',
      name: 'Read',
    });
    expect(chunks).toContainEqual({
      type: 'usage',
      usage: { inputTokens: 8, outputTokens: 4, cacheReadTokens: 2 },
      contextTokens: 10,
    });
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: 'tool_use' });
    expect(capturedAuth).toBe('Bearer sk-test');
    expect(capturedBody).toMatchObject({
      model: 'deepseek-chat',
      stream: true,
      max_completion_tokens: 256,
      stream_options: { include_usage: true },
      tools: [
        {
          type: 'function',
          function: { name: 'Read', description: 'Read a text file' },
        },
      ],
    });

    const completion = await provider.complete(request());
    expect(completion.text).toBe('Hi ');
    expect(completion.finishReason).toBe('tool_use');
    expect(completion.toolCalls).toEqual<LlmToolCall[]>([
      { id: 'call_1', name: 'Read', arguments: '{"file_path":"x"}' },
    ]);
    expect(completion.usage).toMatchObject({ inputTokens: 8, outputTokens: 4 });
  });

  it('falls back to max_tokens when a gateway rejects max_completion_tokens', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    let calls = 0;
    const baseUrl = await listen((req, res) => {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        calls += 1;
        bodies.push(JSON.parse(body) as Record<string, unknown>);
        if (calls === 1) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({
            error: {
              message: "Unsupported parameter: 'max_completion_tokens'. Use 'max_tokens' instead.",
            },
          }));
          return;
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (const frame of openAIFrames) res.write(frame);
        res.end();
      });
    });
    const provider = new OpenAIProvider({ id: 'gateway', baseUrl, apiKey: 'sk-test' });

    const chunks = await collect(provider.stream(request()));

    expect(calls).toBe(2);
    expect(bodies[0]).toMatchObject({ max_completion_tokens: 256 });
    expect(bodies[0]).not.toHaveProperty('max_tokens');
    expect(bodies[1]).toMatchObject({ max_tokens: 256 });
    expect(bodies[1]).not.toHaveProperty('max_completion_tokens');
    expect(chunks.some((chunk) => chunk.type === 'text_delta')).toBe(true);
  });

  it('renders system, image, assistant tool_calls and tool results', () => {
    const body = buildOpenAIBody(
      {
        ...request(),
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'look' },
              { type: 'image', mediaType: 'image/jpeg', data: '/9j/' },
            ],
          },
          {
            role: 'assistant',
            content: [
              { type: 'text', text: 'checking' },
              { type: 'tool_use', id: 'call_9', name: 'Read', input: { file_path: 'a.ts' } },
            ],
          },
          {
            role: 'user',
            content: [{ type: 'tool_result', toolUseId: 'call_9', content: 'file body' }],
          },
        ],
      },
      { maxTokensField: 'max_completion_tokens' },
    );

    expect(body['max_completion_tokens']).toBe(256);
    expect(body['messages']).toEqual([
      { role: 'system', content: 'You are paboot.' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'look' },
          { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/' } },
        ],
      },
      {
        role: 'assistant',
        content: 'checking',
        tool_calls: [
          {
            id: 'call_9',
            type: 'function',
            function: { name: 'Read', arguments: '{"file_path":"a.ts"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'call_9', content: 'file body' },
    ]);
  });

  it('can disable stream usage for stricter compatible gateways', () => {
    const body = buildOpenAIBody(request(), { includeStreamUsage: false });
    expect(body).not.toHaveProperty('stream_options');
  });

  it('emits tool_result images in a trailing user message after role: tool', () => {
    const body = buildOpenAIBody({
      ...request(),
      messages: [
        {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'call_img', name: 'Read', input: { file_path: 'a.png' } }],
        },
        {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              toolUseId: 'call_img',
              content: '[image: a.png]',
              images: [{ type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=' }],
            },
          ],
        },
      ],
    });

    expect(body['messages']).toEqual([
      { role: 'system', content: 'You are paboot.' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_img',
            type: 'function',
            function: { name: 'Read', arguments: '{"file_path":"a.png"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'call_img', content: '[image: a.png]' },
      {
        role: 'user',
        content: [
          {
            type: 'image_url',
            image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' },
          },
        ],
      },
    ]);
  });

  it('forwards reasoningEffort and retries without reasoning_effort when a gateway rejects it', async () => {
    expect(buildOpenAIBody({ ...request(), reasoningEffort: 'xhigh' })['reasoning_effort']).toBe('high');
    expect(buildOpenAIBody({ ...request(), reasoningEffort: 'medium' })['reasoning_effort']).toBe('medium');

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
          res.end(JSON.stringify({ error: { message: "Unknown parameter: 'reasoning_effort'" } }));
          return;
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (const frame of openAIFrames) res.write(frame);
        res.end();
      });
    });
    const provider = new OpenAIProvider({ id: 'gateway', baseUrl, apiKey: 'sk-test' });
    const chunks = await collect(provider.stream({ ...request(), reasoningEffort: 'high' }));

    expect(calls).toBe(2);
    expect(bodies[0]).toMatchObject({ reasoning_effort: 'high' });
    expect(bodies[1]).not.toHaveProperty('reasoning_effort');
    expect(chunks.some((chunk) => chunk.type === 'text_delta')).toBe(true);
  });

  it('does not retry after a text chunk was emitted', async () => {
    let calls = 0;
    const baseUrl = await listen((_req, res) => {
      calls += 1;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end('data: {"choices":[{"delta":{"content":"partial"},"finish_reason":null}]}\n\n');
    });
    const provider = new OpenAIProvider({
      id: 'deepseek',
      baseUrl,
      apiKey: 'sk-test',
      retry: { sleep: async () => undefined, maxAttempts: 3 },
    });

    await expect(collect(provider.stream(request()))).rejects.toMatchObject({
      code: 'stream_incomplete',
    });
    expect(calls).toBe(1);
  });

  it('retries a server error before the first chunk', async () => {
    let calls = 0;
    const baseUrl = await listen((_req, res) => {
      calls += 1;
      if (calls === 1) {
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'busy' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(
        'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n' +
          'data: [DONE]\n\n',
      );
    });
    const provider = new OpenAIProvider({
      id: 'deepseek',
      baseUrl,
      apiKey: 'sk-test',
      retry: { sleep: async () => undefined, maxAttempts: 2 },
    });

    const chunks = await collect(provider.stream(request()));
    expect(calls).toBe(2);
    expect(chunks).toContainEqual({ type: 'text_delta', text: 'ok' });
  });

  it('retries with enable_thinking: true when a thinking-only gateway requires it and caches the requirement', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const baseUrl = await listen((req, res) => {
      let raw = '';
      req.setEncoding('utf8');
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        bodies.push(parsed);
        if (parsed['enable_thinking'] !== true) {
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
        for (const frame of openAIFrames) res.write(frame);
        res.end();
      });
    });

    const provider = new OpenAIProvider({ id: 'dashscope', baseUrl, apiKey: 'sk-test' });
    const first = await collect(provider.stream({ ...request(), model: 'qwen3-thinking' }));
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).not.toHaveProperty('enable_thinking');
    expect(bodies[1]).toMatchObject({ enable_thinking: true });
    expect(first.some((chunk) => chunk.type === 'text_delta')).toBe(true);

    // Second call to the same baseUrl + model sends enable_thinking immediately without a 400 round trip.
    const second = await collect(provider.stream({ ...request(), model: 'qwen3-thinking' }));
    expect(bodies).toHaveLength(3);
    expect(bodies[2]).toMatchObject({ enable_thinking: true });
    expect(second.some((chunk) => chunk.type === 'text_delta')).toBe(true);
  });

  it('replays reasoning_content only for assistant messages in the active tool-use turn', () => {
    const body = buildOpenAIBody({
      ...request(),
      messages: [
        { role: 'user', content: 'first question' },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'old turn thought' },
            { type: 'text', text: 'first answer' },
          ],
        },
        { role: 'user', content: 'debug agy error' },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'reproduce with bash first' },
            { type: 'tool_use', id: 'call_1', name: 'Bash', input: { command: 'agy -p' } },
          ],
        },
        {
          role: 'user',
          content: [{ type: 'tool_result', toolUseId: 'call_1', content: 'location not eligible' }],
        },
      ],
    });

    const wire = body['messages'] as Array<Record<string, unknown>>;
    expect(wire[2]).toEqual({ role: 'assistant', content: 'first answer' });
    expect(wire[2]).not.toHaveProperty('reasoning_content');
    expect(wire[4]).toEqual({
      role: 'assistant',
      content: null,
      reasoning_content: 'reproduce with bash first',
      tool_calls: [
        {
          id: 'call_1',
          type: 'function',
          function: { name: 'Bash', arguments: '{"command":"agy -p"}' },
        },
      ],
    });
  });

  it('retries without reasoning_content when a strict gateway rejects it and caches the fallback', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const baseUrl = await listen((req, res) => {
      let raw = '';
      req.setEncoding('utf8');
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        bodies.push(parsed);
        const hasReasoningContent = (parsed['messages'] as Array<Record<string, unknown>>).some(
          (msg) => msg['reasoning_content'] !== undefined,
        );
        if (hasReasoningContent) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              error: { message: "Unknown field 'reasoning_content' in messages[2]" },
            }),
          );
          return;
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (const frame of openAIFrames) res.write(frame);
        res.end();
      });
    });

    const provider = new OpenAIProvider({ id: 'strict-gateway', baseUrl, apiKey: 'sk-test' });
    const reqWithThinking: LlmRequest = {
      ...request(),
      model: 'strict-model',
      messages: [
        { role: 'user', content: 'check' },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'step 1 plan' },
            { type: 'tool_use', id: 'call_1', name: 'Read', input: { file_path: 'a.ts' } },
          ],
        },
        {
          role: 'user',
          content: [{ type: 'tool_result', toolUseId: 'call_1', content: 'ok' }],
        },
      ],
    };

    const first = await collect(provider.stream(reqWithThinking));
    expect(bodies).toHaveLength(2);
    expect((bodies[0]!['messages'] as Array<Record<string, unknown>>)[2]).toHaveProperty(
      'reasoning_content',
      'step 1 plan',
    );
    expect((bodies[1]!['messages'] as Array<Record<string, unknown>>)[2]).not.toHaveProperty(
      'reasoning_content',
    );
    expect(first.some((chunk) => chunk.type === 'text_delta')).toBe(true);

    // Subsequent call skips reasoning_content immediately without a 400 round trip.
    const second = await collect(provider.stream(reqWithThinking));
    expect(bodies).toHaveLength(3);
    expect((bodies[2]!['messages'] as Array<Record<string, unknown>>)[2]).not.toHaveProperty(
      'reasoning_content',
    );
    expect(second.some((chunk) => chunk.type === 'text_delta')).toBe(true);
  });
});
