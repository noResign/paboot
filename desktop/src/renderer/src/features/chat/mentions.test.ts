import { describe, expect, it } from 'vitest';
import { mentionOptions, mentionTokenAt, mentionedAgentIds } from './mentions';

const agents = [
  { id: 'a1', name: '审阅', summary: '审查改动', available: true },
  { id: 'a2', name: '性能', summary: '压测与查询', available: false },
  { id: 'a3', name: '审阅助手', summary: '长篇审查', available: true },
];

describe('composer mentions', () => {
  it('finds whole-word mentions and dedupes', () => {
    expect(mentionedAgentIds('@审阅 看看，@审阅 再看', agents)).toEqual(['a1']);
    expect(mentionedAgentIds('@审阅助手 看一下', agents)).toEqual(['a3']);
    // `@审阅` followed by more name characters is not the shorter agent.
    expect(mentionedAgentIds('@审阅助手', agents)).not.toContain('a1');
  });

  it('ignores a name inside a blockquote or code', () => {
    // `引用` prepends `> 引用 某人：…`; an @ in someone else's words is not a request.
    expect(mentionedAgentIds('> 引用 审阅：@性能 需要改一下\n\n继续', agents)).toEqual([]);
    expect(mentionedAgentIds('看 `@审阅` 那段', agents)).toEqual([]);
    expect(mentionedAgentIds('```\n@审阅\n```', agents)).toEqual([]);
  });

  it('detects the token under the caret', () => {
    expect(mentionTokenAt('帮我看看 @审', 8)).toEqual({ start: 5, query: '审' });
    expect(mentionTokenAt('@', 1)).toEqual({ start: 0, query: '' });
    expect(mentionTokenAt('@审 阅', 5)).toBeNull();
    expect(mentionTokenAt('foo@bar', 7)).toBeNull();
    // Mid-word `@` is prose, not a mention; whitespace is required unless it
    // is the very first character.
    expect(mentionTokenAt('你好@审', 4)).toBeNull();
    expect(mentionTokenAt('大发@得df', 7)).toBeNull();
    expect(mentionTokenAt('你好 @审', 5)).toEqual({ start: 3, query: '审' });
    // Punctuation is a valid separator in Chinese prose.
    expect(mentionTokenAt('你好，@审', 5)).toEqual({ start: 3, query: '审' });
    expect(mentionTokenAt('（@审', 3)).toEqual({ start: 1, query: '审' });
  });

  it('requires a word boundary before @ when deriving ids', () => {
    expect(mentionedAgentIds('@审阅 看一下', agents)).toEqual(['a1']);
    expect(mentionedAgentIds('请 @审阅 看一下', agents)).toEqual(['a1']);
    expect(mentionedAgentIds('看这个，@审阅 一下', agents)).toEqual(['a1']);
    expect(mentionedAgentIds('(@审阅) 看一下', agents)).toEqual(['a1']);
    expect(mentionedAgentIds('大发@审阅 看一下', agents)).toEqual([]);
  });

  it('filters by name or summary and lists available members first', () => {
    expect(mentionOptions(agents, '压测').map((agent) => agent.id)).toEqual(['a2']);
    expect(mentionOptions(agents, '').map((agent) => agent.id)).toEqual(['a1', 'a3', 'a2']);
    expect(mentionOptions(agents, '', 2)).toHaveLength(2);
  });

  it('keeps room members ahead of the workspace pool', () => {
    const mixed = [
      { id: 'w1', name: 'Zeta', available: true },
      { id: 'm1', name: 'Alpha', available: false, member: true, hasContext: true },
    ];
    expect(mentionOptions(mixed, '', 1).map((agent) => agent.id)).toEqual(['m1']);
  });
});
