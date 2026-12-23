import { isReadOnlyBash } from '../../../permissions/command-safety.js';
import type { ToolDescriptor } from '../types.js';

const CONTEXT_READONLY_MEMORY_TOOLS = new Set([
  'mcp__paboot_memory__search_memory',
  'mcp__paboot_memory__memory_timeline',
  'mcp__paboot_memory__memory_source',
]);

const CONTEXT_MUTATING_PLAN_TOOLS = new Set([
  'mcp__paboot_plans__save_plan',
  'mcp__paboot_plans__update_plan',
  'mcp__paboot_plans__delete_plan',
]);

/**
 * Decide whether executing this tool may have mutated any source backing
 * `runtimeContext` (workspace files, project docs, skills, plans, or memory).
 * Unrelated MCP servers (such as `paboot_tasks`, `paboot_todos`, or custom
 * external MCP tools) do not invalidate the assembled prompt context cache.
 */
export function mayMutateContext(
  descriptor: ToolDescriptor | undefined,
  toolName: string,
  input: unknown,
): boolean {
  if (!descriptor) return false;
  if (descriptor.mutatesContext !== undefined) return descriptor.mutatesContext;
  switch (descriptor.sideEffect) {
    case 'read':
    case 'network':
    case 'control':
      return false;
    case 'write':
      return true;
    case 'execute': {
      const cmd =
        typeof input === 'object' && input !== null && 'command' in input
          ? (input as { command?: unknown }).command
          : undefined;
      return !(typeof cmd === 'string' && isReadOnlyBash(cmd));
    }
    case 'mcp': {
      if (toolName.startsWith('mcp__paboot_memory__')) {
        return !CONTEXT_READONLY_MEMORY_TOOLS.has(toolName);
      }
      if (toolName.startsWith('mcp__paboot_plans__')) {
        return CONTEXT_MUTATING_PLAN_TOOLS.has(toolName);
      }
      return false;
    }
  }
}
