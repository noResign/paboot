/**
 * PreToolUse matcher passed to Claude Code (P0.5).
 *
 * `mcp__paboot_memory__*` self-gates inside its MCP server, so routing it
 * through the hook would ask twice. `paboot_plans` is mounted only for cabinet
 * meetings and its internal endpoint re-checks the purpose and workspace, so it
 * is not gated. `paboot_tasks` stays gated: it can create unattended recurring
 * runs.
 *
 * The negative lookahead is evaluated by Claude Code's JS regex engine.
 */
export type HookPermissionMode = 'readOnly' | 'auto';

export function claudePermissionHookMatcher(
  mode: HookPermissionMode,
  options: { includeReads?: boolean; untrusted?: boolean } = {},
): string {
  // Runs tainted by untrusted remote peer input must intercept every mutating,
  // shell, outbound-web, and MCP call — including memory and plans servers —
  // regardless of the session's permission mode.
  if (options.untrusted) {
    const reads = options.includeReads ? 'Read|Grep|Glob|' : '';
    return `${reads}Bash|Write|Edit|MultiEdit|NotebookEdit|WebSearch|WebFetch|mcp__.*`;
  }
  // Peer runs include reads and web tools so the daemon's peer policy can
  // enforce workspace/dataDir boundaries and decide read vs write access;
  // normal runs keep reads and web queries un-gated and pay no RTT.
  const peerExtras = options.includeReads ? 'Read|Grep|Glob|WebSearch|WebFetch|' : '';
  const gated =
    mode === 'readOnly'
      ? `${peerExtras}Bash|Write|Edit|MultiEdit|NotebookEdit`
      : `${peerExtras}Bash`;
  return `${gated}|mcp__(?!paboot_memory__|paboot_plans__).*`;
}
