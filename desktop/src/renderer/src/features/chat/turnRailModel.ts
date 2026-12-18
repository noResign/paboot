import type { ChatMessage, PendingAnswer } from '../../store/chat/types';

export interface TurnRailItem {
  /** User message id, matching `[data-msg-id]` in Transcript. */
  id: string;
  /** 1-based ordinal among all user turns in this session. */
  index: number;
  /** Compact user prompt shown as the preview card heading. */
  prompt: string;
  /** Compact plain-text preview of the Bot reply following this turn. */
  replyPreview: string;
  /** User message timestamp (epoch ms), or null when unavailable. */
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

/**
 * Extract one navigation dot per user turn, paired with a compact preview of
 * the Bot reply that followed it.
 */
export function extractTurnRailItems(
  messages: readonly ChatMessage[],
  pendingAnswers: readonly PendingAnswer[] = [],
): TurnRailItem[] {
  const items: TurnRailItem[] = [];

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]!;
    if (msg.kind !== 'user') continue;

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
      if (next.kind === 'user') break;
      const text = assistantTextOf(next);
      if (text) {
        replyRaw = text;
        break;
      }
    }

    const at = typeof msg.at === 'number' && Number.isFinite(msg.at) && msg.at > 0 ? msg.at : null;
    items.push({
      id: msg.id,
      index: items.length + 1,
      prompt,
      replyPreview: replyRaw ? stripMarkdownPreview(replyRaw) : '',
      at,
    });
  }

  // If the latest turn is currently streaming in `pendingAnswers` and has no
  // committed reply text yet, borrow the live text for the hover preview.
  if (items.length > 0 && pendingAnswers.length > 0) {
    const last = items[items.length - 1]!;
    if (!last.replyPreview) {
      for (const pending of pendingAnswers) {
        const text = assistantTextOf(pending.message);
        if (text) {
          last.replyPreview = stripMarkdownPreview(text);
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
 * Pick the currently active turn dot based on mounted user-row positions.
 * Chooses the last turn whose top is at or above `thresholdPx`, falling back
 * to the first mounted turn when scrolled above it.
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
