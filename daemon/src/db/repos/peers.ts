import type { DatabaseSync } from 'node:sqlite';
import type { Db } from '../db.js';
import type {
  ExposedAgentRow,
  PeerInviteRow,
  PeerRow,
  PeerThreadRow,
  PeerTokenRow,
} from '../rows/index.js';
import { DbRepo } from './base.js';

export class PeerRepo extends DbRepo {
  constructor(
    readonly root: Db,
    db: DatabaseSync,
  ) {
    super(db);
  }

  // ---- peer / exposed agents ----

  getExposedAgent(agentId: string): ExposedAgentRow | undefined {
    return this.db
      .prepare(`SELECT * FROM exposed_agents WHERE agent_id = ?`)
      .get(agentId) as unknown as ExposedAgentRow | undefined;
  }

  listExposedAgents(): ExposedAgentRow[] {
    return this.db
      .prepare(`SELECT * FROM exposed_agents ORDER BY created_at ASC`)
      .all() as unknown as ExposedAgentRow[];
  }

  upsertExposedAgent(row: ExposedAgentRow): void {
    this.db
      .prepare(
        `INSERT INTO exposed_agents (agent_id, contract_json, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(agent_id) DO UPDATE SET
           contract_json = excluded.contract_json,
           enabled = excluded.enabled,
           updated_at = excluded.updated_at`,
      )
      .run(row.agent_id, row.contract_json, row.enabled, row.created_at, row.updated_at);
  }

  setExposedAgentEnabled(agentId: string, enabled: boolean, updatedAt: number): void {
    this.db
      .prepare(`UPDATE exposed_agents SET enabled = ?, updated_at = ? WHERE agent_id = ?`)
      .run(enabled ? 1 : 0, updatedAt, agentId);
  }

  deleteExposedAgent(agentId: string): void {
    this.db.prepare(`DELETE FROM exposed_agents WHERE agent_id = ?`).run(agentId);
  }

  getPeer(id: string): PeerRow | undefined {
    return this.db.prepare(`SELECT * FROM peers WHERE id = ?`).get(id) as unknown as PeerRow | undefined;
  }

  listPeers(direction?: 'in' | 'out'): PeerRow[] {
    const sql = direction
      ? `SELECT * FROM peers WHERE direction = ? ORDER BY created_at DESC`
      : `SELECT * FROM peers ORDER BY created_at DESC`;
    return (direction
      ? this.db.prepare(sql).all(direction)
      : this.db.prepare(sql).all()) as unknown as PeerRow[];
  }

  upsertPeer(row: PeerRow): void {
    this.db
      .prepare(
        `INSERT INTO peers
           (id, direction, server_id, remote_agent_id, label, base_url, fingerprint,
            token_cipher, last_seen_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           direction = excluded.direction,
           server_id = excluded.server_id,
           remote_agent_id = excluded.remote_agent_id,
           label = excluded.label,
           base_url = excluded.base_url,
           fingerprint = excluded.fingerprint,
           token_cipher = excluded.token_cipher`,
      )
      .run(
        row.id,
        row.direction,
        row.server_id,
        row.remote_agent_id,
        row.label,
        row.base_url,
        row.fingerprint,
        row.token_cipher,
        row.last_seen_at,
        row.created_at,
      );
  }

  /** One outbound connection per (remote daemon, remote agent). */
  findOutboundPeer(serverId: string, remoteAgentId: string): PeerRow | undefined {
    return this.db
      .prepare(
        `SELECT * FROM peers
         WHERE direction = 'out' AND server_id = ? AND remote_agent_id = ?`,
      )
      .get(serverId, remoteAgentId) as unknown as PeerRow | undefined;
  }

  touchPeer(id: string, at: number): void {
    this.db.prepare(`UPDATE peers SET last_seen_at = ? WHERE id = ?`).run(at, id);
  }

  deletePeer(id: string): void {
    this.db.prepare(`DELETE FROM peers WHERE id = ?`).run(id);
    this.db.prepare(`DELETE FROM peer_tokens WHERE peer_id = ?`).run(id);
  }

  insertPeerToken(row: PeerTokenRow): void {
    this.db
      .prepare(
        `INSERT INTO peer_tokens
           (id, peer_id, token_hash, scopes, created_at, expires_at, revoked_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.peer_id,
        row.token_hash,
        row.scopes,
        row.created_at,
        row.expires_at,
        row.revoked_at,
        row.last_used_at,
      );
  }

  getPeerTokenByHash(tokenHash: string): PeerTokenRow | undefined {
    return this.db
      .prepare(`SELECT * FROM peer_tokens WHERE token_hash = ?`)
      .get(tokenHash) as unknown as PeerTokenRow | undefined;
  }

  listPeerTokens(peerId: string): PeerTokenRow[] {
    return this.db
      .prepare(`SELECT * FROM peer_tokens WHERE peer_id = ? ORDER BY created_at DESC`)
      .all(peerId) as unknown as PeerTokenRow[];
  }

  listAllPeerTokens(): PeerTokenRow[] {
    return this.db
      .prepare(`SELECT * FROM peer_tokens ORDER BY created_at DESC`)
      .all() as unknown as PeerTokenRow[];
  }

  revokePeerToken(id: string, at: number): void {
    this.db.prepare(`UPDATE peer_tokens SET revoked_at = ? WHERE id = ?`).run(at, id);
  }

  setPeerTokenScopes(id: string, scopes: string): void {
    this.db.prepare(`UPDATE peer_tokens SET scopes = ? WHERE id = ?`).run(scopes, id);
  }

  touchPeerToken(id: string, at: number): void {
    this.db.prepare(`UPDATE peer_tokens SET last_used_at = ? WHERE id = ?`).run(at, id);
  }

  insertPeerInvite(row: PeerInviteRow): void {
    this.db
      .prepare(
        `INSERT INTO peer_invites (id, token_hash, agent_ids, expires_at, single_use, consumed_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.token_hash,
        row.agent_ids,
        row.expires_at,
        row.single_use,
        row.consumed_at,
        row.created_at,
      );
  }

  getPeerInviteByHash(tokenHash: string): PeerInviteRow | undefined {
    return this.db
      .prepare(`SELECT * FROM peer_invites WHERE token_hash = ?`)
      .get(tokenHash) as unknown as PeerInviteRow | undefined;
  }

  consumePeerInvite(id: string, at: number): void {
    this.db
      .prepare(`UPDATE peer_invites SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL`)
      .run(at, id);
  }

  getPeerThread(peerId: string, threadKey: string): PeerThreadRow | undefined {
    return this.db
      .prepare(`SELECT * FROM peer_threads WHERE peer_id = ? AND thread_key = ?`)
      .get(peerId, threadKey) as unknown as PeerThreadRow | undefined;
  }

  /** The single remote thread mapped to a hidden session (one thread per session). */
  getPeerThreadBySession(sessionId: string): PeerThreadRow | undefined {
    return this.db
      .prepare(`SELECT * FROM peer_threads WHERE session_id = ?`)
      .get(sessionId) as unknown as PeerThreadRow | undefined;
  }

  insertPeerThread(row: PeerThreadRow): void {
    this.db
      .prepare(
        `INSERT INTO peer_threads (peer_id, thread_key, agent_id, session_id, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(row.peer_id, row.thread_key, row.agent_id, row.session_id, row.created_at);
  }

  setPeerThreadSession(peerId: string, threadKey: string, sessionId: string): void {
    this.db
      .prepare(`UPDATE peer_threads SET session_id = ? WHERE peer_id = ? AND thread_key = ?`)
      .run(sessionId, peerId, threadKey);
  }

}
