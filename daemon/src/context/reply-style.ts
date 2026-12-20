/**
 * Platform-wide reply style, shared by every runtime.
 *
 * Modes: `off` / `brief` / `detailed` / `custom`. The text is stable per mode
 * so an unchanged setting keeps the prompt-cache prefix warm. Non-native
 * runtimes receive it through the context prelude; builtin adds it as a global
 * prompt section. Command sessions are excluded by the caller — their "prompt"
 * is a shell line, not a conversation.
 */
export const REPLY_STYLE_MODES = ['off', 'brief', 'detailed', 'custom'] as const;
export type ReplyStyleMode = (typeof REPLY_STYLE_MODES)[number];

export const DEFAULT_REPLY_STYLE_MODE: ReplyStyleMode = 'brief';
/** Cap on user-supplied custom style text (characters). */
export const MAX_REPLY_STYLE_CUSTOM_LENGTH = 2000;

export const SETTING_REPLY_STYLE = 'reply_style';
export const SETTING_REPLY_STYLE_CUSTOM = 'reply_style_custom';

/** Dedicated wrapper for external runtimes so style rules are not read as background memory. */
export const RESPONSE_STYLE_OPEN = '<paboot-response-style>';
export const RESPONSE_STYLE_CLOSE = '</paboot-response-style>';

const BRIEF_STYLE = `## 回复风格
直接给结论或结果，严格精简，不要客套、不要复述问题、不要播报过程。
- 简单问题 1～3 句话答完；复杂问题先给一句话结论，再列最关键的几点（默认不超过 5 条）。
- 要省的是措辞，不是关键信息：结论、改动结果、风险和需要用户决定的点必须说清；次要细节默认省略，等用户追问再展开。
- 禁止套汇报模板、禁止为显得完整而硬凑小节、禁止贴大段原始日志或无关代码。`;

const DETAILED_STYLE = `## 回复风格
先给结论，再讲清关键依据、步骤和风险，不要省略会影响判断的信息。语言平实直接，不要客套或播报过程，不堆整段原始日志；该展开的地方要展开，但只为讲清楚，不为凑长度。`;

export function isReplyStyleMode(value: unknown): value is ReplyStyleMode {
  return typeof value === 'string' && (REPLY_STYLE_MODES as readonly string[]).includes(value);
}

/** `reply_style` setting, or the default. Invalid values are ignored. */
export function configuredReplyStyleMode(
  getSetting: (key: string) => string | null,
): ReplyStyleMode {
  const stored = getSetting(SETTING_REPLY_STYLE);
  return isReplyStyleMode(stored) ? stored : DEFAULT_REPLY_STYLE_MODE;
}

export function configuredReplyStyleCustom(
  getSetting: (key: string) => string | null,
): string | null {
  const stored = getSetting(SETTING_REPLY_STYLE_CUSTOM)?.trim();
  return stored ? stored : null;
}

/**
 * Resolve the instruction text to inject, or `null` for `off`.
 *
 * An empty `custom` falls back to the brief preset rather than injecting
 * nothing, so selecting custom without text never silently disables the style.
 */
export function resolveReplyStyleInstruction(
  getSetting: (key: string) => string | null,
): string | null {
  const mode = configuredReplyStyleMode(getSetting);
  if (mode === 'off') return null;
  if (mode === 'detailed') return DETAILED_STYLE;
  if (mode === 'custom') {
    const custom = configuredReplyStyleCustom(getSetting);
    if (!custom) return BRIEF_STYLE;
    // Let users write a plain paragraph or their own heading.
    return custom.startsWith('#') ? custom : `## 回复风格\n${custom}`;
  }
  return BRIEF_STYLE;
}
