import { isReadOnlyBash } from './command-safety.js';

/**
 * Tools that a read-only Bot (`agent.readOnly === true`) is permitted to call
 * without mutating the workspace or external state. Mirrors Builtin's
 * `defaultToolApprovalPolicy` for external runtimes (Claude / Codex / ACP).
 */
const READ_ONLY_ALLOWED_TOOLS = new Set([
  'Read',
  'Grep',
  'Glob',
  'LS',
  'NotebookRead',
  'WebSearch',
  'WebFetch',
  'UserInput',
  // Common ACP / external runtime read-safe aliases if a tool arrives unmapped.
  'read',
  'read_file',
  'view_file',
  'view_file_outline',
  'view_code_item',
  'list_dir',
  'list_directory',
  'ls',
  'glob',
  'find_by_name',
  'grep',
  'grep_search',
  'search_files',
  'web_search',
  'search_web',
  'web_fetch',
  'read_url_content',
]);

const READ_ONLY_ALLOWED_MCP_TOOLS = new Set([
  'mcp__paboot_memory__search_memory',
  'mcp__paboot_memory__memory_timeline',
  'mcp__paboot_memory__memory_source',
  'mcp__paboot_memory__session_overview_get',
]);

function readCommand(toolInput: unknown): string | undefined {
  if (!toolInput || typeof toolInput !== 'object') return undefined;
  const rec = toolInput as { command?: unknown; CommandLine?: unknown; cmd?: unknown };
  if (typeof rec.command === 'string') return rec.command;
  if (typeof rec.CommandLine === 'string') return rec.CommandLine;
  if (typeof rec.cmd === 'string') return rec.cmd;
  return undefined;
}

/**
 * Returns true when `toolName` (with optional `toolInput`) must be hard-denied
 * for a read-only Bot, regardless of session-wide `allow_all` grants.
 *
 * Deny-by-default: anything not explicitly read-safe (writes, edits, patches,
 * non-read-only shell commands, mutating MCP tools, unknown tools) is blocked.
 */
export function blocksInReadOnly(toolName: string, toolInput?: unknown): boolean {
  if (READ_ONLY_ALLOWED_TOOLS.has(toolName)) return false;
  if (READ_ONLY_ALLOWED_MCP_TOOLS.has(toolName)) return false;
  if (toolName.startsWith('mcp__paboot_plans__')) return false;
  if (toolName === 'Bash' || toolName === 'bash' || toolName === 'shell' || toolName === 'run_command') {
    const command = readCommand(toolInput);
    return !(command !== undefined && isReadOnlyBash(command));
  }
  return true;
}
