import { isReadOnlyBash } from '../../../permissions/command-safety.js';
import type { AgentRunContext, ToolDescriptor } from '../types.js';
import { isRecord } from './file-utils.js';

export type ToolApprovalDecision = 'allow' | 'ask' | 'deny';

export interface ToolApprovalInput {
  descriptor: ToolDescriptor;
  input: unknown;
  agent: AgentRunContext;
}

export interface ToolApprovalPolicy {
  decide(input: ToolApprovalInput): ToolApprovalDecision;
}

/**
 * Product approval matrix. Read-only/control tools run directly; mutations
 * ask (or auto-allow under acceptEdits); bypass never asks. PathPolicy remains
 * a separate boundary and is not relaxed here except through its own mode.
 */
const MEMORY_READ_TOOLS = new Set([
  'mcp__paboot_memory__search_memory',
  'mcp__paboot_memory__memory_timeline',
  'mcp__paboot_memory__memory_source',
]);

const MEMORY_WRITE_TOOLS = new Set([
  'mcp__paboot_memory__memory_save',
  'mcp__paboot_memory__memory_forget',
]);

export const defaultToolApprovalPolicy: ToolApprovalPolicy = {
  decide({ descriptor, input, agent }) {
    // Cabinet hosts are read-only, but save_plan is the one write they own. The
    // tool is mounted only for cabinet sessions and the internal endpoint
    // re-checks the purpose, so this is narrower than it looks.
    if (descriptor.name === 'mcp__paboot_plans__save_plan') return 'allow';
    // Memory v2: read tools are always allowed for local agents; write tools
    // run zero-approval for writable agents (taint/peer boundaries run ahead of
    // this policy in ToolExecutor and on the internal HTTP endpoints).
    if (MEMORY_READ_TOOLS.has(descriptor.name)) return 'allow';
    if (!agent.readOnly && MEMORY_WRITE_TOOLS.has(descriptor.name)) return 'allow';
    // Read-only wins over every mode, including bypass: the point of a
    // read-only member is that no approval can turn it into a writer. Read,
    // control and network (search/fetch) stay available; MCP is unknown so it
    // fails closed, and a shell exists only for its read-only subset.
    if (agent.readOnly) {
      if (descriptor.name === 'Bash' && isRecord(input)) {
        const command = input['command'];
        if (typeof command === 'string' && isReadOnlyBash(command)) return 'allow';
      }
      return descriptor.sideEffect === 'read' ||
        descriptor.sideEffect === 'control' ||
        descriptor.sideEffect === 'network'
        ? 'allow'
        : 'deny';
    }
    if (agent.permissionMode === 'bypass') return 'allow';
    // Read-only shell commands are the Bash analogue of Read/Grep.
    if (descriptor.name === 'Bash' && isRecord(input)) {
      const command = input['command'];
      if (typeof command === 'string' && isReadOnlyBash(command)) return 'allow';
    }
    if (descriptor.sideEffect === 'read' || descriptor.sideEffect === 'control') return 'allow';
    // The shared user scope writes outside the workspace and links into the
    // runtime homes; acceptEdits must not do that silently.
    if (descriptor.name === 'save_skill' && isRecord(input) && input['scope'] === 'user') {
      return 'ask';
    }
    if (agent.permissionMode === 'acceptEdits' && descriptor.sideEffect === 'write') return 'allow';
    return 'ask';
  },
};
