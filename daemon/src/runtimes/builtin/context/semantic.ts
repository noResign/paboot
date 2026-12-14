import type { SemanticContextBlock } from '../../../context/semantic.js';
import type {
  RuntimeContextCollectContext,
  RuntimeContextContribution,
  RuntimeContextKind,
  RuntimeContextSource,
} from '../runtime-context.js';

/**
 * Builtin adapter for the shared semantic context layer. The semantic blocks
 * are produced by `context/semantic.ts`; this file only projects them onto the
 * builtin runtime-context channel.
 */
export function toRuntimeContextContribution(
  block: SemanticContextBlock,
): RuntimeContextContribution {
  return {
    source: block.source,
    kind: contributionKindFor(block),
    stability: block.stability,
    trust: block.trust,
    priority: block.priority,
    content: block.content,
    ...(block.required === undefined ? {} : { required: block.required }),
    ...(block.tokenBudget === undefined ? {} : { tokenBudget: block.tokenBudget }),
  };
}

function contributionKindFor(block: SemanticContextBlock): RuntimeContextKind {
  if (block.source.startsWith('knowledge:')) return 'knowledge';
  switch (block.kind) {
    case 'environment':
      return 'environment';
    case 'project':
      return 'project';
    case 'skill-catalog':
      return 'skill-catalog';
    case 'end':
      return 'end';
    case 'memory':
      return 'memory';
    case 'workspace':
    case 'knowledge':
      return 'knowledge';
    default:
      return 'other';
  }
}

type SemanticContextProvider =
  | readonly SemanticContextBlock[]
  | ((context: RuntimeContextCollectContext) => readonly SemanticContextBlock[]);

/** Serves semantic blocks as builtin runtime-context sections. */
export class SemanticContextSource implements RuntimeContextSource {
  readonly id = 'run-context';

  constructor(private readonly provider: SemanticContextProvider) {}

  collect(context: RuntimeContextCollectContext): RuntimeContextContribution[] {
    const blocks =
      typeof this.provider === 'function' ? this.provider(context) : this.provider;
    return blocks.map(toRuntimeContextContribution);
  }
}
