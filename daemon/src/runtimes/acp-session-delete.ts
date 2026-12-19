import type { StdioRpcConnection } from './stdio-rpc.js';
import type { NativeSessionDeleteResult } from './RuntimeDriver.js';

export interface DeleteAcpSessionOptions {
  sessionId: string;
  /** Spawn the agent (`dsh acp`, `agy acp`); the helper owns closing it. */
  spawn(): StdioRpcConnection;
  /** Runtime-specific ACP handshake; must report `sessionCapabilities.delete`. */
  initialize(conn: StdioRpcConnection): Promise<{ deleteSession: boolean }>;
  timeoutMs?: number;
}

/**
 * Delete one ACP session via `session/delete`, the protocol's only sanctioned
 * way. It is capability-gated: an agent that does not advertise
 * `sessionCapabilities.delete` is left untouched (`unsupported`) rather than
 * having its private store edited behind its back. ACP defines the call as
 * idempotent, so an unknown id is success.
 */
export async function deleteAcpSession(options: DeleteAcpSessionOptions): Promise<NativeSessionDeleteResult> {
  const conn = options.spawn();
  try {
    const caps = await options.initialize(conn);
    if (!caps.deleteSession) return 'unsupported';
    await conn.request('session/delete', { sessionId: options.sessionId }, options.timeoutMs ?? 30_000);
    return 'deleted';
  } finally {
    await conn.close();
  }
}
