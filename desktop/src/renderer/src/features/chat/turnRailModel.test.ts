import { describe, expect, it } from 'vitest';
import type { PanelRoundDto } from '../../../../shared/contract';
import type { ChatMessage, PendingAnswer } from '../../store/chat/types';
import { extractTurnRailItems, findActiveTurnId, stripMarkdownPreview } from './turnRailModel';

function userMsg(id: string, text: string, extra?: Partial<Extract<ChatMessage, { kind: 'user' }>>): ChatMessage {
  return { kind: 'user', id, text, ...extra };
}

function assistantMsg(
  id: string,
  text: string,
  extra?: Partial<Extract<ChatMessage, { kind: 'assistant' }>>,
): ChatMessage {
  return {
    kind: 'assistant',
    id,
    blocks: text ? [{ kind: 'text', text }] : [],
    usage: null,
    error: null,
    done: true,
    ...extra,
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
      messageId: 'u1',
      index: 1,
      prompt: '第一轮 提问',
      replyPreview: '总结 已修改 AppShell.tsx 的 顶栏',
      meta: null,
      at: 1_700_000_000_000,
    });
    expect(turns[1]).toEqual({
      id: 'u2',
      messageId: 'u2',
      index: 2,
      prompt: '[2 张图片]',
      replyPreview: '收到两张截图，马上处理。',
      meta: null,
      at: 1_700_000_060_000,
    });
  });

  it('includes cabinet rounds in chronological order alongside user messages', () => {
    const messages: ChatMessage[] = [
      userMsg('u1', '评审新版权限架构方案', { at: 1_700_000_000_000 }),
      assistantMsg('a-scout', '代码基线扫描完成，发现 3 处权限入口。', { runId: 'run-0' }),
      assistantMsg('a-div-1', '架构师建议统一收口到 PermissionManager。', { runId: 'run-1' }),
      assistantMsg('a-div-2', '安全官建议增加超时默认拒绝。', { runId: 'run-1b' }),
      assistantMsg('a-crit-1', '互评阶段达成共识。', { runId: 'run-2' }),
      userMsg('u2', '再补充一下 Windows 场景', { at: 1_700_000_300_000 }),
      assistantMsg('a-synth', '最终方案已覆盖三平台。', { runId: 'run-3' }),
    ];
    const rounds: PanelRoundDto[] = [
      {
        round: 0,
        phase: 'diverge',
        firstRunId: 'run-0',
        summaryRunId: null,
        summary: null,
        done: 1,
        failed: 0,
        total: 1,
        startedAt: 1_700_000_010_000,
        endedAt: 1_700_000_020_000,
      },
      {
        round: 1,
        phase: 'diverge',
        firstRunId: 'run-1',
        summaryRunId: 'run-1-sum',
        summary: '**核心共识**：收口权限校验并默认拒绝。',
        done: 2,
        failed: 0,
        total: 2,
        startedAt: 1_700_000_050_000,
        endedAt: 1_700_000_090_000,
      },
      {
        round: 2,
        phase: 'critique',
        firstRunId: 'run-2',
        summaryRunId: null,
        summary: null,
        done: 1,
        failed: 1,
        total: 2,
        startedAt: 1_700_000_120_000,
        endedAt: 1_700_000_180_000,
      },
      {
        round: 3,
        phase: 'synth',
        firstRunId: 'run-3',
        summaryRunId: null,
        summary: '最终收敛方案已落地。',
        done: 1,
        failed: 0,
        total: 1,
        startedAt: 1_700_000_310_000,
        endedAt: 1_700_000_360_000,
      },
    ];

    const items = extractTurnRailItems(messages, [], rounds);
    expect(items.map((item) => ({ id: item.id, index: item.index, prompt: item.prompt, meta: item.meta }))).toEqual([
      { id: 'u1', index: 1, prompt: '评审新版权限架构方案', meta: null },
      { id: 'round:0', index: 2, prompt: '勘察简报', meta: '1/1 完成' },
      { id: 'round:1', index: 3, prompt: '第 1 轮 · 独立提案', meta: '2/2 完成' },
      { id: 'round:2', index: 4, prompt: '第 2 轮 · 互评', meta: '1/2 完成 · 1 失败' },
      { id: 'u2', index: 5, prompt: '再补充一下 Windows 场景', meta: null },
      { id: 'round:3', index: 6, prompt: '第 3 轮 · 收敛方案', meta: '1/1 完成' },
    ]);
    // Round 0 has no digest, falls back to first speech; Round 1 prefers digest.
    expect(items[1]?.replyPreview).toBe('代码基线扫描完成，发现 3 处权限入口。');
    expect(items[2]?.replyPreview).toBe('核心共识：收口权限校验并默认拒绝。');
    expect(items[2]?.messageId).toBe('a-div-1');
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
