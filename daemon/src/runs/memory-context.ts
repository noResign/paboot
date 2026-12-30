import type { AppContext } from '../app/context.js';
import type { SessionRow, WorkspaceRow } from '../db/db.js';
import { renderContextPrelude, type ContextPrelude } from '../context/prelude.js';
import {
  collectResolvedMemoryBlock,
  semanticBlocksToSections,
} from '../context/semantic.js';
import { log } from '../platform/log.js';

export interface RunMemoryContext extends ContextPrelude {
  /** Number of L1 items frozen into this session's system prompt. */
  claims: number;
  truncated: boolean;
  /** Item IDs included in the frozen L1 core profile. */
  usedClaimIds: string[];
}

/**
 * Session-Frozen L1 memory block for external runtimes. Builtin renders the
 * exact same block through `collectSharedRunContextBlocks`.
 */
export function memoryContext(
  ctx: AppContext,
  session: SessionRow,
  workspace: WorkspaceRow,
  runtime: string = session.runtime,
  agentId: string | null = null,
): RunMemoryContext | null {
  if (!ctx.memory) return null;
  if (runtime === 'builtin') return null;
  const resolved = collectResolvedMemoryBlock(ctx, session, workspace, { agentId });
  if (!resolved) return null;
  const prelude = renderContextPrelude(
    semanticBlocksToSections([resolved.block]),
    runtime,
  );
  if (!prelude) return null;
  log.info(
    `memory profile: ${prelude.used} chars, ${resolved.itemIds.length} item(s) (session-frozen)`,
  );
  return {
    ...prelude,
    claims: resolved.itemIds.length,
    truncated: resolved.truncated,
    usedClaimIds: resolved.itemIds,
  };
}
