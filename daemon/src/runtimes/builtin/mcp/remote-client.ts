import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import type { RemoteToolServerSpec } from '../../types.js';
import type { ToolResult } from '../tools/types.js';
import {
  McpClientError,
  parseToolDefinition,
  parseToolResult,
  type McpClientLike,
  type McpToolDefinition,
} from './client.js';

export interface RemoteMcpClientOptions {
  requestTimeoutMs?: number;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;

/**
 * MCP client for remote `http` (Streamable HTTP) and `sse` (legacy HTTP+SSE)
 * servers. Thin adapter over the official SDK so the builtin provider sees the
 * same connect/listTools/callTool/close surface as the stdio client.
 */
export class RemoteMcpClient implements McpClientLike {
  readonly name: string;
  private client: Client | null = null;
  private connectPromise: Promise<void> | null = null;
  private closed = false;

  constructor(
    private readonly spec: RemoteToolServerSpec,
    private readonly options: RemoteMcpClientOptions = {},
  ) {
    this.name = spec.name;
  }

  async connect(): Promise<void> {
    if (this.closed) throw new McpClientError('client is closed', 'closed');
    if (!this.connectPromise) {
      this.connectPromise = this.initialize().catch((error: unknown) => {
        this.connectPromise = null;
        void this.close();
        throw error;
      });
    }
    return this.connectPromise;
  }

  private async initialize(): Promise<void> {
    const client = new Client(
      { name: 'paboot-builtin', version: '1.0.0' },
      { capabilities: {} },
    );
    this.client = client;
    try {
      const transport = this.createTransport();
      await withTimeout(client.connect(transport), this.timeout(), `connect ${this.name}`);
    } catch (error) {
      throw new McpClientError(
        `failed to connect to MCP server ${this.name}: ${
          error instanceof Error ? error.message : String(error)
        }`,
        'protocol',
        error,
      );
    }
  }

  private createTransport(): StreamableHTTPClientTransport | SSEClientTransport {
    const url = new URL(this.spec.url);
    if (this.spec.transport === 'sse') {
      const headers = this.spec.headers;
      return new SSEClientTransport(url, {
        // The SSE *stream* is opened by EventSource, which ignores
        // `requestInit`; wrap its fetch so auth headers reach the GET too.
        eventSourceInit: {
          fetch: ((input: string | URL, init: RequestInit = {}) => {
            const merged = new Headers(init.headers);
            for (const [key, value] of Object.entries(headers)) merged.set(key, value);
            return fetch(input, { ...init, headers: merged });
          }) as typeof fetch,
        },
        requestInit: { headers },
      });
    }
    return new StreamableHTTPClientTransport(url, {
      requestInit: { headers: this.spec.headers },
    });
  }

  async listTools(): Promise<McpToolDefinition[]> {
    await this.connect();
    try {
      const result = await withTimeout(
        this.requireClient().listTools(),
        this.timeout(),
        `tools/list ${this.name}`,
      );
      const tools = Array.isArray((result as { tools?: unknown }).tools)
        ? ((result as { tools: unknown[] }).tools as unknown[])
        : [];
      return tools.map((raw, index) => parseToolDefinition(raw, index));
    } catch (error) {
      if (error instanceof McpClientError) throw error;
      throw new McpClientError(
        `failed to list tools from MCP server ${this.name}: ${
          error instanceof Error ? error.message : String(error)
        }`,
        'protocol',
        error,
      );
    }
  }

  async callTool(name: string, input: unknown): Promise<ToolResult> {
    await this.connect();
    try {
      const result = await withTimeout(
        this.requireClient().callTool({
          name,
          arguments: isRecord(input) ? input : {},
        }),
        this.timeout(),
        `tools/call ${this.name}/${name}`,
      );
      return parseToolResult(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { content: `MCP tool ${name} failed: ${message}`, isError: true };
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    const client = this.client;
    this.client = null;
    this.connectPromise = null;
    if (client) await client.close().catch(() => undefined);
  }

  private timeout(): number {
    return this.options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  private requireClient(): Client {
    if (!this.client) throw new McpClientError(`MCP server ${this.name} is not connected`, 'closed');
    return this.client;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new McpClientError(`MCP ${label} timed out after ${ms}ms`, 'protocol'));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
