import { VERSION } from '../../version.js';
import { StdioRpcError } from '../stdio-rpc.js';
import { initializeCodexAppServer, spawnCodexAppServer } from './rpc.js';
import type { NativeSessionDeleteResult } from '../RuntimeDriver.js';

export interface DeleteCodexThreadOptions {
  threadId: string;
  cwd?: string;
  env: NodeJS.ProcessEnv;
  command?: string;
  timeoutMs?: number;
}

/**
 * Remove one Codex thread through `codex app-server`.
 *
 * `thread/delete` removes the rollout for good; app-servers that predate it
 * only offer `thread/archive` (moves it to `archived_sessions/`, out of every
 * list), which is the closest sanctioned option. A thread the server no longer
 * knows is treated as already gone.
 */
export async function deleteCodexThread(options: DeleteCodexThreadOptions): Promise<NativeSessionDeleteResult> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const conn = spawnCodexAppServer({
    ...(options.command ? { command: options.command } : {}),
    cwd: options.cwd,
    env: options.env,
    requestTimeoutMs: timeoutMs,
  });
  try {
    await initializeCodexAppServer(conn, { name: 'paboot', version: VERSION });
    const params = { threadId: options.threadId };
    try {
      await conn.request('thread/delete', params, timeoutMs);
      return 'deleted';
    } catch (err) {
      if (isThreadMissing(err)) return 'deleted';
      if (!isUnknownMethod(err)) throw err;
    }
    try {
      await conn.request('thread/archive', params, timeoutMs);
      return 'archived';
    } catch (err) {
      if (isThreadMissing(err)) return 'deleted';
      if (isUnknownMethod(err)) return 'unsupported';
      throw err;
    }
  } finally {
    await conn.close();
  }
}

/** JSON-RPC "method not found", or serde's "unknown variant" for the method tag. */
function isUnknownMethod(err: unknown): boolean {
  if (!(err instanceof StdioRpcError)) return false;
  return err.code === -32601 || /unknown variant|method not found/i.test(err.message);
}

function isThreadMissing(err: unknown): boolean {
  if (!(err instanceof StdioRpcError)) return false;
  return /(thread|rollout|conversation)[^]*not found|no (such )?thread/i.test(err.message);
}
