/**
 * Taint boundary for a run that has consumed remote peer content.
 *
 * Reads remain available, as do controls that stop/dequeue remote work.
 * Everything else fails closed, including unknown tools, writes, shell,
 * web/network tools and MCP.
 */
const TAINT_SAFE_TOOLS = new Set([
  'Read',
  'Grep',
  'Glob',
  'LS',
  'NotebookRead',
]);

export function blocksAfterUntrustedInput(toolName: string): boolean {
  return !TAINT_SAFE_TOOLS.has(toolName);
}
