import type { AppContext } from '../app/context.js';
import { END_CONTEXT_BUDGET } from '../ends/render.js';
import { renderContextPrelude, type ContextPrelude } from '../context/prelude.js';
import {
  collectEndsContextBlocks,
  semanticBlocksToSections,
} from '../context/semantic.js';
import type { SessionRow, WorkspaceRow } from '../db/db.js';

/**
 * External-runtime rendering of the compact end context. Content comes from
 * the shared semantic layer; builtin renders the same blocks as its own
 * runtime-context sections instead.
 */
export function endsContext(
  ctx: AppContext,
  session: SessionRow,
  workspace: WorkspaceRow,
): ContextPrelude | null {
  if (session.runtime === 'builtin') return null;
  const blocks = collectEndsContextBlocks(ctx, session, workspace);
  if (blocks.length === 0) return null;
  return renderContextPrelude(
    semanticBlocksToSections(blocks),
    session.runtime,
    END_CONTEXT_BUDGET,
  );
}
