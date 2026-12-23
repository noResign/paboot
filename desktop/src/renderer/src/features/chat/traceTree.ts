import { toolSummary } from './segments';
import type { ContentBlock } from '../../store/chat/types';

export type ToolBlock = Extract<ContentBlock, { kind: 'tool' }>;
export type QuestionBlock = Extract<ContentBlock, { kind: 'question' }>;
export type OutsideBlock = Extract<ContentBlock, { kind: 'question' | 'notice' }>;

export type ToolCategory = 'command' | 'read' | 'search' | 'edit' | 'web' | 'agent' | 'other';

/**
 * One visible bubble item, in the order the runtime produced it. Prose is split
 * into segments so it stays on its own side of a question card: a blocking ask
 * keeps the run alive, so the text the model writes *after* the answer belongs
 * below the card, not above it.
 */
export type BubbleItem =
  | { kind: 'text'; key: string; text: string }
  | { kind: 'question'; key: string; block: QuestionBlock }
  | { kind: 'notice'; key: string; block: Extract<ContentBlock, { kind: 'notice' }> };

export interface SplitAssistantContent {
  /** Chronological blocks that belong inside the collapsible run trace. */
  traceBlocks: ContentBlock[];
  /** Final assistant prose emitted after the last trace block (or all prose when there is no trace). */
  finalText: string;
  /** Questions and system notices are always shown outside the collapsed trace. */
  outsideBlocks: OutsideBlock[];
  /**
   * Bubble content in chronological order: prose segments interleaved with the
   * question/notice cards. Render this, not "all prose then all cards".
   */
  outsideItems: BubbleItem[];
  /** True when the message contains at least one thinking or tool block. */
  hasTrace: boolean;
}

export type TraceNode =
  | { kind: 'thinking'; key: string; active: boolean }
  | { kind: 'note'; key: string; text: string }
  | { kind: 'tool'; key: string; tool: ToolBlock }
  | {
      kind: 'tool_group';
      key: string;
      category: ToolCategory;
      label: string;
      tools: ToolBlock[];
    };

export interface ToolItemSummary {
  verb: string;
  detail: string | null;
  fullDetail: string | null;
}

export interface TraceHeaderSummary {
  primary: string;
  meta: string | null;
  toolCount: number;
  active: boolean;
}

/**
 * Partition an assistant message into its collapsible execution trace and its
 * visible final reply.
 *
 * Everything up to and including the last `thinking` or `tool` block (including
 * intermediate narration sentences) goes into `traceBlocks` in chronological
 * order. Any text after that stays outside as the final reply, while questions
 * and system notices always remain outside so they are never hidden behind a
 * collapsed trace.
 *
 * `outsideItems` keeps that outside content chronological, which matters for a
 * blocking question (builtin / Codex): the run pauses on the ask and resumes in
 * the same message, so the answer prose follows the card and must render below
 * it.
 */
export function splitAssistantContent(blocks: readonly ContentBlock[]): SplitAssistantContent {
  let lastTraceIndex = -1;
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index]!;
    if (block.kind === 'thinking' || block.kind === 'tool') lastTraceIndex = index;
  }

  const traceBlocks: ContentBlock[] = [];
  const outsideBlocks: OutsideBlock[] = [];
  const outsideItems: BubbleItem[] = [];
  const finalParts: string[] = [];

  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index]!;

    // Cards stay outside the trace wherever they landed in the run.
    if (block.kind === 'question') {
      outsideBlocks.push(block);
      outsideItems.push({ kind: 'question', key: block.toolUseId || `question-${index}`, block });
      continue;
    }
    if (block.kind === 'notice') {
      outsideBlocks.push(block);
      outsideItems.push({ kind: 'notice', key: `notice-${index}`, block });
      continue;
    }

    if (block.kind === 'thinking' || block.kind === 'tool') {
      traceBlocks.push(block);
      continue;
    }

    if (index <= lastTraceIndex) {
      // Intermediate narration belongs inside the collapsed trace.
      if (block.text.trim() !== '') traceBlocks.push(block);
      continue;
    }

    if (block.text.trim() === '') continue;
    finalParts.push(block.text);
    outsideItems.push({ kind: 'text', key: `text-${index}`, text: block.text });
  }

  return {
    traceBlocks,
    finalText: finalParts.join('\n\n'),
    outsideBlocks,
    outsideItems,
    hasTrace: lastTraceIndex >= 0,
  };
}

const CATEGORY_BY_TOOL: Record<string, ToolCategory> = {
  bash: 'command',
  bashoutput: 'command',
  killbash: 'command',
  run_command: 'command',
  shell: 'command',
  exec_command: 'command',
  execute_command: 'command',
  terminal: 'command',
  read: 'read',
  read_file: 'read',
  view_file: 'read',
  ls: 'read',
  list_dir: 'read',
  list_files: 'read',
  grep: 'search',
  glob: 'search',
  grep_search: 'search',
  find_by_name: 'search',
  search_files: 'search',
  search: 'search',
  edit: 'edit',
  write: 'edit',
  multiedit: 'edit',
  notebookedit: 'edit',
  edit_file: 'edit',
  write_file: 'edit',
  apply_patch: 'edit',
  replace_file_content: 'edit',
  multi_replace_file_content: 'edit',
  webfetch: 'web',
  websearch: 'web',
  web_fetch: 'web',
  web_search: 'web',
  search_web: 'web',
  fetch_url: 'web',
  agent: 'agent',
  task: 'agent',
  subagent: 'agent',
  invoke_subagent: 'agent',
  dispatch_agent: 'agent',
  space_create_session: 'agent',
  space_send_session: 'agent',
  space_get_session_status: 'agent',
  space_cancel_session: 'agent',
  space_search_sessions: 'search',
  space_list_sessions: 'read',
  space_read_session: 'read',
  space_get_overview: 'read',
  space_get_bot: 'read',
  space_list_quick_prompts: 'read',
};

const CATEGORY_GROUP_LABEL: Record<ToolCategory, string> = {
  command: '执行命令',
  read: '查看文件',
  search: '搜索代码',
  edit: '修改文件',
  web: '网络查询',
  agent: '调用子任务',
  other: '工具调用',
};

export function toolCategoryOf(name: string): ToolCategory {
  return CATEGORY_BY_TOOL[name.toLowerCase()] ?? 'other';
}

/**
 * Group chronological trace blocks into a nested tree:
 * - 2+ consecutive tools of the same semantic category collapse into a
 *   `tool_group` (matching "Ran commands ⌄");
 * - a lone tool sits directly at level 2 to avoid redundant single-item nesting;
 * - consecutive thinking blocks merge into one quiet line;
 * - intermediate narration text stays inline in chronological order.
 */
export function buildTraceNodes(traceBlocks: readonly ContentBlock[]): TraceNode[] {
  const nodes: TraceNode[] = [];
  let toolRun: ToolBlock[] = [];
  let runCategory: ToolCategory | null = null;

  const flushTools = (): void => {
    if (toolRun.length === 0 || !runCategory) return;
    const tools = toolRun;
    const category = runCategory;
    toolRun = [];
    runCategory = null;
    if (tools.length === 1) {
      const only = tools[0]!;
      nodes.push({ kind: 'tool', key: only.id, tool: only });
      return;
    }
    const label = groupLabelFor(category, tools);
    nodes.push({
      kind: 'tool_group',
      key: `${category}-${tools[0]!.id}`,
      category,
      label,
      tools,
    });
  };

  for (let index = 0; index < traceBlocks.length; index += 1) {
    const block = traceBlocks[index]!;
    if (block.kind === 'tool') {
      const category = toolCategoryOf(block.name);
      if (runCategory !== null && runCategory !== category) {
        flushTools();
      }
      runCategory = category;
      toolRun.push(block);
      continue;
    }

    flushTools();

    if (block.kind === 'thinking') {
      const prev = nodes[nodes.length - 1];
      if (prev?.kind === 'thinking') {
        prev.active = prev.active || block.active;
      } else {
        nodes.push({ kind: 'thinking', key: `think-${index}`, active: block.active });
      }
    } else if (block.kind === 'text' && block.text.trim() !== '') {
      nodes.push({ kind: 'note', key: `note-${index}`, text: block.text.trim() });
    }
  }

  flushTools();
  return nodes;
}

function groupLabelFor(category: ToolCategory, tools: readonly ToolBlock[]): string {
  if (category !== 'other') return CATEGORY_GROUP_LABEL[category];
  const uniqueNames = new Set(tools.map((tool) => displayToolName(tool.name)));
  if (uniqueNames.size === 1) {
    const only = [...uniqueNames][0]!;
    return `调用 ${only}`;
  }
  return CATEGORY_GROUP_LABEL.other;
}

/** Render `mcp__server__tool` cleanly as `server / tool`. */
export function displayToolName(name: string): string {
  if (name.startsWith('mcp__')) {
    const parts = name.slice(5).split('__').filter(Boolean);
    if (parts.length >= 2) return `${parts[0]}/${parts.slice(1).join('/')}`;
  }
  return name;
}

/** Human-readable single-line label for a tool step inside the trace tree. */
export function describeToolItem(tool: ToolBlock, limit = 88): ToolItemSummary {
  const category = toolCategoryOf(tool.name);
  const record =
    tool.input && typeof tool.input === 'object' ? (tool.input as Record<string, unknown>) : null;
  const lower = tool.name.toLowerCase();

  if (lower.startsWith('space_')) {
    const spaceItem = describeSpaceAdminTool(lower, record, limit);
    if (spaceItem) return spaceItem;
  }

  if (category === 'command') {
    const desc = firstString(record, ['description', 'toolSummary']);
    const cmd = firstString(record, ['command', 'CommandLine', 'cmd']);
    const full = desc ?? cmd;
    return {
      verb: '执行',
      detail: truncate(full, limit),
      fullDetail: cmd ?? full,
    };
  }

  if (category === 'read') {
    const path = firstString(record, ['file_path', 'path', 'Path', 'TargetFile']);
    const verb = lower === 'ls' || lower === 'list_dir' || lower === 'list_files' ? '列出' : '读取';
    return {
      verb,
      detail: path ? shortenPath(path, limit) : null,
      fullDetail: path,
    };
  }

  if (category === 'search') {
    const pattern = firstString(record, ['pattern', 'query', 'Query']);
    const scope = firstString(record, ['path', 'SearchPath', 'SearchDirectory']);
    const combined = pattern && scope ? `${pattern} · ${shortenPath(scope, 36)}` : (pattern ?? scope);
    return {
      verb: '搜索',
      detail: truncate(combined, limit),
      fullDetail: pattern ?? scope,
    };
  }

  if (category === 'edit') {
    const path = firstString(record, ['file_path', 'path', 'Path', 'TargetFile']);
    const verb = lower === 'write' || lower === 'write_file' ? '写入' : '修改';
    return {
      verb,
      detail: path ? shortenPath(path, limit) : null,
      fullDetail: path,
    };
  }

  if (category === 'web') {
    const target = firstString(record, ['query', 'url']);
    const verb = lower.includes('search') ? '搜索网页' : '访问网页';
    return {
      verb,
      detail: truncate(target, limit),
      fullDetail: target,
    };
  }

  if (category === 'agent') {
    const target = firstString(record, ['description', 'Role', 'prompt', 'Prompt']);
    return {
      verb: '子任务',
      detail: truncate(target, limit),
      fullDetail: target,
    };
  }

  const gist = toolSummary(tool.input, limit);
  return {
    verb: displayToolName(tool.name),
    detail: gist,
    fullDetail: gist,
  };
}

/** Format a tool's input for the expanded detail view (shell command or formatted JSON). */
export function formatToolInput(tool: ToolBlock): string {
  const category = toolCategoryOf(tool.name);
  if (category === 'command' && tool.input && typeof tool.input === 'object') {
    const record = tool.input as Record<string, unknown>;
    const cmd = firstString(record, ['command', 'CommandLine', 'cmd'], false);
    if (cmd) return `$ ${cmd}`;
  }
  return JSON.stringify(tool.input, null, 2);
}

/** Compact duration label (`12s`, `1m`, `1m 20s`, `1h 5m`). */
export function formatTraceDuration(ms: number | null | undefined): string | null {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1_000) return '<1s';
  const totalSeconds = Math.round(ms / 1_000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) {
    return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`;
  }
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes === 0 ? `${hours}h` : `${hours}h ${remMinutes}m`;
}

/** Top-level collapsed summary for a live or finished run trace. */
export function describeTraceHeader(input: {
  live: boolean;
  blocks: readonly ContentBlock[];
  elapsedMs: number | null;
}): TraceHeaderSummary {
  const toolCount = input.blocks.filter((block) => block.kind === 'tool').length;
  const duration = formatTraceDuration(input.elapsedMs);

  if (input.live) {
    const activeLabel = liveActivitySummary(input.blocks);
    const metaParts: string[] = [];
    if (duration) metaParts.push(duration);
    if (toolCount > 0) metaParts.push(`${toolCount} 步`);
    return {
      primary: activeLabel,
      meta: metaParts.length > 0 ? metaParts.join(' · ') : null,
      toolCount,
      active: true,
    };
  }

  let primary: string;
  const metaParts: string[] = [];
  if (duration) {
    primary = toolCount > 0 ? `已执行 ${duration}` : `已思考 ${duration}`;
    if (toolCount > 0) metaParts.push(`${toolCount} 步`);
  } else {
    primary = toolCount > 0 ? `已执行 ${toolCount} 步` : '已思考';
  }

  return {
    primary,
    meta: metaParts.length > 0 ? metaParts.join(' · ') : null,
    toolCount,
    active: false,
  };
}

function liveActivitySummary(blocks: readonly ContentBlock[]): string {
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index]!;
    if (block.kind === 'tool' && block.running) {
      const category = toolCategoryOf(block.name);
      if (category !== 'other') return `正在${CATEGORY_GROUP_LABEL[category]}`;
      return `正在调用 ${displayToolName(block.name)}`;
    }
    if (block.kind === 'thinking' && block.active) return '正在思考';
    if (block.kind === 'text' && block.text.trim() !== '') return '正在输出';
  }
  return '正在运行';
}

function describeSpaceAdminTool(
  lowerName: string,
  record: Record<string, unknown> | null,
  limit: number,
): ToolItemSummary | null {
  switch (lowerName) {
    case 'space_create_session': {
      const title = firstString(record, ['title']);
      const target = firstString(record, ['bot', 'runtime']);
      const combined = title && target ? `${title} · ${target}` : (title ?? target);
      return { verb: '派发子会话', detail: truncate(combined, limit), fullDetail: combined };
    }
    case 'space_send_session': {
      const target = firstString(record, ['bot', 'sessionId']);
      const prompt = firstString(record, ['prompt']);
      const combined = target && prompt ? `${target} · ${prompt}` : (target ?? prompt);
      return { verb: '发送会话指令', detail: truncate(combined, limit), fullDetail: combined };
    }
    case 'space_get_session_status': {
      const sid = firstString(record, ['sessionId']);
      return { verb: '查看子会话状态', detail: truncate(sid, limit), fullDetail: sid };
    }
    case 'space_cancel_session': {
      const sid = firstString(record, ['sessionId']);
      return { verb: '取消会话', detail: truncate(sid, limit), fullDetail: sid };
    }
    case 'space_delete_session': {
      const sid = firstString(record, ['sessionId']);
      return { verb: '删除会话', detail: truncate(sid, limit), fullDetail: sid };
    }
    case 'space_list_sessions': {
      const agent = firstString(record, ['agentId']);
      return { verb: '列出空间会话', detail: truncate(agent, limit), fullDetail: agent };
    }
    case 'space_search_sessions': {
      const query = firstString(record, ['query']);
      return { verb: '搜索空间会话', detail: truncate(query, limit), fullDetail: query };
    }
    case 'space_read_session': {
      const sid = firstString(record, ['sessionId']);
      return { verb: '读取会话内容', detail: truncate(sid, limit), fullDetail: sid };
    }
    case 'space_get_overview':
      return { verb: '读取空间总览', detail: null, fullDetail: null };
    case 'space_get_bot': {
      const bot = firstString(record, ['bot']);
      return { verb: '查看 Bot 详情', detail: truncate(bot, limit), fullDetail: bot };
    }
    case 'space_create_bot': {
      const name = firstString(record, ['name']);
      return { verb: '创建 Bot', detail: truncate(name, limit), fullDetail: name };
    }
    case 'space_update_bot': {
      const bot = firstString(record, ['bot', 'name']);
      return { verb: '更新 Bot', detail: truncate(bot, limit), fullDetail: bot };
    }
    case 'space_delete_bot': {
      const bot = firstString(record, ['bot']);
      return { verb: '删除 Bot', detail: truncate(bot, limit), fullDetail: bot };
    }
    case 'space_write_instructions':
      return { verb: '更新空间介绍', detail: null, fullDetail: null };
    case 'space_write_doc': {
      const title = firstString(record, ['title', 'id']);
      return { verb: '写入知识文档', detail: truncate(title, limit), fullDetail: title };
    }
    case 'space_delete_doc': {
      const id = firstString(record, ['id']);
      return { verb: '删除知识文档', detail: truncate(id, limit), fullDetail: id };
    }
    case 'space_delete_skill': {
      const id = firstString(record, ['id']);
      return { verb: '删除工作区技能', detail: truncate(id, limit), fullDetail: id };
    }
    case 'space_list_quick_prompts': {
      const scope = firstString(record, ['scopeId']);
      return { verb: '读取快捷提示', detail: truncate(scope, limit), fullDetail: scope };
    }
    case 'space_manage_quick_prompts': {
      const label = firstString(record, ['label', 'action']);
      return { verb: '管理快捷提示', detail: truncate(label, limit), fullDetail: label };
    }
    case 'space_update_workspace_settings': {
      const name = firstString(record, ['name']);
      return { verb: '更新空间设置', detail: truncate(name, limit), fullDetail: name };
    }
    case 'space_apply_template': {
      const key = firstString(record, ['templateKey']);
      return { verb: '套用空间模版', detail: truncate(key, limit), fullDetail: key };
    }
    default:
      return null;
  }
}

function firstString(
  record: Record<string, unknown> | null,
  keys: readonly string[],
  flatten = true,
): string | null {
  if (!record) return null;
  for (const key of keys) {
    const value = record[key];
    if (typeof value !== 'string') continue;
    const text = flatten ? value.replace(/\s+/g, ' ').trim() : value.trim();
    if (text) return text;
  }
  return null;
}

function truncate(value: string | null, limit: number): string | null {
  if (!value) return null;
  return value.length > limit ? `${value.slice(0, limit)}…` : value;
}

function shortenPath(raw: string, limit: number): string {
  if (raw.length <= limit) return raw;
  const sep = raw.includes('\\') && !raw.includes('/') ? '\\' : '/';
  const parts = raw.split(/[\\/]+/).filter(Boolean);
  if (parts.length <= 2) return truncate(raw, limit)!;
  const tail = parts.slice(-3).join(sep);
  const shortened = `…${sep}${tail}`;
  return shortened.length > limit ? truncate(shortened, limit)! : shortened;
}
