import { VERSION } from '../../version.js';
import { spawnStdioRpc, type StdioRpcConnection } from '../stdio-rpc.js';
import { asRecord } from './map.js';

/**
 * Transport for `agy acp`: newline-delimited JSON-RPC over stdio (ACP v1).
 * Generic peer plumbing lives in `../stdio-rpc.ts`; this file owns the
 * Antigravity launch command and the ACP handshake.
 */

export const ACP_PROTOCOL_VERSION = 1;

export interface AntigravityAcpOptions {
  bin: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
}

/** Spawn `agy acp` and wrap it in a connection. Does not handshake. */
export function spawnAntigravityAcp(options: AntigravityAcpOptions): StdioRpcConnection {
  return spawnStdioRpc({
    command: options.bin,
    args: ['acp'],
    cwd: options.cwd,
    env: options.env,
    label: 'agy acp',
  });
}

export interface AntigravityAcpCapabilities {
  /** Whether the agent accepts inline image prompt blocks. */
  images: boolean;
  /** Whether the agent supports `session/load`. */
  loadSession: boolean;
  /** Whether the agent advertises `session/resume`. */
  resumeSession: boolean;
  /** Whether the agent advertises `session/delete` (`sessionCapabilities.delete`). */
  deleteSession: boolean;
}

/**
 * Mandatory ACP handshake. A protocol-version mismatch is fatal so we fail fast
 * instead of sending incompatible session requests.
 */
export async function initializeAntigravityAcp(
  connection: StdioRpcConnection,
): Promise<AntigravityAcpCapabilities> {
  const result = await connection.request(
    'initialize',
    {
      protocolVersion: ACP_PROTOCOL_VERSION,
      clientInfo: { name: 'paboot', version: VERSION },
      clientCapabilities: {},
    },
    30_000,
  );
  const negotiated = asRecord(result)?.['protocolVersion'];
  if (typeof negotiated === 'number' && negotiated !== ACP_PROTOCOL_VERSION) {
    throw new Error(`agy acp speaks ACP v${negotiated}; paboot supports v${ACP_PROTOCOL_VERSION}`);
  }
  const agentCaps = asRecord(asRecord(result)?.['agentCapabilities']);
  const prompt = asRecord(agentCaps?.['promptCapabilities']);
  const sessionCaps = asRecord(agentCaps?.['sessionCapabilities']);
  return {
    images: prompt?.['image'] === true,
    loadSession: agentCaps?.['loadSession'] === true,
    resumeSession: sessionCaps?.['resume'] !== undefined && sessionCaps['resume'] !== false,
    deleteSession: sessionCaps?.['delete'] !== undefined && sessionCaps['delete'] !== false,
  };
}
