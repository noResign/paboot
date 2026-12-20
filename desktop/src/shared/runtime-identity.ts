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

/** Map legacy wire values (`ask`, `acceptEdits`, etc.) onto the 3-tier model. */
export function normalizePermissionMode(
  mode: string | null | undefined,
): ProductPermissionMode {
  switch (mode) {
    case 'readOnly':
    case 'plan':
      return 'readOnly';
    case 'bypass':
    case 'bypassPermissions':
      return 'bypass';
    case 'auto':
    case 'ask':
    case 'acceptEdits':
    case 'default':
    default:
      return 'auto';
  }
}

/** A server-strict daemon silently downgrades bypass; mirror that in the UI. */
export function clampPermissionMode(
  mode: string,
  bypassAllowed: boolean,
): ProductPermissionMode {
  const normalized = normalizePermissionMode(mode);
  return !bypassAllowed && normalized === 'bypass' ? 'auto' : normalized;
}

function buildPermissionModeOptions(runtime: string | null | undefined): PermissionModeOption[] {
  switch (runtime) {
    case 'codex':
      return [
        { mode: 'readOnly', description: '只读分析与查代码，禁止改文件与执行写命令' },
        { mode: 'auto', description: '常规开发、联网与常用 MCP 自动放行；高危/不可逆命令仍需审批' },
        { mode: 'bypass', description: '关闭沙箱并跳过全部工具审批（高风险）' },
      ];
    case 'deepseek':
      return [
        { mode: 'readOnly', description: '只读沙箱；可分析代码与联网查询，禁止写入与写命令' },
        { mode: 'auto', description: '工作区读写、常规命令与常用 MCP 自动放行；高危命令仍需审批' },
        { mode: 'bypass', description: '关闭沙箱并跳过全部工具审批（高风险）' },
      ];
    case 'antigravity':
      return [
        { mode: 'readOnly', description: '仅只读分析、检索与联网；禁止修改文件与执行写命令' },
        { mode: 'auto', description: '常规编辑、开发命令、联网与常用 MCP 自动放行；高危命令仍需审批' },
        { mode: 'bypass', description: '自动放行全部工具审批（高风险）' },
      ];
    case 'claude':
      return [
        { mode: 'readOnly', description: '只读分析与规划；禁止修改文件与执行写命令' },
        { mode: 'auto', description: '编辑、常规命令、联网与常用 MCP 自动放行；高危命令（如 rm -rf / git push）仍需审批' },
        { mode: 'bypass', description: '全部工具直接放行（高风险）' },
      ];
    case 'builtin':
      return [
        { mode: 'readOnly', description: '只读模式；不挂载写工具，禁止改文件与执行写命令' },
        { mode: 'auto', description: '工作区内读写、常规命令、联网与常用 MCP 自动放行；高危命令仍需审批' },
        { mode: 'bypass', description: '全路径读写且跳过全部审批（极高风险）' },
      ];
    default:
      return [
        { mode: 'readOnly', description: '只读分析与规划；禁止修改文件与执行写命令' },
        { mode: 'auto', description: '常规开发、测试、联网与常用 MCP 自动放行；仅高危/不可逆命令需审批' },
        { mode: 'bypass', description: '跳过全部工具审批（高风险）' },
      ];
  }
}

export const PERMISSION_MODE_LABEL: Record<ProductPermissionMode, string> = {
  readOnly: 'Read-only',
  auto: 'Auto',
  bypass: 'Bypass',
};

/** Labels for wire values that may be an unknown/legacy string. */
export function permissionModeLabel(mode: string): string {
  if (mode === 'ask' || mode === 'acceptEdits' || mode === 'default') {
    return PERMISSION_MODE_LABEL.auto;
  }
  return PERMISSION_MODE_LABEL[mode as ProductPermissionMode] ?? mode;
}
