import type { Usage } from '../../../llm/types.js';
import type { AgentContextAssembly } from '../context/assembly.js';
import { budgetExhaustedReason, createBudgetUsage } from '../budget.js';
import type { AgentBudget, AgentBudgetUsage, BudgetExhaustedReason } from '../types.js';
import { createDoomLoopState, type DoomLoopState } from './doom-loop.js';

/** Mutable per-run state shared across the AgentKernel step loop. */
export interface RunLoopState {
  usage: AgentBudgetUsage;
  sawCost: boolean;
  /** Cumulative per-run usage on the wire; each transcript step keeps its own. */
  totalUsage: Usage;
  hasUsage: boolean;
  lastContextTokens: number | null;
  lastContextWindow: number | null;
  cachedContext: AgentContextAssembly | null;
  contextDirty: boolean;
  doomLoop: DoomLoopState;
}

export function createRunLoopState(): RunLoopState {
  return {
    usage: createBudgetUsage(),
    sawCost: false,
    totalUsage: { inputTokens: 0, outputTokens: 0 },
    hasUsage: false,
    lastContextTokens: null,
    lastContextWindow: null,
    cachedContext: null,
    contextDirty: true,
    doomLoop: createDoomLoopState(),
  };
}

export type StepGateDecision =
  | { kind: 'cancelled' }
  | { kind: 'failed'; exhausted: BudgetExhaustedReason }
  | { kind: 'proceed'; finalStepWrapUp: boolean };

/**
 * Decide whether the loop may start another step. If only `tool_calls` ran out
 * while at least one step remains, let the model take a tool-free wrap-up step.
 */
export function decideStepGate(
  aborted: boolean,
  budget: AgentBudget,
  usage: AgentBudgetUsage,
): StepGateDecision {
  if (aborted) return { kind: 'cancelled' };
  const exhausted = budgetExhaustedReason(budget, usage);
  const stepCap = budget.maxSteps;
  const toolBudgetWrapUp =
    exhausted === 'tool_calls' && (stepCap === null || usage.steps < stepCap);
  if (exhausted && !toolBudgetWrapUp) return { kind: 'failed', exhausted };
  const finalStepWrapUp =
    toolBudgetWrapUp ||
    (usage.steps > 0 && stepCap !== null && stepCap >= 2 && usage.steps === stepCap - 1);
  return { kind: 'proceed', finalStepWrapUp };
}

/** Budget dimension exhausted after a step, unless a tool_calls wrap-up step is allowed. */
export function afterStepBudgetExceeded(
  budget: AgentBudget,
  usage: AgentBudgetUsage,
  finalStepWrapUp: boolean,
): BudgetExhaustedReason | null {
  const after = budgetExhaustedReason(budget, usage);
  return after && (after !== 'tool_calls' || finalStepWrapUp) ? after : null;
}
