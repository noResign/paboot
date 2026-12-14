import type { AppContext } from '../app/context.js';
import {
  MEMORY_CONTEXT_CLOSE,
  MEMORY_CONTEXT_OPEN,
  type ContextPrelude,
} from '../context/prelude.js';
import { buildPlanContextBlock } from '../context/semantic.js';
import type { SessionRow, WorkspaceRow } from '../db/db.js';

export interface RunPlanContext extends ContextPrelude {
  planId: string;
  title: string;
  path: string;
}

/**
 * Plan context for external runtimes. Builtin renders the same semantic block
 * in its runtime-context channel; command sessions have no agent to instruct.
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
  const result = buildPlanContextBlock({
    knowledge: ctx.knowledge,
    workspaceId: workspace.id,
    planId,
  });
  if (!result) return null;
  const content = result.block.content;
  return {
    prefix: `${MEMORY_CONTEXT_OPEN}\n## 已引用方案\n${content}\n${MEMORY_CONTEXT_CLOSE}`,
    used: content.length,
    overBudget: false,
    omitted: 0,
    planId: result.planId,
    title: result.title,
    path: result.path,
  };
}
