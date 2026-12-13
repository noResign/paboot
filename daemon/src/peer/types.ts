/**
 * Wire + storage shapes for cross-machine agent sharing (P3).
 *
 * v2 exposes one of two access levels. Read access is an enforced ceiling;
 * write access deliberately matches the local agent's execution capability.
 */

export const PEER_PROTOCOL_VERSION = 2;

export type PeerAccess = 'read' | 'write';

export interface ExposedAgentContract {
  agentId: string;
  /** Display name on the other machine; defaults to the local name. */
  publicName: string;
  /** One-line description shown in the peer's agent picker. */
  summary: string;

  access: PeerAccess;

  maxConcurrentRuns: number;
  quota: {
    runsPerHour: number;
    maxInputTokensPerRun: number;
    maxWallClockMs: number;
  };
  /** Whether a peer-triggered run may write into this machine's memory. */
  capture: boolean;

  protocolVersion: number;
  /** Bumped on every edit; B uses it to notice a changed contract. */
  version: number;

}

/** The subset of an agent a contract needs. Keeps peer/ free of the agents module. */
export interface ContractAgent {
  id: string;
  name: string;
  summary: string;
  /** `peer` agents cannot be re-exposed (no chaining). */
  kind?: string;
  /** `kind='runtime'` only; builtin and Claude are shareable in v2. */
  runtime?: string | null;
  /** The local agent's own ceiling crosses the machine contract. */
  readOnly?: boolean;
}

export interface ContractDefaults {
  quota?: Partial<ExposedAgentContract['quota']>;
  maxConcurrentRuns?: number;
  capture?: boolean;
  publicName?: string;
  summary?: string;
}

export interface ExposedAgentDto {
  agentId: string;
  enabled: boolean;
  contract: ExposedAgentContract;
  hasTokens: boolean;
}

export interface CreatedInvite {
  id: string;
  /** Raw one-time token. Only the hash is stored. */
  token: string;
  agentIds: string[];
  expiresAt: number;
}

export interface GuestTokenInfo {
  tokenId: string;
  peerId: string;
  agentIds: string[];
}

/** What auth can resolve: an issued token, or a not-yet-redeemed invite. */
export interface GuestCredential extends GuestTokenInfo {
  inviteId?: string;
}

/** The first SSE frame of a peer run; tells B what it is attached to. */
export interface PeerMetaEvent {
  type: 'peer_meta';
  /** A-side run id. B stores it as `remote_run_id` for cancel/reconcile. */
  runId: string;
  threadKey: string;
  cwd: string;
  contractVersion: number;
  threadResumed: boolean;
  agent: { id: string; name: string };
}
