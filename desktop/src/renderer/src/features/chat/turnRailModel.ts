import type { PanelRoundDto } from '../../../../shared/contract';
import type { ChatMessage, PendingAnswer } from '../../store/chat/types';
import { roundDividerTitle } from './roundDivider';

export interface TurnRailItem {
  /** Anchor id matching `[data-nav-id]` in Transcript (user message id or `round:<N>`). */
  id: string;
  /** Backing message id in `messages[]`, used to expand Transcript's window before jumping. */
  messageId: string;
  /** 1-based ordinal among all navigation dots in this session. */
  index: number;
  /** Compact heading shown in the hover preview card (user prompt or round title). */
  prompt: string;
  /** Compact plain-text preview (Bot reply or round digest / first speech). */
  replyPreview: string;
  /** Optional concise status tag for cabinet rounds (e.g. `4/4 完成`). */
  meta: string | null;
  /** Timestamp (epoch ms), or null when unavailable. */
  at: number | null;
}

const MAX_PROMPT_CHARS = 180;
const MAX_REPLY_CHARS = 240;

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text;
}

/** Collapse markdown formatting into clean prose for a compact preview card. */
export function stripMarkdownPreview(raw: string): string {
  const cleaned = raw
    // Fenced code blocks: keep inner text compactly instead of raw backtick walls.
    .replace(/```[^\n]*\n?([\s\S]*?)```/g, '$1')
    // Markdown links & images: [label](url) -> label.
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    // Heading markers, blockquotes, list bullets.
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+\.\s+)/gm, '')
    // Inline emphasis & code ticks.
    .replace(/[`*_~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return truncate(cleaned, MAX_REPLY_CHARS);
}

function assistantTextOf(message: Extract<ChatMessage, { kind: 'assistant' }>): string {
  const parts: string[] = [];
  for (const block of message.blocks) {
    if (block.kind === 'text' && block.text.trim()) {
      parts.push(block.text.trim());
    }
  }
  if (parts.length > 0) return parts.join(' ');
  if (message.error?.trim()) return message.error.trim();
  return '';
}

function formatRoundMeta(round: PanelRoundDto): string | null {
  if (round.total <= 0) return null;
  return `${round.done}/${round.total} 完成${round.failed > 0 ? ` · ${round.failed} 失败` : ''}`;
}

/**
 * Extract chronological navigation dots for the left turn rail:
 * - Every user message becomes a dot paired with its Bot reply preview.
 * - In cabinet meetings (`rounds`), each round divider anchored on `firstRunId`
 *   also becomes a dot with its round title, digest (or first speech), and progress.
 */
export function extractTurnRailItems(
  messages: readonly ChatMessage[],
  pendingAnswers: readonly PendingAnswer[] = [],
  rounds?: readonly PanelRoundDto[],
): TurnRailItem[] {
  const roundByFirstRun = new Map<string, PanelRoundDto>();
  for (const round of rounds ?? []) {
    if (round.firstRunId) roundByFirstRun.set(round.firstRunId, round);
  }

  const items: TurnRailItem[] = [];
  let lastUserItem: TurnRailItem | null = null;

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]!;

    if (msg.kind === 'user') {
      const rawPrompt = msg.text.replace(/\s+/g, ' ').trim();
      const attachCount = msg.attachmentIds?.length ?? 0;
      const prompt = rawPrompt
        ? truncate(rawPrompt, MAX_PROMPT_CHARS)
        : attachCount > 1
          ? `[${attachCount} 张图片]`
          : attachCount === 1
            ? '[图片]'
            : '（空消息）';

      let replyRaw = '';
      for (let j = i + 1; j < messages.length; j++) {
        const next = messages[j]!;
        if (next.kind === 'user' || next.kind === 'divider') break;
        if (next.runId && roundByFirstRun.has(next.runId)) break;
        const text = assistantTextOf(next);
        if (text) {
          replyRaw = text;
          break;
        }
      }

      const at = typeof msg.at === 'number' && Number.isFinite(msg.at) && msg.at > 0 ? msg.at : null;
      const item: TurnRailItem = {
        id: msg.id,
        messageId: msg.id,
        index: items.length + 1,
        prompt,
        replyPreview: replyRaw ? stripMarkdownPreview(replyRaw) : '',
        meta: null,
        at,
      };
      items.push(item);
      lastUserItem = item;
      continue;
    }

    if (msg.kind !== 'assistant') continue;
    const round = msg.runId ? roundByFirstRun.get(msg.runId) : undefined;
    if (!round) continue;

    let previewRaw = round.summary?.trim() ?? '';
    if (!previewRaw) {
      for (let j = i; j < messages.length; j++) {
        const next = messages[j]!;
        if (next.kind === 'user' || next.kind === 'divider') break;
        if (j > i && next.runId && roundByFirstRun.has(next.runId)) break;
        const text = assistantTextOf(next);
        if (text) {
          previewRaw = text;
          break;
        }
      }
    }

    const at =
      typeof round.startedAt === 'number' && Number.isFinite(round.startedAt) && round.startedAt > 0
        ? round.startedAt
        : null;
    items.push({
      id: `round:${round.round}`,
      messageId: msg.id,
      index: items.length + 1,
      prompt: roundDividerTitle(round),
      replyPreview: previewRaw ? stripMarkdownPreview(previewRaw) : '',
      meta: formatRoundMeta(round),
      at,
    });
  }

  // If the latest user turn is currently streaming in `pendingAnswers` and has no
  // committed reply text yet, borrow the live text for the hover preview.
  if (lastUserItem && lastUserItem === items[items.length - 1] && pendingAnswers.length > 0) {
    if (!lastUserItem.replyPreview) {
      for (const pending of pendingAnswers) {
        const text = assistantTextOf(pending.message);
        if (text) {
          lastUserItem.replyPreview = stripMarkdownPreview(text);
          break;
        }
      }
    }
  }

  return items;
}

export interface TurnAnchorPosition {
  id: string;
  /** Offset in px from the top of the scroll container viewport. */
  top: number;
}

/**
 * Pick the currently active turn dot based on mounted anchor positions.
 * Chooses the last anchor whose top is at or above `thresholdPx`, falling back
 * to the first mounted anchor when scrolled above it.
 */
export function findActiveTurnId(
  turns: readonly TurnRailItem[],
  anchors: readonly TurnAnchorPosition[],
  thresholdPx = 96,
): string | null {
  if (turns.length === 0) return null;
  if (anchors.length === 0) return turns[turns.length - 1]!.id;

  let active: string | null = null;
  for (const anchor of anchors) {
    if (anchor.top <= thresholdPx) {
      active = anchor.id;
    } else {
      break;
    }
  }
  return active ?? anchors[0]!.id;
}
