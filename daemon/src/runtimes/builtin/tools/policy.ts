import { evaluateToolPermission } from '../../../permissions/evaluator.js';
import type { AgentRunContext, ToolDescriptor } from '../types.js';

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
 * Product approval matrix backed by the shared Policy Decision Point
 * (`permissions/evaluator.ts`). PathPolicy remains a separate boundary in
 * `ToolExecutor` and is not relaxed here except through its own mode.
 */
export const defaultToolApprovalPolicy: ToolApprovalPolicy = {
  decide({ descriptor, input, agent }) {
    return evaluateToolPermission(
      {
        permissionMode: agent.permissionMode,
        readOnly: agent.readOnly === true,
        // Live peer-content taint latch: same hard boundary as external runtimes.
        untrustedInput: agent.isUntrustedInput?.() === true,
        allowedPabootRoots: agent.allowedPabootRoots,
        daemonOwnedCwd: agent.daemonOwnedCwd === true,
      },
      {
        toolName: descriptor.name,
        toolInput: input,
        sideEffect: descriptor.sideEffect,
      },
    ).decision;
  },
};
