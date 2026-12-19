import {
  decideTool,
  deniedPathReason,
  normalizeToolCall,
  resolveCapabilities,
  type PeerToolDecision,
} from './access.js';
import type { ExposedAgentContract } from './types.js';

export interface PeerToolPolicyInput {
  /** Live exposure state; a paused share denies everything. */
  enabled: boolean;
  contract: ExposedAgentContract;
  /** The local agent's own read-only flag is always a ceiling. */
  agentReadOnly: boolean;
  cwd: string;
  roots: readonly string[];
  dataDir: string;
  exemptRoots?: readonly string[];
  toolName: string;
  toolInput: unknown;
}

export interface PeerToolPolicyResult {
  decision: PeerToolDecision;
  reason: string;
}

/**
 * One decision surface for every peer tool call. The caller must invoke this
 * before the ordinary approval matrix, otherwise auto-allowed reads never
 * reach peer policy.
 */
export function evaluatePeerTool(input: PeerToolPolicyInput): PeerToolPolicyResult {
  if (!input.enabled) return { decision: 'deny', reason: 'peer sharing is paused' };
  const capabilities = resolveCapabilities(input.contract, input.agentReadOnly);
  const call = normalizeToolCall({
    cwd: input.cwd,
    toolName: input.toolName,
    toolInput: input.toolInput,
  });
  const denied = deniedPathReason(call, {
    dataDir: input.dataDir,
    roots: input.roots,
    pathScope: capabilities.pathScope,
    exemptRoots: input.exemptRoots,
  });
  if (denied) return { decision: 'deny', reason: denied };
  return decideTool(capabilities, call);
}

export type { PeerToolDecision };
