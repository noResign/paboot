// Transport contract types: mcp.
// Re-exported through `types/api.ts`; keep existing imports on that path.
// ---- MCP servers (user-managed) ----

export type McpServerTransport = 'stdio' | 'http' | 'sse';

/** List row: credential-bearing env/header *values* never appear here. */
export interface McpServerDto {
  id: string;
  name: string;
  transport: McpServerTransport;
  command: string | null;
  args: string[];
  envKeys: string[];
  url: string | null;
  headerKeys: string[];
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface McpServersResponse {
  servers: McpServerDto[];
}

/** Editor row: includes env/header values. */
export interface McpServerDetailDto extends McpServerDto {
  env: Record<string, string>;
  headers: Record<string, string>;
}

export interface McpServerResponse {
  server: McpServerDetailDto;
}

export interface McpServerRequest {
  name: string;
  transport: McpServerTransport;
  command?: string | null;
  args?: string[] | null;
  env?: Record<string, string> | null;
  url?: string | null;
  headers?: Record<string, string> | null;
  enabled?: boolean;
}

export interface McpServerToolDto {
  name: string;
  description: string;
}

export interface McpServerTestResponse {
  ok: boolean;
  tools: McpServerToolDto[];
  error?: string;
}
