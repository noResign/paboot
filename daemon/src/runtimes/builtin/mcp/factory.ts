import type { ToolServerSpec } from '../../types.js';
import { McpClient, type McpClientLike } from './client.js';
import { RemoteMcpClient } from './remote-client.js';

export interface McpClientFactoryOptions {
  cwd?: string;
  requestTimeoutMs?: number;
}

export function createMcpClient(
  spec: ToolServerSpec,
  options: McpClientFactoryOptions = {},
): McpClientLike {
  if (spec.transport === 'stdio') {
    return new McpClient({
      spec,
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options.requestTimeoutMs === undefined
        ? {}
        : { requestTimeoutMs: options.requestTimeoutMs }),
    });
  }
  return new RemoteMcpClient(spec, {
    ...(options.requestTimeoutMs === undefined
      ? {}
      : { requestTimeoutMs: options.requestTimeoutMs }),
  });
}
