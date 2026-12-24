import { createHash } from 'node:crypto';
import type { AppContext } from '../app/context.js';
import type { SessionRow, WorkspaceRow } from '../db/db.js';
import { renderContextPrelude, type ContextPrelude } from '../context/prelude.js';
import {
  collectSpaceCapabilityBlocks,
  semanticBlocksToSections,
} from '../context/semantic.js';
import { inheritedMcpEnv, isValidExternalToolServerSpec } from '../mcp/user-servers.js';
import { log } from '../platform/log.js';
import type { ToolServerSpec } from '../runtimes/types.js';
import { workspaceSpaceKey } from '../spaces/identity.js';

/**
 * External-runtime prelude for space capability context blocks.
 *
 * Builtin consumes the same blocks directly through `collectSharedRunContextBlocks`
 * (and ignores `req.systemContext`), so skipping it here avoids redundant
 * computation and file reads on every builtin run.
 */
export function spaceCapabilityContext(
  ctx: AppContext,
  session: SessionRow,
  workspace: WorkspaceRow,
  runtime: string = session.runtime,
): ContextPrelude | null {
  if (runtime === 'builtin' || runtime === 'command') return null;
  if (session.purpose === 'peer') return null;
  const blocks = collectSpaceCapabilityBlocks(ctx, session, workspace, runtime);
  if (blocks.length === 0) return null;
  return renderContextPrelude(semanticBlocksToSections(blocks), runtime);
}

const MAX_TRACKED_SPACE_CONTEXTS = 2_000;
const lastSpaceCapabilityHash = new Map<string, string>();

export function spaceCapabilityHash(prelude: ContextPrelude | null): string {
  if (!prelude || !prelude.prefix) return '';
  return createHash('sha256').update(prelude.prefix).digest('hex');
}

function spaceCapabilityTrackingKey(sessionId: string, memberKey: string): string {
  return `${sessionId}::${memberKey}`;
}

/**
 * External runtimes without `nativeSystemPrompt` (e.g. Antigravity / DeepSeek
 * ACP) only receive the stable prelude on their first turn. When a space
 * capability's context changes mid-session (e.g. binding a session to a
 * requirement or moving workflow phases), detect the hash diff per
 * `(sessionId, memberKey)` and resend it once via `perTurn` on resume.
 */
export function shouldResendSpaceCapabilityOnResume(input: {
  sessionId: string;
  memberKey: string;
  nativeSystemPrompt: boolean;
  isResume: boolean;
  prelude: ContextPrelude | null;
}): boolean {
  if (input.nativeSystemPrompt || !input.isResume) return false;
  if (!input.prelude || !input.prelude.prefix) return false;
  const key = spaceCapabilityTrackingKey(input.sessionId, input.memberKey);
  return lastSpaceCapabilityHash.get(key) !== spaceCapabilityHash(input.prelude);
}

export function recordSpaceCapabilityDelivered(
  sessionId: string,
  memberKey: string,
  prelude: ContextPrelude | null,
): void {
  const key = spaceCapabilityTrackingKey(sessionId, memberKey);
  const hash = spaceCapabilityHash(prelude);
  if (lastSpaceCapabilityHash.has(key)) {
    lastSpaceCapabilityHash.delete(key);
  } else if (lastSpaceCapabilityHash.size >= MAX_TRACKED_SPACE_CONTEXTS) {
    const oldest = lastSpaceCapabilityHash.keys().next().value;
    if (oldest !== undefined) lastSpaceCapabilityHash.delete(oldest);
  }
  lastSpaceCapabilityHash.set(key, hash);
}

export function clearSpaceCapabilityTracking(sessionId: string, memberKey?: string): void {
  if (memberKey !== undefined) {
    lastSpaceCapabilityHash.delete(spaceCapabilityTrackingKey(sessionId, memberKey));
    return;
  }
  const prefix = `${sessionId}::`;
  for (const key of lastSpaceCapabilityHash.keys()) {
    if (key.startsWith(prefix)) lastSpaceCapabilityHash.delete(key);
  }
}

/**
 * Assemble declarative (`space.json#mcpServers`) and dynamic
 * (`SpaceCapabilityModule#toolServers`) MCP servers scoped to the workspace's
 * bound space template.
 */
export function collectSpaceToolServers(
  ctx: AppContext,
  input: {
    runId: string;
    runtime: string;
    sessionId: string;
    workspace: WorkspaceRow;
  },
): ToolServerSpec[] {
  const { runId, runtime, sessionId, workspace } = input;
  const templateKey = workspaceSpaceKey(workspace);
  // Intentionally omit PABOOT_DAEMON_URL and daemon tokens: space-scoped MCP
  // servers operate on local workspace files or external services with their
  // own credentials and must never receive internal daemon tokens.
  const declarative =
    ctx.spaces?.mcpServersFor(templateKey, {
      PABOOT_DATA_DIR: ctx.config.dataDir,
      PABOOT_RUN_ID: runId,
      PABOOT_WORKSPACE_ID: workspace.id,
      PABOOT_WORKSPACE_PATH: workspace.path,
      ...(templateKey ? { PABOOT_SPACE_KEY: templateKey } : {}),
    }) ?? [];
  const registered = (
    ctx.spaceCapabilities?.collectToolServers({
      ctx,
      runId,
      runtime,
      sessionId,
      workspace,
      templateKey,
    }) ?? []
  )
    .filter((spec) => {
      if (isValidExternalToolServerSpec(spec)) return true;
      log.warn(
        `space "${templateKey ?? 'unknown'}": skipped invalid dynamic MCP server "${String((spec as { name?: unknown } | null)?.name ?? '')}"`,
      );
      return false;
    })
    .map((spec): ToolServerSpec =>
      spec.transport === 'stdio'
        ? {
            ...spec,
            env: {
              ...inheritedMcpEnv(),
              ...(process.env['ELECTRON_RUN_AS_NODE']
                ? { ELECTRON_RUN_AS_NODE: process.env['ELECTRON_RUN_AS_NODE'] }
                : {}),
              ...(spec.env ?? {}),
            },
          }
        : spec,
    );
  return [...declarative, ...registered];
}
