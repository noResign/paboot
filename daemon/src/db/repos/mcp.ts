import type { DatabaseSync } from 'node:sqlite';
import type { Db } from '../db.js';
import type { McpServerRow } from '../rows/index.js';
import { DbRepo } from './base.js';

export class McpRepo extends DbRepo {
  constructor(
    readonly root: Db,
    db: DatabaseSync,
  ) {
    super(db);
  }

  // ---- user-managed MCP servers ----

  listMcpServers(): McpServerRow[] {
    return this.db
      .prepare(`SELECT * FROM mcp_servers ORDER BY created_at ASC`)
      .all() as unknown as McpServerRow[];
  }

  getMcpServer(id: string): McpServerRow | undefined {
    return this.db.prepare(`SELECT * FROM mcp_servers WHERE id = ?`).get(id) as unknown as
      | McpServerRow
      | undefined;
  }

  getMcpServerByName(name: string): McpServerRow | undefined {
    return this.db.prepare(`SELECT * FROM mcp_servers WHERE name = ?`).get(name) as unknown as
      | McpServerRow
      | undefined;
  }

  createMcpServer(row: McpServerRow): void {
    this.db
      .prepare(
        `INSERT INTO mcp_servers
           (id, name, transport, command, args, env, url, headers, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.name,
        row.transport,
        row.command,
        row.args,
        row.env,
        row.url,
        row.headers,
        row.enabled,
        row.created_at,
        row.updated_at,
      );
  }

  updateMcpServer(row: McpServerRow): void {
    this.db
      .prepare(
        `UPDATE mcp_servers SET
           name = ?, transport = ?, command = ?, args = ?, env = ?, url = ?, headers = ?,
           enabled = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        row.name,
        row.transport,
        row.command,
        row.args,
        row.env,
        row.url,
        row.headers,
        row.enabled,
        row.updated_at,
        row.id,
      );
  }

  deleteMcpServer(id: string): boolean {
    return this.db.prepare(`DELETE FROM mcp_servers WHERE id = ?`).run(id).changes > 0;
  }
}
