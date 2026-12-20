import { createHash } from 'node:crypto';
import type { AppContext } from '../app/context.js';
import type { SessionRow, WorkspaceRow } from '../db/db.js';
import { renderContextPrelude, type ContextPrelude } from '../context/prelude.js';
import {
  collectKnowledgeContextBlocks,
  semanticBlocksToSections,
} from '../context/semantic.js';

export interface RunKnowledgeContext extends ContextPrelude {
  /** How many confirmed documents contributed pointers. */
  documents: number;
  /** Stable hash of the rendered block, for cache diagnostics. */
  indexVersion: string;
}

/**
 * External-runtime rendering of the workspace-knowledge block. The content is
 * collected by the shared semantic layer (`context/semantic.ts`); builtin
 * consumes the same blocks through its runtime-context channel and is skipped
 * here.
 *
 * This is intentionally independent of `native_session_id`: runtimes with a
 * native system prompt (Claude `--append-system-prompt`) receive it on every
 * run so an edited doc is reflected on the next turn, while the block stays
 * byte-identical when nothing changed (prompt-cache friendly).
 */
export function knowledgeContext(
  ctx: AppContext,
  session: SessionRow,
  workspace: WorkspaceRow,
  runtime: string = session.runtime,
): RunKnowledgeContext | null {
  if (runtime === 'builtin') return null;
  // `purpose=task_config` stays eligible on purpose: the AI authoring chat can
  // use project knowledge too (decision 2026-11-05).
  const result = collectKnowledgeContextBlocks(ctx, session, workspace, runtime);
  if (!result) return null;
  const prelude = renderContextPrelude(
    semanticBlocksToSections(result.blocks),
    runtime,
  );
  if (!prelude) return null;
  return {
    ...prelude,
    documents: result.documents,
    indexVersion: createHash('sha256').update(prelude.prefix, 'utf8').digest('hex').slice(0, 16),
  };
}

/**
 * K0 fallback for runtimes without a native system prompt: prepend the block to
 * the first user message only. Resuming must not re-inject — it would change
 * the prompt prefix and break the provider's cache.
 */
export function knowledgePrelude(
  ctx: AppContext,
  session: SessionRow,
  workspace: WorkspaceRow,
  runtime: string = session.runtime,
): RunKnowledgeContext | null {
  if (session.native_session_id) return null;
  return knowledgeContext(ctx, session, workspace, runtime);
}
