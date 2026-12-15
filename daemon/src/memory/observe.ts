import type { EventRow, MessageRow } from '../db/db.js';
import { filterCaptureText } from './capture-filter.js';
import type { MemoryRunScope } from './scope-resolver.js';
import type { MemoryStore } from './store/index.js';
import type { MemoryEpisode } from './types.js';

export interface CaptureEpisodeInput {
  store: MemoryStore;
  scope: MemoryRunScope;
  sessionTitle?: string | null;
  messages: readonly MessageRow[];
  toolEvents: readonly EventRow[];
}

export interface ToolFiles {
  filesRead: string[];
  filesModified: string[];
}

const READ_TOOLS = new Set(['Read']);
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

/**
 * Mechanical L3 Episode baseline.
 *
 * Updates the single `(scope, sessionId)` episode card immediately after each
 * run so file lists and recent progress exist even in record-only mode (no
 * configured extraction model). When the background consolidation worker runs,
 * its structured `episode` output refines `title / summary / outcomes / handoff`
 * while preserving the unioned mechanical file lists.
 */
export function captureRunObservation(input: CaptureEpisodeInput): { episode: MemoryEpisode | null } {
  const firstUser = firstUserText(input.messages);
  const lastAssistant = lastAssistantText(input.messages);
  if (firstUser === '' && lastAssistant === '') return { episode: null };

  const files = extractToolFiles(input.toolEvents);
  const existing = input.store.episodes.findBySession(input.scope.scope, input.scope.sessionId);
  const derivedTitle = compact(input.sessionTitle?.trim() || firstUser || lastAssistant, 120);

  // Preserve LLM-distilled summary/outcomes/handoff if an earlier turn in this
  // session was already consolidated; otherwise maintain a clean mechanical baseline.
  const hasRichSummary = existing !== undefined && existing.outcomes.length > 0;
  const episode = input.store.episodes.upsertEpisode({
    scope: input.scope.scope,
    endId: input.scope.endId,
    sessionId: input.scope.sessionId,
    lastRunId: input.scope.runId,
    title: existing?.title && hasRichSummary ? existing.title : derivedTitle,
    summary: hasRichSummary ? existing.summary : compact(lastAssistant || firstUser, 320),
    ...(hasRichSummary ? {} : { outcomes: lastAssistant ? [compact(firstLine(lastAssistant), 200)] : [] }),
    filesRead: files.filesRead,
    filesModified: files.filesModified,
  });

  return { episode };
}

/** Structured file tools only; Bash stays empty rather than guessing. */
export function extractToolFiles(events: readonly EventRow[]): ToolFiles {
  const read = new Set<string>();
  const modified = new Set<string>();
  for (const event of events) {
    if (event.type !== 'tool_use') continue;
    let payload: unknown;
    try {
      payload = JSON.parse(event.payload);
    } catch {
      continue;
    }
    if (payload === null || typeof payload !== 'object') continue;
    const record = payload as Record<string, unknown>;
    const name = typeof record['name'] === 'string' ? record['name'] : '';
    const args = record['input'];
    if (args === null || typeof args !== 'object') continue;
    const input = args as Record<string, unknown>;
    const file =
      typeof input['file_path'] === 'string'
        ? input['file_path']
        : typeof input['notebook_path'] === 'string'
          ? input['notebook_path']
          : null;
    if (!file) continue;
    if (READ_TOOLS.has(name)) read.add(file);
    else if (WRITE_TOOLS.has(name)) modified.add(file);
  }
  return { filesRead: [...read], filesModified: [...modified] };
}

function firstUserText(messages: readonly MessageRow[]): string {
  for (const message of messages) {
    if (message.role !== 'user') continue;
    if (message.source === 'peer') continue;
    const text = filterCaptureText(message.content).trim();
    if (text !== '') return text;
  }
  return '';
}

function lastAssistantText(messages: readonly MessageRow[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role !== 'assistant') continue;
    if (message.source === 'peer') continue;
    const text = filterCaptureText(message.content).trim();
    if (text !== '') return text;
  }
  return '';
}

function firstLine(text: string): string {
  return text.split('\n').find((line) => line.trim() !== '')?.trim() ?? text;
}

function compact(text: string, max: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  const chars = Array.from(normalized);
  return chars.length <= max ? normalized : `${chars.slice(0, max - 1).join('')}…`;
}
