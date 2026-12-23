import { describe, expect, it } from 'vitest';
import {
  buildTraceNodes,
  describeToolItem,
  describeTraceHeader,
  displayToolName,
  formatToolInput,
  formatTraceDuration,
  splitAssistantContent,
} from './traceTree';
import type { BubbleItem } from './traceTree';
import type { ContentBlock } from '../../store/chat/types';

type ToolBlock = Extract<ContentBlock, { kind: 'tool' }>;

function tool(
  id: string,
  name: string,
  input: unknown = {},
  overrides: Partial<ToolBlock> = {},
): ToolBlock {
  return {
    kind: 'tool',
    id,
    name,
    input,
    result: null,
    isError: false,
    interrupted: false,
    running: false,
    ...overrides,
  };
}

describe('splitAssistantContent', () => {
  it('returns plain text with no trace when there are no thinking or tool blocks', () => {
    const split = splitAssistantContent([
      { kind: 'text', text: '第一段' },
      { kind: 'text', text: '第二段' },
    ]);
    expect(split.hasTrace).toBe(false);
    expect(split.traceBlocks).toEqual([]);
    expect(split.finalText).toBe('第一段\n\n第二段');
    expect(split.outsideBlocks).toEqual([]);
  });

  it('folds intermediate narration and trace blocks while keeping trailing text and questions outside', () => {
    const split = splitAssistantContent([
      { kind: 'thinking', active: false },
      { kind: 'text', text: '我先看一下 git 状态' },
      tool('t1', 'Bash', { command: 'git status' }),
      { kind: 'question', toolUseId: 'q1', questions: [], answered: false },
      tool('t2', 'Bash', { command: 'git diff --stat' }),
      { kind: 'notice', text: '上下文已压缩' },
      { kind: 'text', text: '检查完毕，已提交到本地 main 分支。' },
    ]);

    expect(split.hasTrace).toBe(true);
    expect(split.traceBlocks.map((block) => block.kind)).toEqual(['thinking', 'text', 'tool', 'tool']);
    expect(split.finalText).toBe('检查完毕，已提交到本地 main 分支。');
    expect(split.outsideBlocks.map((block) => block.kind)).toEqual(['question', 'notice']);
  });

  it('produces an empty finalText when a turn only called tools', () => {
    const split = splitAssistantContent([tool('t1', 'Bash', { command: 'ls' })]);
    expect(split.hasTrace).toBe(true);
    expect(split.traceBlocks).toHaveLength(1);
    expect(split.finalText).toBe('');
  });

  it('keeps the prose written after a blocking question below the card', () => {
    const split = splitAssistantContent([
      { kind: 'text', text: '先问你一句' },
      tool('ask', 'AskUserQuestion'),
      { kind: 'question', toolUseId: 'q1', questions: [], answered: true, permissionId: 'p1' },
      { kind: 'text', text: '按你的选择继续做完了。' },
    ]);

    // The pre-ask line is narration, so it folds into the trace; the answer
    // prose stays below the card instead of jumping above it.
    expect(split.finalText).toBe('按你的选择继续做完了。');
    expect(split.outsideItems.map(itemKey)).toEqual(['question:q1', 'text:按你的选择继续做完了。']);
  });

  it('interleaves prose and notices around a question when there is no trace at all', () => {
    const split = splitAssistantContent([
      { kind: 'text', text: '开头' },
      { kind: 'question', toolUseId: 'q1', questions: [], answered: true },
      { kind: 'notice', text: '上下文已压缩' },
      { kind: 'text', text: '结尾' },
    ]);

    expect(split.hasTrace).toBe(false);
    expect(split.traceBlocks).toEqual([]);
    expect(split.outsideItems.map(itemKey)).toEqual([
      'text:开头',
      'question:q1',
      'notice:上下文已压缩',
      'text:结尾',
    ]);
  });
});

/** Readable identity of a bubble item, so order assertions stay obvious. */
function itemKey(item: BubbleItem): string {
  switch (item.kind) {
    case 'text':
      return `text:${item.text}`;
    case 'question':
      return `question:${item.block.toolUseId}`;
    case 'notice':
      return `notice:${item.block.text}`;
  }
}

describe('buildTraceNodes', () => {
  it('groups 2+ consecutive tools of the same semantic category and leaves a lone tool unnested', () => {
    const nodes = buildTraceNodes([
      { kind: 'thinking', active: false },
      { kind: 'thinking', active: false },
      tool('c1', 'Bash', { command: 'git status' }),
      tool('c2', 'Bash', { command: 'git diff' }),
      tool('r1', 'Read', { file_path: 'src/index.ts' }),
      { kind: 'text', text: '接着修改文件' },
      tool('e1', 'Edit', { file_path: 'src/a.ts' }),
      tool('e2', 'Write', { file_path: 'src/b.ts' }),
    ]);

    expect(nodes.map((node) => node.kind)).toEqual([
      'thinking',
      'tool_group',
      'tool',
      'note',
      'tool_group',
    ]);
    expect(nodes[1]).toMatchObject({ kind: 'tool_group', category: 'command', label: '执行命令' });
    expect((nodes[1] as { tools: unknown[] }).tools).toHaveLength(2);
    expect(nodes[4]).toMatchObject({ kind: 'tool_group', category: 'edit', label: '修改文件' });
  });

  it('names repeated unknown/MCP tools after the shared tool name', () => {
    const nodes = buildTraceNodes([
      tool('m1', 'mcp__github__list_issues'),
      tool('m2', 'mcp__github__list_issues'),
    ]);
    expect(nodes).toHaveLength(1);
    expect(nodes[0]).toMatchObject({ kind: 'tool_group', label: '调用 github/list_issues' });
  });
});

describe('describeToolItem and formatToolInput', () => {
  it('prefers command description for Bash summary and renders $ command in detail view', () => {
    const t = tool('c1', 'Bash', {
      description: 'check git status and recent commits',
      command: 'git status && git log -n 5',
    });
    expect(describeToolItem(t)).toEqual({
      verb: '执行',
      detail: 'check git status and recent commits',
      fullDetail: 'git status && git log -n 5',
    });
    expect(formatToolInput(t)).toBe('$ git status && git log -n 5');
  });

  it('formats MCP names and shortens long file paths', () => {
    expect(displayToolName('mcp__lark__search_docs')).toBe('lark/search_docs');
    const longPath = '/Users/renbin/OpenProject/paboot/desktop/src/renderer/src/features/chat/Transcript.tsx';
    const item = describeToolItem(tool('r1', 'Read', { file_path: longPath }), 40);
    expect(item.verb).toBe('读取');
    expect(item.detail).toBe('…/features/chat/Transcript.tsx');
    expect(item.fullDetail).toBe(longPath);
  });

  it('formats space-admin tools with human-readable Chinese labels', () => {
    const delegated = describeToolItem(
      tool('s1', 'space_create_session', { title: '修复登录态', bot: '后端Bot' }),
    );
    expect(delegated.verb).toBe('派发子会话');
    expect(delegated.detail).toBe('修复登录态 · 后端Bot');

    const liveHeader = describeTraceHeader({
      live: true,
      blocks: [tool('s1', 'space_create_session', { title: '修复登录态' }, { running: true })],
      elapsedMs: 3_000,
    });
    expect(liveHeader.primary).toBe('正在调用子任务');
  });
});

describe('formatTraceDuration and describeTraceHeader', () => {
  it('formats compact durations', () => {
    expect(formatTraceDuration(null)).toBeNull();
    expect(formatTraceDuration(400)).toBe('<1s');
    expect(formatTraceDuration(12_000)).toBe('12s');
    expect(formatTraceDuration(60_000)).toBe('1m');
    expect(formatTraceDuration(80_000)).toBe('1m 20s');
    expect(formatTraceDuration(3_900_000)).toBe('1h 5m');
  });

  it('summarizes live and completed runs cleanly', () => {
    const live = describeTraceHeader({
      live: true,
      blocks: [tool('t1', 'Bash', { command: 'pnpm test' }, { running: true })],
      elapsedMs: 14_000,
    });
    expect(live.primary).toBe('正在执行命令');
    expect(live.meta).toBe('14s · 1 步');

    const done = describeTraceHeader({
      live: false,
      blocks: [
        tool('t1', 'Bash', { command: 'git status' }),
        tool('t2', 'Bash', { command: 'git commit' }, { isError: true }),
      ],
      elapsedMs: 60_000,
    });
    expect(done.primary).toBe('已执行 1m');
    expect(done.meta).toBe('2 步');
  });
});
