import type { AppContext } from '../app/context.js';
import type { SessionRow, WorkspaceRow } from '../db/db.js';
import { renderContextPrelude, type ContextPrelude } from '../context/prelude.js';
import {
  collectMemoryIndexBlock,
  semanticBlocksToSections,
} from '../context/semantic.js';
import { log } from '../platform/log.js';

export interface RunMemoryContext extends ContextPrelude {
  /** [debug] Kept for compatibility; the index injects no claims. */
  claims: number;
  truncated: boolean;
  /** [debug] Kept for compatibility; the index injects no claims. */
  usedClaimIds: string[];
}

/**
 * Static memory guidance for external runtimes. The block content is resolved
 * by the shared semantic layer; builtin renders the same block as its own
 * runtime-context section. Details come from the memory tools.
 */
export function memoryContext(
  ctx: AppContext,
  session: SessionRow,
  workspace: WorkspaceRow,
): RunMemoryContext | null {
  if (!ctx.memory) return null;
  if (session.runtime === 'builtin') return null;
  const block = collectMemoryIndexBlock(ctx, session, workspace);
  if (!block) return null;
  const prelude = renderContextPrelude(
    semanticBlocksToSections([block]),
    session.runtime,
  );
  if (!prelude) return null;
  log.info(`memory index: ${prelude.used} chars (progressive disclosure)`);
  return {
    ...prelude,
    claims: 0,
    truncated: false,
    usedClaimIds: [],
  };
}
