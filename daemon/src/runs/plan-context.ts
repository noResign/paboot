import type { AppContext } from '../app/context.js';
import {
  MEMORY_CONTEXT_CLOSE,
  MEMORY_CONTEXT_OPEN,
  type ContextPrelude,
} from '../context/prelude.js';
import type { SessionRow, WorkspaceRow } from '../db/db.js';
import { renderPlanContext } from '../knowledge/plan-context.js';
import { log } from '../platform/log.js';

export interface RunPlanContext extends ContextPrelude {
  planId: string;
  title: string;
  path: string;
}

/**
 * Plan context for external runtimes. Builtin sessions use
 * `PlanContextSource` inside their own context assembler instead; command
 * sessions have no agent to instruct.
 */
export function planContext(
  ctx: AppContext,
  session: SessionRow,
  workspace: WorkspaceRow,
  runtime: string,
  turnPlanId: string | null = null,
): RunPlanContext | null {
  // A turn-level reference wins: the user pointed at a specific plan for this
  // message, which is narrower than the session-wide binding.
  const planId = turnPlanId ?? session.plan_id;
  if (!planId) return null;
  if (runtime === 'builtin' || runtime === 'command') return null;
  try {
    const plan = ctx.knowledge.get(workspace.id, planId);
    if (plan.kind !== 'plan') return null;
    const content = renderPlanContext(plan);
    return {
      prefix: `${MEMORY_CONTEXT_OPEN}\n## 已引用方案\n${content}\n${MEMORY_CONTEXT_CLOSE}`,
      used: content.length,
      overBudget: false,
      omitted: 0,
      planId: plan.id,
      title: plan.title,
      path: plan.absolutePath,
    };
  } catch (err) {
    // A broken plan must not stop the implementation run; the user can still
    // see the missing document in the plan list.
    log.warn(`plan context failed for session ${session.id}: ${String(err)}`);
    return null;
  }
}
