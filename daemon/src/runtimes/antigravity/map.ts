import type { NormalizedEvent } from '../../types/api.js';
import { hasToolInput, normalizeAcpMcpToolName } from '../acp-tool-name.js';
import { normalizePlanTodos } from '../plan-todos.js';
import { formatToolResult } from '../tool-result.js';

/**
 * Pure projection from Antigravity ACP `session/update` notifications to the
 * daemon's runtime-agnostic event stream. Kept free of process/transport state
 * so mapping can be unit-tested without spawning `agy`.
 */

export interface ToolCallInfo {
  /** Antigravity's programmatic tool name (e.g. `run_command`, `edit_file`, `mcp__server__tool`). */
  name: string;
  input: unknown;
}

/** Canonical paboot tool names; clients branch on these for permission cards and edit auto-approval. */
const TOOL_NAMES: Record<string, string> = {
  bash: 'Bash',
  shell: 'Bash',
  run_command: 'Bash',
  execute: 'Bash',
  write: 'Write',
  write_file: 'Write',
  write_to_file: 'Write',
  edit: 'Edit',
  edit_file: 'Edit',
  replace_file_content: 'Edit',
  multi_replace_file_content: 'Edit',
  read: 'Read',
  read_file: 'Read',
  view_file: 'Read',
  view_file_outline: 'Read',
  view_code_item: 'Read',
  ls: 'LS',
  list_dir: 'LS',
  list_directory: 'LS',
  glob: 'Glob',
  find_by_name: 'Glob',
  search_files: 'Glob',
  grep: 'Grep',
  grep_search: 'Grep',
  web_search: 'WebSearch',
  search_web: 'WebSearch',
  web_fetch: 'WebFetch',
  read_url_content: 'WebFetch',
  ask_question: 'AskUserQuestion',
};

/** Map Antigravity native tool aliases and MCP wrappers/titles to canonical paboot tool names. */
export function mapToolName(
  raw: string,
  rawInput?: unknown,
  knownServerNames: readonly string[] = [],
): string {
  const native = TOOL_NAMES[raw];
  if (native) return native;
  return normalizeAcpMcpToolName(raw, rawInput, knownServerNames) ?? raw;
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function readString(record: Record<string, unknown> | null, key: string): string | null {
  const value = record?.[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function readNumber(record: Record<string, unknown> | null, key: string): number | null {
  const value = record?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Text carried by one ACP content block; `null` for non-text payloads. */
function contentText(value: unknown): string | null {
  const content = asRecord(value);
  if (content?.['type'] !== 'text') return null;
  return typeof content['text'] === 'string' ? content['text'] : null;
}

/** Flatten ACP `ToolCallContent[]` (and bare content blocks) into display text. */
function toolResultText(content: unknown, rawOutput: unknown): string {
  const rendered = formatToolResult(content);
  if (rendered !== '') return rendered;
  if (rawOutput === undefined || rawOutput === null) return '';
  return formatToolResult(rawOutput);
}

export interface AntigravityStreamMapper {
  /** Feed one `session/update` payload. */
  onUpdate(update: unknown): void;
  /** The last observed tool name/input for a call, used to enrich approvals. */
  toolCall(callId: string): ToolCallInfo | undefined;
}

export function createAntigravityStreamMapper(
  onEvent: (ev: NormalizedEvent) => void,
  knownServerNames: readonly string[] = [],
): AntigravityStreamMapper {
  const calls = new Map<string, ToolCallInfo>();
  const thinkingStarted = new Set<string>();
  let planSeq = 0;

  return {
    toolCall(callId) {
      return calls.get(callId);
    },

    onUpdate(update) {
      const u = asRecord(update);
      if (!u) return;
      switch (u['sessionUpdate']) {
        case 'agent_message_chunk': {
          const text = contentText(u['content']);
          if (text !== null && text.length > 0) onEvent({ type: 'text_delta', delta: text });
          return;
        }
        case 'agent_thought_chunk': {
          const messageId = readString(u, 'messageId') ?? '';
          if (!thinkingStarted.has(messageId)) {
            thinkingStarted.add(messageId);
            onEvent({ type: 'thinking_start' });
          }
          const text = contentText(u['content']);
          if (text !== null && text.length > 0) onEvent({ type: 'thinking_delta', delta: text });
          return;
        }
        case 'tool_call': {
          const id = readString(u, 'toolCallId');
          if (!id) return;
          const name =
            readString(u, 'name') ?? readString(u, 'title') ?? readString(u, 'kind') ?? 'tool';
          const input = u['rawInput'];
          calls.set(id, { name, input });
          const mappedName = mapToolName(name, input, knownServerNames);
          if (name === 'update_steps' || mappedName === 'TodoWrite') {
            const rec = asRecord(input);
            const todos = normalizePlanTodos(rec?.['todos'] ?? rec?.['steps'] ?? rec?.['entries']);
            if (todos.length > 0) {
              onEvent({ type: 'tool_use', id, name: 'TodoWrite', input: { todos } });
              return;
            }
          }
          onEvent({ type: 'tool_use', id, name: mappedName, input });
          return;
        }
        case 'plan': {
          const todos = normalizePlanTodos(u['entries'] ?? u['steps'] ?? u['plan']);
          if (todos.length > 0) {
            planSeq += 1;
            onEvent({
              type: 'tool_use',
              id: `acp-plan-${planSeq}`,
              name: 'TodoWrite',
              input: { todos },
            });
          }
          return;
        }
        case 'tool_call_update': {
          const id = readString(u, 'toolCallId');
          if (!id) return;
          const prev = calls.get(id);
          const updatedName = readString(u, 'name') ?? readString(u, 'title');
          const updatedInput = u['rawInput'];
          if (prev && (updatedName || hasToolInput(updatedInput))) {
            calls.set(id, {
              name: updatedName ?? prev.name,
              input: hasToolInput(updatedInput) ? updatedInput : prev.input,
            });
          }
          const status = readString(u, 'status');
          if (status !== 'completed' && status !== 'failed') return;
          onEvent({
            type: 'tool_result',
            toolUseId: id,
            content: toolResultText(u['content'], u['rawOutput']),
            isError: status === 'failed',
          });
          return;
        }
        case 'usage_update': {
          const used = readNumber(u, 'used');
          const size = readNumber(u, 'size');
          if (used === null && size === null) return;
          const cost = asRecord(u['cost']);
          const amount = readNumber(cost, 'amount');
          onEvent({
            type: 'usage',
            usage: null,
            contextTokens: used,
            contextWindow: size,
            ...(amount !== null && cost?.['currency'] === 'USD' ? { costUsd: amount } : {}),
          });
          return;
        }
        default:
          return;
      }
    },
  };
}
