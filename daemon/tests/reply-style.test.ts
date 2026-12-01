import { describe, expect, it } from 'vitest';
import {
  configuredReplyStyleMode,
  resolveReplyStyleInstruction,
  SETTING_REPLY_STYLE,
  SETTING_REPLY_STYLE_CUSTOM,
} from '../src/context/reply-style';

function settings(entries: Record<string, string> = {}): (key: string) => string | null {
  return (key) => entries[key] ?? null;
}

describe('reply style', () => {
  it('defaults to the brief preset', () => {
    const text = resolveReplyStyleInstruction(settings());
    expect(text).toContain('## 回复风格');
    expect(text).toContain('要省的是措辞，不是信息');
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
    expect(text).toContain('要省的是措辞，不是信息');
  });

  it('invalid or missing mode falls back to brief', () => {
    expect(configuredReplyStyleMode(settings({ [SETTING_REPLY_STYLE]: 'bogus' }))).toBe('brief');
    expect(configuredReplyStyleMode(settings())).toBe('brief');
  });
});
