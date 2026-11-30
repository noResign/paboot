import { createMcpClient } from '../runtimes/builtin/mcp/factory.js';
import type { ToolServerSpec } from '../runtimes/types.js';
import type { McpServerTestResponse } from '../types/api.js';

export interface ProbeMcpServerOptions {
  cwd?: string;
  timeoutMs?: number;
}

/** Connect to one server, list its tools, and always tear the client down. */
export async function probeMcpServer(
  spec: ToolServerSpec,
  options: ProbeMcpServerOptions = {},
): Promise<McpServerTestResponse> {
  const client = createMcpClient(spec, {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    requestTimeoutMs: options.timeoutMs ?? 8_000,
  });
  try {
    await client.connect();
    const tools = await client.listTools();
    return {
      ok: true,
      tools: tools.map((tool) => ({ name: tool.name, description: tool.description })),
    };
  } catch (err) {
    return {
      ok: false,
      tools: [],
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    await client.close().catch(() => undefined);
  }
}
