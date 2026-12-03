import type { KnowledgeDocumentDetail } from '../../../knowledge/types.js';
import { renderPlanContext } from '../../../knowledge/plan-context.js';
import type {
  RuntimeContextCollectContext,
  RuntimeContextContribution,
  RuntimeContextSource,
} from '../runtime-context.js';

/** The subset of KnowledgeStore the plan context source needs. */
export interface PlanContextReader {
  get(workspaceId: string, id: string): KnowledgeDocumentDetail;
}

/** The plan bound to this session, rendered as stable runtime context. */
export class PlanContextSource implements RuntimeContextSource {
  readonly id = 'plan';

  constructor(private readonly knowledge: PlanContextReader) {}

  collect(context: RuntimeContextCollectContext): RuntimeContextContribution[] {
    const planId = context.session.planId;
    if (!planId) return [];
    try {
      const plan = this.knowledge.get(context.agent.workspace.id, planId);
      if (plan.kind !== 'plan') return [];
      return [
        {
          source: 'plan',
          kind: 'other',
          stability: 'stable',
          trust: 'workspace',
          priority: 5,
          content: renderPlanContext(plan),
        },
      ];
    } catch {
      // Missing/broken plan: the run continues without the block.
      return [];
    }
  }
}
