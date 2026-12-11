/** Database row type for user-managed MCP servers. */

export interface McpServerRow {
  id: string;
  name: string;
  transport: 'stdio' | 'http' | 'sse';
  command: string | null;
  args: string | null;
  env: string | null;
  url: string | null;
  headers: string | null;
  enabled: number;
  created_at: number;
  updated_at: number;
}
