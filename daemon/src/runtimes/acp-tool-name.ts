const IDENTIFIER_RE = /^[A-Za-z0-9._-]+$/;

const BUILTIN_MCP_SERVERS = [
  'paboot_memory',
  'paboot_tasks',
  'paboot_todos',
  'paboot_plans',
] as const;

/** Lazy MCP wrapper tools whose real target lives in `{ ServerName, ToolName }`. */
const MCP_CALL_WRAPPERS: ReadonlySet<string> = new Set(['call_mcp_tool', 'use_mcp_tool', 'mcp_call_tool']);
/** MCP resource wrappers scoped by `{ ServerName }`. */
const MCP_RESOURCE_WRAPPERS: ReadonlySet<string> = new Set(['list_resources', 'read_resource']);
const SERVER_INPUT_KEYS = ['ServerName', 'serverName', 'server_name'] as const;
const TOOL_INPUT_KEYS = ['ToolName', 'toolName', 'tool_name'] as const;

/**
 * Bare tool names owned by paboot's internal MCP servers. ACP runtimes
 * sometimes surface only the bare tool name (or `Call <tool>`) without the
 * `mcp__<server>__` namespace; mapping them back lets the shared Policy
 * Decision Point apply the exact same risk classification as Claude/Builtin.
 */
const BARE_PABOOT_MCP_TOOLS: Readonly<Record<string, string>> = {
  search_memory: 'mcp__paboot_memory__search_memory',
  memory_timeline: 'mcp__paboot_memory__memory_timeline',
  memory_source: 'mcp__paboot_memory__memory_source',
  memory_save: 'mcp__paboot_memory__memory_save',
  memory_forget: 'mcp__paboot_memory__memory_forget',
  session_overview_get: 'mcp__paboot_memory__session_overview_get',
  session_overview_update: 'mcp__paboot_memory__session_overview_update',
  save_plan: 'mcp__paboot_plans__save_plan',
  update_plan: 'mcp__paboot_plans__update_plan',
  delete_plan: 'mcp__paboot_plans__delete_plan',
  add_todo: 'mcp__paboot_todos__add_todo',
  list_todos: 'mcp__paboot_todos__list_todos',
  complete_todo: 'mcp__paboot_todos__complete_todo',
  update_todo: 'mcp__paboot_todos__update_todo',
  delete_todo: 'mcp__paboot_todos__delete_todo',
  add_subtask: 'mcp__paboot_todos__add_subtask',
  toggle_subtask: 'mcp__paboot_todos__toggle_subtask',
  delete_subtask: 'mcp__paboot_todos__delete_subtask',
  schedule_task: 'mcp__paboot_tasks__schedule_task',
  cancel_scheduled_task: 'mcp__paboot_tasks__cancel_scheduled_task',
  list_scheduled_tasks: 'mcp__paboot_tasks__list_scheduled_tasks',
  list_sessions: 'mcp__paboot_tasks__list_sessions',
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readIdent(record: Record<string, unknown> | null, keys: readonly string[]): string | null {
  if (!record) return null;
  for (const key of keys) {
    const val = record[key];
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (IDENTIFIER_RE.test(trimmed)) return trimmed;
    }
  }
  return null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Normalize ACP MCP tool calls into paboot's canonical `mcp__<server>__<tool>`
 * form. Callers MUST check native tool aliases (Bash/Write/Edit/Read/…) first
 * so a native tool can never spoof itself as an MCP tool via input fields.
 *
 * Handles:
 * - Already-canonical `mcp__<server>__<tool>`
 * - Lazy MCP wrappers like Antigravity's `call_mcp_tool({ ServerName, ToolName, Arguments })`
 *   and `list_resources` / `read_resource` (`{ ServerName }`)
 * - Runtime-specific prefixes (`mcp_<server>_<tool>`, `<server>:<tool>`,
 *   `<server>/<tool>`, `<server>__<tool>`, `<server>.<tool>`) and human ACP titles
 *   such as `Call paboot_memory / memory_save`
 * - Bare internal paboot MCP tool names (e.g. `memory_save`, `memory_forget`)
 */
export function normalizeAcpMcpToolName(
  raw: string,
  rawInput?: unknown,
  knownServerNames: readonly string[] = [],
): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('mcp__')) return trimmed;

  const inputRec = asRecord(rawInput);
  // Only explicit MCP wrapper tools may take their target from model-controlled
  // arguments; otherwise any unknown tool could spoof itself as a low-risk MCP
  // call (`{ ServerName, ToolName }`) and inherit `auto`-mode MCP auto-allow.
  const lowered = trimmed.toLowerCase();
  if (MCP_CALL_WRAPPERS.has(lowered)) {
    const serverFromInput = readIdent(inputRec, SERVER_INPUT_KEYS);
    const toolFromInput = readIdent(inputRec, TOOL_INPUT_KEYS);
    return serverFromInput && toolFromInput ? `mcp__${serverFromInput}__${toolFromInput}` : null;
  }
  if (MCP_RESOURCE_WRAPPERS.has(lowered)) {
    const serverFromInput = readIdent(inputRec, SERVER_INPUT_KEYS);
    return serverFromInput ? `mcp__${serverFromInput}__${lowered}` : null;
  }

  const servers = [...new Set<string>([...BUILTIN_MCP_SERVERS, ...knownServerNames])]
    .filter((name) => IDENTIFIER_RE.test(name))
    .sort((a, b) => b.length - a.length);

  for (const server of servers) {
    const singlePrefix = `mcp_${server}_`;
    if (trimmed.startsWith(singlePrefix)) {
      const tool = trimmed.slice(singlePrefix.length);
      if (IDENTIFIER_RE.test(tool)) return `mcp__${server}__${tool}`;
    }
    for (const sep of ['__', ':', '/', '.']) {
      const prefix = `${server}${sep}`;
      if (trimmed.startsWith(prefix)) {
        const tool = trimmed.slice(prefix.length);
        if (IDENTIFIER_RE.test(tool)) return `mcp__${server}__${tool}`;
      }
    }
    const titleRe = new RegExp(
      `(?:^|[\\s:(/])${escapeRegExp(server)}\\s*(?:[:/·—-]|__)\\s*([A-Za-z0-9._-]+)(?:$|[\\s),])`,
    );
    const titleMatch = titleRe.exec(trimmed);
    if (titleMatch?.[1] && IDENTIFIER_RE.test(titleMatch[1])) {
      return `mcp__${server}__${titleMatch[1]}`;
    }
  }

  const bareMatch = /^(?:call\s+)?([a-z0-9_]+)$/i.exec(trimmed);
  if (bareMatch?.[1]) {
    const mapped = BARE_PABOOT_MCP_TOOLS[bareMatch[1]];
    if (mapped) return mapped;
  }

  return null;
}

/** True when `value` carries meaningful tool arguments (not undefined/null/empty object). */
export function hasToolInput(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'object' && !Array.isArray(value)) {
    return Object.keys(value as Record<string, unknown>).length > 0;
  }
  return true;
}
