import type { AgentDto, ProductPermissionMode } from './contract';

/**
 * A runtime's UI identity: icon + brand colour + display name
 * (docs/ui/shared/design-principles.md §5.2). Adding an agent is one row in the table,
 * never a layout change.
 */
export type RuntimeIcon = 'robot' | 'terminal' | 'bolt' | 'build';

export interface RuntimeIdentity {
  id: string;
  displayName: string;
  icon: RuntimeIcon;
  color: string;
}

const NEUTRAL_COLOR = '#8A949E';

const TABLE: Record<string, RuntimeIdentity> = {
  claude: { id: 'claude', displayName: 'Claude Code', icon: 'robot', color: '#D97757' },
  // A distinct icon, not just a distinct colour: with both showing the same
  // glyph the selector would be readable only by hue.
  codex: { id: 'codex', displayName: 'Codex', icon: 'terminal', color: '#10A37F' },
  deepseek: { id: 'deepseek', displayName: 'DeepSeek Harness', icon: 'bolt', color: '#4D6BFE' },
  antigravity: { id: 'antigravity', displayName: 'Antigravity', icon: 'bolt', color: '#4285F4' },
  builtin: { id: 'builtin', displayName: 'Builtin', icon: 'build', color: '#7C3AED' },
  // Sessions led by a remote assistant mirror their leader's backend.
  peer: { id: 'peer', displayName: '远端 Bot', icon: 'robot', color: NEUTRAL_COLOR },
};

export function runtimeIdentity(id: string): RuntimeIdentity {
  return TABLE[id] ?? { id, displayName: id || 'agent', icon: 'build', color: NEUTRAL_COLOR };
}

/**
 * The agent to preselect when creating a session: the first one that is
 * actually installed. Taking `[0]` blindly would preselect the runtime that
 * happens to be registered first, which may well be the missing one.
 */
export function defaultAgentId(agents: AgentDto[]): string | null {
  return agents.find((agent) => agent.available)?.id ?? null;
}

/**
 * Builtin is the zero-setup option, so every runtime picker lists it first.
 * Array#sort is stable, which keeps the registry order for everything else.
 */
export function sortRuntimes<T extends { id: string }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    if (a.id === b.id) return 0;
    if (a.id === 'builtin') return -1;
    if (b.id === 'builtin') return 1;
    return 0;
  });
}

export interface PermissionModeOption {
  mode: ProductPermissionMode;
  description: string;
}

/** The same saved mode has different execution semantics per runtime. */
export function permissionModeOptions(
  runtime: string | null | undefined,
  bypassAllowed = true,
): PermissionModeOption[] {
  const options = buildPermissionModeOptions(runtime);
  return bypassAllowed ? options : options.filter((option) => option.mode !== 'bypass');
}

/** A server-strict daemon silently downgrades bypass; mirror that in the UI. */
export function clampPermissionMode(
  mode: ProductPermissionMode,
  bypassAllowed: boolean,
): ProductPermissionMode {
  return !bypassAllowed && mode === 'bypass' ? 'acceptEdits' : mode;
}

function buildPermissionModeOptions(runtime: string | null | undefined): PermissionModeOption[] {
  switch (runtime) {
    case 'codex':
      return [
        { mode: 'ask', description: '工作区沙箱；不受信任的命令需要审批，工作区编辑可能自动执行' },
        { mode: 'acceptEdits', description: '工作区沙箱内的命令和编辑可自动执行；提权由 Codex 请求审批' },
        { mode: 'bypass', description: '关闭沙箱并跳过工具审批（高风险）' },
      ];
    case 'deepseek':
      return [
        { mode: 'ask', description: '只读沙箱；写文件或提权命令需要审批' },
        { mode: 'acceptEdits', description: '工作区可写；越出工作区的操作需要审批' },
        { mode: 'bypass', description: '关闭沙箱并跳过工具审批（高风险）' },
      ];
    case 'antigravity':
      return [
        { mode: 'ask', description: '按 ACP 权限请求逐项审批写文件与命令执行' },
        { mode: 'acceptEdits', description: '编辑类操作自动放行；命令与越权操作仍需审批' },
        { mode: 'bypass', description: '自动放行全部工具审批（高风险）' },
      ];
    case 'claude':
      return [
        { mode: 'ask', description: '修改类操作询问' },
        { mode: 'acceptEdits', description: '编辑自动放行，Bash 仍询问' },
        { mode: 'bypass', description: '全部通过（高风险）' },
      ];
    case 'builtin':
      return [
        { mode: 'ask', description: 'Read 自动；写入、命令和 MCP 工具需要审批' },
        { mode: 'acceptEdits', description: '工作区内写入自动；命令和 MCP 工具仍需审批' },
        { mode: 'bypass', description: '全路径读写且跳过审批（极高风险）' },
      ];
    default:
      return [
        { mode: 'ask', description: '按 Agent 默认规则审批' },
        { mode: 'acceptEdits', description: '减少审批；部分 Agent 也会自动执行命令' },
        { mode: 'bypass', description: '跳过工具审批（高风险）' },
      ];
  }
}

export const PERMISSION_MODE_LABEL: Record<ProductPermissionMode, string> = {
  ask: '询问',
  acceptEdits: '自动放行编辑',
  bypass: '全部通过',
};

/** Labels for wire values that may be an unknown/legacy string. */
export function permissionModeLabel(mode: string): string {
  return PERMISSION_MODE_LABEL[mode as ProductPermissionMode] ?? mode;
}
