import type { ChatMessage, PendingAnswer } from '../../store/chat/types';

export interface LiveTranscriptExtras {
  pendingAnswers?: readonly PendingAnswer[];
  displayQueue?: readonly PendingAnswer[];
  dispatchedCount?: number;
  turnSending?: boolean;
}

/**
 * A cheap stand-in for "the transcript rendered something new".
 *
 * The scroll follower needs to re-run on every streamed token, so it cannot
 * deep-compare the message list — but it does need to change for *any* visible
 * growth: a new message, more text, a tool result landing, a block appearing,
 * or a live/queued room answer updating at the bottom of the transcript.
 */
export function transcriptSignature(
  messages: ChatMessage[],
  extras?: LiveTranscriptExtras,
): string {
  const last = messages[messages.length - 1];
  const base = `${messages.length}:${last ? messageWeight(last) : 0}`;
  if (!extras) return base;
  const pendingWeight = (extras.pendingAnswers ?? []).reduce(
    (sum, answer) => sum + messageWeight(answer.message),
    0,
  );
  const queueWeight = (extras.displayQueue ?? []).reduce(
    (sum, answer) => sum + messageWeight(answer.message),
    0,
  );
  const pendingCount = extras.pendingAnswers?.length ?? 0;
  const queueCount = extras.displayQueue?.length ?? 0;
  const dispatchedCount = extras.dispatchedCount ?? 0;
  const sending = extras.turnSending ? 1 : 0;
  return `${base}|${pendingCount}:${pendingWeight}|${queueCount}:${queueWeight}|${dispatchedCount}|${sending}`;
}

function messageWeight(message: ChatMessage): number {
  if (message.kind === 'user') return message.text.length;
  if (message.kind === 'divider') return message.label.length;
  let weight = 0;
  for (const block of message.blocks) {
    switch (block.kind) {
      case 'text':
        weight += block.text.length;
        break;
      case 'thinking':
        weight += block.active ? 2 : 1;
        break;
      case 'tool':
        weight += block.name.length + (block.result?.length ?? 0) + (block.running ? 0 : 1);
        break;
      case 'question':
        weight += block.questions.length;
        break;
      case 'notice':
        weight += block.text.length;
        break;
    }
  }
  return weight;
}
