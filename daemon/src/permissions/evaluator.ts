import { isDangerousBash, isReadOnlyBash, type BashSafetyOptions } from './command-safety.js';
import type { ProductPermissionMode } from './permission-mode.js';
import { blocksInReadOnly } from './read-only.js';
import { blocksAfterUntrustedInput } from './taint.js';
import { grantKeyCandidates } from './tool-grants.js';

export type ToolPermissionDecision = 'allow' | 'ask' | 'deny';

export interface ToolPermissionContext {
  permissionMode: ProductPermissionMode;
  readOnly: boolean;
  untrustedInput: boolean;
  /** Session-level `allow_all` grant lookup; receives one candidate grant key. */
  hasGrant?: (grantKey: string) => boolean;
  /**
   * Workspace-scoped `.paboot` subdirectories permitted for non-destructive
   * Bash commands under `auto` mode (local sessions only; never set for peer runs;
   * ignored while `untrustedInput` is set).
   */
  allowedPabootRoots?: readonly string[];
  /**
   * The run's cwd sits inside the daemon data dir (built-in space / managed
   * container): relative `..` in Bash could reach daemon internals, so every
   * `..` requires approval. Applies regardless of taint.
   */
  daemonOwnedCwd?: boolean;
}

export interface ToolPermissionCall {
  toolName: string;
  toolInput?: unknown;
  /**
   * Optional Builtin tool side-effect hint so Builtin's `ToolDescriptor` shares
   * the exact same policy funnel as Claude / Codex / DeepSeek / Antigravity.
   */
  sideEffect?: 'read' | 'control' | 'write' | 'execute' | 'network' | 'mcp';
}

export interface ToolPermissionVerdict {
  decision: ToolPermissionDecision;
  reason: string;
}

const EDIT_TOOLS = new Set([
  'Write',
  'Edit',
  'MultiEdit',
  'NotebookEdit',
  'FileChange',
  'Patch',
  'ApplyPatch',
]);

const NETWORK_TOOLS = new Set(['WebSearch', 'WebFetch']);

const MEMORY_READ_TOOLS = new Set([
  'mcp__paboot_memory__search_memory',
  'mcp__paboot_memory__memory_timeline',
  'mcp__paboot_memory__memory_source',
  'mcp__paboot_memory__session_overview_get',
]);

const MEMORY_WRITE_TOOLS = new Set([
  'mcp__paboot_memory__memory_save',
  'mcp__paboot_memory__session_overview_update',
]);

/**
 * MCP tools that remain explicitly approval-gated even under `auto` mode
 * because they schedule unattended runs or perform irreversible deletion.
 */
function isAutoGatedMcpTool(toolName: string): boolean {
  return (
    toolName.startsWith('mcp__paboot_tasks__') ||
    toolName === 'mcp__paboot_memory__memory_forget' ||
    toolName === 'mcp__paboot_todos__delete_todo'
  );
}

function readBashCommand(toolInput: unknown): string | undefined {
  if (!toolInput || typeof toolInput !== 'object') return undefined;
  const rec = toolInput as { command?: unknown; CommandLine?: unknown; cmd?: unknown };
  if (typeof rec.command === 'string') return rec.command;
  if (typeof rec.CommandLine === 'string') return rec.CommandLine;
  if (typeof rec.cmd === 'string') return rec.cmd;
  return undefined;
}

function isUserScopeSkillSave(toolName: string, toolInput: unknown): boolean {
  if (toolName !== 'save_skill' || !toolInput || typeof toolInput !== 'object') return false;
  return (toolInput as { scope?: unknown }).scope === 'user';
}

const HIGH_RISK_SPACE_ADMIN_TOOLS = new Set([
  'space_delete_bot',
  'space_delete_doc',
  'space_delete_skill',
  'space_delete_session',
  'space_update_workspace_settings',
  'space_apply_template',
]);

function isHighRiskSpaceAdminCall(toolName: string): boolean {
  return HIGH_RISK_SPACE_ADMIN_TOOLS.has(toolName);
}

/**
 * High-impact / irreversible calls that MUST NOT be bypassed by a saved
 * session-wide `allow_all` grant under `auto` mode. Each individual invocation
 * still requires explicit operator confirmation (unless `bypass` is active).
 */
export function isHighRiskApprovalRequired(
  toolName: string,
  toolInput?: unknown,
  options?: BashSafetyOptions,
): boolean {
  if (toolName === 'mcp__paboot_memory__memory_forget') return true;
  if (isUserScopeSkillSave(toolName, toolInput)) return true;
  if (isHighRiskSpaceAdminCall(toolName)) return true;
  if (toolName === 'Bash' || toolName === 'bash' || toolName === 'shell' || toolName === 'run_command') {
    const command = readBashCommand(toolInput);
    return command === undefined || isDangerousBash(command, options);
  }
  return false;
}

function isShellTool(toolName: string): boolean {
  return toolName === 'Bash' || toolName === 'bash' || toolName === 'shell' || toolName === 'run_command';
}

/**
 * Single Policy Decision Point (PDP) for tool approvals across every runtime
 * (Claude hook, Codex, DeepSeek, Antigravity, Builtin, and self-gated MCP).
 *
 * Evaluation order is strictly fixed so hard boundaries can never be bypassed:
 * 1. Hard denies: `untrustedInput` taint → `readOnly` session/Bot ceiling
 * 2. Always-allowed read/plan/memory helpers & read-only Bash
 * 3. `bypass` mode
 * 4. Saved session `allow_all` grant
 * 5. `auto` mode (local dev edits, non-dangerous Bash, web, non-destructive MCP)
 * 6. Default: `ask` (deny-by-default on timeout/disconnect)
 */
export function evaluateToolPermission(
  ctx: ToolPermissionContext,
  call: ToolPermissionCall,
): ToolPermissionVerdict {
  const { toolName, toolInput, sideEffect } = call;
  const effectiveReadOnly = ctx.readOnly || ctx.permissionMode === 'readOnly';

  // 1. Hard denies (never overridden by bypass or grants).
  if (ctx.untrustedInput && blocksAfterUntrustedInput(toolName)) {
    return { decision: 'deny', reason: 'untrusted input boundary' };
  }
  if (toolName === 'mcp__paboot_plans__save_plan' || toolName.startsWith('mcp__paboot_plans__')) {
    return { decision: 'allow', reason: 'cabinet plan tool' };
  }
  if (MEMORY_READ_TOOLS.has(toolName)) {
    return { decision: 'allow', reason: 'memory read' };
  }
  if (effectiveReadOnly) {
    if (sideEffect === 'read' || sideEffect === 'control' || sideEffect === 'network' || NETWORK_TOOLS.has(toolName)) {
      return { decision: 'allow', reason: 'read-only allowed' };
    }
    if (!blocksInReadOnly(toolName, toolInput)) {
      return { decision: 'allow', reason: 'read-only allowed' };
    }
    return { decision: 'deny', reason: ctx.readOnly ? 'agent is read-only' : 'session is read-only' };
  }

  // Workspace `.paboot` exemptions are a local convenience; a run tainted by
  // untrusted remote input falls back to the strict daemon-internals guard.
  const exemptRoots =
    !ctx.untrustedInput && ctx.allowedPabootRoots && ctx.allowedPabootRoots.length > 0
      ? ctx.allowedPabootRoots
      : undefined;
  const bashOptions: BashSafetyOptions | undefined =
    exemptRoots || ctx.daemonOwnedCwd
      ? {
          ...(exemptRoots ? { allowedPabootRoots: exemptRoots } : {}),
          ...(ctx.daemonOwnedCwd ? { blockParentTraversal: true } : {}),
        }
      : undefined;

  // 2. Always-allowed read-only & writable-memory helpers.
  if (!effectiveReadOnly && MEMORY_WRITE_TOOLS.has(toolName)) {
    return { decision: 'allow', reason: 'memory write' };
  }
  // A syntactically read-only shell command (`cat X`) still must not read
  // daemon internals / credentials (`cat ~/.paboot/token`, `head ~/.ssh/id_rsa`).
  const shellCommand = isShellTool(toolName) ? readBashCommand(toolInput) : undefined;
  const dangerousShell =
    isShellTool(toolName) && (shellCommand === undefined || isDangerousBash(shellCommand, bashOptions));
  if (
    !dangerousShell &&
    (sideEffect === 'read' || sideEffect === 'control' || !blocksInReadOnly(toolName, toolInput))
  ) {
    return { decision: 'allow', reason: 'read-only tool' };
  }

  // 3. Bypass skips approval completely (after hard boundaries above).
  if (ctx.permissionMode === 'bypass') {
    return { decision: 'allow', reason: 'bypass' };
  }

  // High-impact operations must never be bypassed by a broad session grant
  // (e.g. clicking "Allow all" on one git push must not silently allow `rm -rf`).
  if (isHighRiskApprovalRequired(toolName, toolInput, bashOptions)) {
    return { decision: 'ask', reason: 'high-risk operation requires explicit approval' };
  }

  // 4. Saved session grant (`allow_all`).
  if (ctx.hasGrant && grantKeyCandidates(toolName).some((key) => ctx.hasGrant!(key))) {
    return { decision: 'allow', reason: 'auto-allowed' };
  }

  // 5. `auto` mode: smooth everyday dev with explicit approval only on
  // dangerous/irreversible shell commands and high-impact MCP tools.
  if (ctx.permissionMode === 'auto') {
    if (EDIT_TOOLS.has(toolName) || sideEffect === 'write') {
      return { decision: 'allow', reason: 'auto mode edit' };
    }
    if (NETWORK_TOOLS.has(toolName) || sideEffect === 'network') {
      return { decision: 'allow', reason: 'auto mode network' };
    }
    if (toolName === 'Bash' || sideEffect === 'execute') {
      const command = readBashCommand(toolInput);
      if (command !== undefined && !isDangerousBash(command, bashOptions)) {
        return { decision: 'allow', reason: 'auto mode command' };
      }
      return { decision: 'ask', reason: 'dangerous command requires approval' };
    }
    if (toolName.startsWith('mcp__') || sideEffect === 'mcp') {
      if (isAutoGatedMcpTool(toolName)) {
        return { decision: 'ask', reason: 'high-impact mcp tool requires approval' };
      }
      return { decision: 'allow', reason: 'auto mode mcp' };
    }
  }

  // 6. Default: ask operator.
  return { decision: 'ask', reason: 'approval required' };
}
