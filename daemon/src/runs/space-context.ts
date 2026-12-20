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
