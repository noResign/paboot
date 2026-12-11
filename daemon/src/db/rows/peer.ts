/** Database row types for peer connections and their credentials. */

/** A's authorization for one exposed agent. `contract_json` holds the full body. */
export interface ExposedAgentRow {
  agent_id: string;
  contract_json: string;
  enabled: number;
  created_at: number;
  updated_at: number;
}

/** `in` = the other daemon connects to us; `out` = we connect to it. */
export interface PeerRow {
  /** Local connection id. One connection addresses exactly one agent. */
  id: string;
  direction: 'in' | 'out';
  /** The other daemon's stable identity (`serverId`). */
  server_id: string;
  /** Only for outbound connections: the remote agent this one talks to. */
  remote_agent_id: string | null;
  label: string;
  base_url: string;
  fingerprint: string | null;
  token_cipher: string | null;
  last_seen_at: number | null;
  created_at: number;
}

export interface PeerTokenRow {
  id: string;
  peer_id: string;
  token_hash: string;
  /** JSON array of agent ids this token may address. */
  scopes: string;
  created_at: number;
  /** Inherited from the invite; NULL = never expires (legacy rows). */
  expires_at: number | null;
  revoked_at: number | null;
  last_used_at: number | null;
}

export interface PeerInviteRow {
  id: string;
  token_hash: string;
  /** JSON array of exposed agent ids. */
  agent_ids: string;
  expires_at: number;
  single_use: number;
  consumed_at: number | null;
  created_at: number;
}

export interface PeerThreadRow {
  peer_id: string;
  thread_key: string;
  agent_id: string;
  session_id: string;
  created_at: number;
}
