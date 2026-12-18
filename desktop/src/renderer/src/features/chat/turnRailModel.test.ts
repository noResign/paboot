import { describe, expect, it } from 'vitest';
import type { ChatMessage, PendingAnswer } from '../../store/chat/types';
import { extractTurnRailItems, findActiveTurnId, stripMarkdownPreview } from './turnRailModel';

function userMsg(id: string, text: string, extra?: Partial<Extract<ChatMessage, { kind: 'user' }>>): ChatMessage {
  return { kind: 'user', id, text, ...extra };
}

function assistantMsg(id: string, text: string, error: string | null = null): ChatMessage {
  return {
    kind: 'assistant',
    id,
    blocks: text ? [{ kind: 'text', text }] : [],
    usage: null,
    error,
    done: true,
  };
}

describe('extractTurnRailItems', () => {
  it('pairs each user turn with its following assistant reply preview and timestamp', () => {
    const messages: ChatMessage[] = [
      userMsg('u1', '  第一轮\n提问  ', { at: 1_700_000_000_000 }),
      assistantMsg('a1', '### 总结\n- 已修改 [AppShell.tsx](file:///tmp/AppShell.tsx) 的 **顶栏**'),
      userMsg('u2', '', { attachmentIds: ['img-1', 'img-2'], at: 1_700_000_060_000 }),
      assistantMsg('a2', '收到两张截图，马上处理。'),
    ];

    const turns = extractTurnRailItems(messages);
    expect(turns).toHaveLength(2);
    expect(turns[0]).toEqual({
      id: 'u1',
      index: 1,
      prompt: '第一轮 提问',
      replyPreview: '总结 已修改 AppShell.tsx 的 顶栏',
      at: 1_700_000_000_000,
    });
    expect(turns[1]).toEqual({
      id: 'u2',
      index: 2,
      prompt: '[2 张图片]',
      replyPreview: '收到两张截图，马上处理。',
      at: 1_700_000_060_000,
    });
  });

  it('uses live pendingAnswers preview for the latest turn when no committed reply exists yet', () => {
    const messages: ChatMessage[] = [
      userMsg('u1', '第一句'),
      assistantMsg('a1', '第一句回复'),
      userMsg('u2', '第二句'),
    ];
    const pending: PendingAnswer[] = [
      {
        runId: 'r2',
        agentId: 'bot-1',
        message: {
          kind: 'assistant',
          id: 'live-r2',
          blocks: [{ kind: 'text', text: '正在整理 `CLAUDE.md` 的改动…' }],
          usage: null,
          error: null,
          done: false,
        },
      },
    ];

    const turns = extractTurnRailItems(messages, pending);
    expect(turns[1]?.replyPreview).toBe('正在整理 CLAUDE.md 的改动…');
  });

  it('strips fenced code markers and caps very long previews', () => {
    const cleaned = stripMarkdownPreview('```ts\nconst x = 1;\n```\n' + '很长的正文'.repeat(100));
    expect(cleaned.startsWith('const x = 1;')).toBe(true);
    expect(cleaned.endsWith('…')).toBe(true);
    expect(cleaned.length).toBeLessThanOrEqual(241);
  });
});

describe('findActiveTurnId', () => {
  const turns = extractTurnRailItems([
    userMsg('u1', 'one'),
    userMsg('u2', 'two'),
    userMsg('u3', 'three'),
  ]);

  it('picks the last turn at or above the threshold', () => {
    expect(
      findActiveTurnId(turns, [
        { id: 'u1', top: -400 },
        { id: 'u2', top: 40 },
        { id: 'u3', top: 520 },
      ]),
    ).toBe('u2');
  });

  it('falls back to the first mounted turn when all anchors are below the threshold', () => {
    expect(
      findActiveTurnId(turns, [
        { id: 'u2', top: 180 },
        { id: 'u3', top: 640 },
      ]),
    ).toBe('u2');
  });

  it('falls back to the latest turn when no anchors are mounted', () => {
    expect(findActiveTurnId(turns, [])).toBe('u3');
  });
});
