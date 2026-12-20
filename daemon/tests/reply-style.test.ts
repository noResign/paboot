import { describe, expect, it } from 'vitest';
import {
  configuredReplyStyleMode,
  resolveReplyStyleInstruction,
  RESPONSE_STYLE_CLOSE,
  RESPONSE_STYLE_OPEN,
  SETTING_REPLY_STYLE,
  SETTING_REPLY_STYLE_CUSTOM,
} from '../src/context/reply-style';
import { filterCaptureText } from '../src/memory/capture-filter';
import { appendPrelude, MEMORY_CONTEXT_CLOSE, MEMORY_CONTEXT_OPEN } from '../src/context/prelude';
import { builtinGlobalPromptSections } from '../src/runtimes/builtin/index';

function settings(entries: Record<string, string> = {}): (key: string) => string | null {
  return (key) => entries[key] ?? null;
}

describe('reply style', () => {
  it('defaults to the brief preset', () => {
    const text = resolveReplyStyleInstruction(settings());
    expect(text).toContain('## 回复风格');
    expect(text).toContain('直接给结论或结果');
    expect(text).toContain('不要播报过程');
  });

  it('off injects nothing', () => {
    expect(resolveReplyStyleInstruction(settings({ [SETTING_REPLY_STYLE]: 'off' }))).toBeNull();
  });

  it('detailed uses the fuller preset', () => {
    const text = resolveReplyStyleInstruction(settings({ [SETTING_REPLY_STYLE]: 'detailed' }));
    expect(text).toContain('该展开的地方要展开');
  });

  it('custom text is used verbatim (a heading is added when missing)', () => {
    const text = resolveReplyStyleInstruction(
      settings({ [SETTING_REPLY_STYLE]: 'custom', [SETTING_REPLY_STYLE_CUSTOM]: '只说重点' }),
    );
    expect(text).toBe('## 回复风格\n只说重点');
  });

  it('keeps a custom heading as written', () => {
    const text = resolveReplyStyleInstruction(
      settings({ [SETTING_REPLY_STYLE]: 'custom', [SETTING_REPLY_STYLE_CUSTOM]: '## 我的风格\n只讲结论' }),
    );
    expect(text).toBe('## 我的风格\n只讲结论');
  });

  it('an empty custom text falls back to brief instead of disabling the style', () => {
    const text = resolveReplyStyleInstruction(settings({ [SETTING_REPLY_STYLE]: 'custom' }));
    expect(text).toContain('直接给结论或结果');
  });

  it('invalid or missing mode falls back to brief', () => {
    expect(configuredReplyStyleMode(settings({ [SETTING_REPLY_STYLE]: 'bogus' }))).toBe('brief');
    expect(configuredReplyStyleMode(settings())).toBe('brief');
  });

  it('places builtin reply-style in the tail slot and includes execution discipline', () => {
    const sections = builtinGlobalPromptSections('## 回复风格\n极简');
    expect(sections.find((s) => s.id === 'global.execution')).toBeDefined();
    expect(sections.find((s) => s.id === 'global.reply-style')).toMatchObject({
      placement: 'tail',
      stability: 'stable',
    });
  });

  it('strips <paboot-response-style> from captured memory text', () => {
    const raw = `${RESPONSE_STYLE_OPEN}\n## 回复风格\n直接答\n${RESPONSE_STYLE_CLOSE}\n\n帮我看下代码`;
    expect(filterCaptureText(raw)).toBe('帮我看下代码');
  });

  it('appends response-style outside <paboot-memory-context> via appendPrelude', () => {
    const mem = {
      prefix: `${MEMORY_CONTEXT_OPEN}\n## 记忆\nfoo\n${MEMORY_CONTEXT_CLOSE}`,
      used: 10,
      overBudget: false,
      omitted: 0,
    };
    const style = {
      prefix: `${RESPONSE_STYLE_OPEN}\n## 回复风格\n极简\n${RESPONSE_STYLE_CLOSE}`,
      used: 8,
      overBudget: false,
      omitted: 0,
    };
    const combined = appendPrelude(mem, style);
    expect(combined).toEqual({
      prefix: `${mem.prefix}\n\n${style.prefix}`,
      used: 18,
      overBudget: false,
      omitted: 0,
    });
  });
});
