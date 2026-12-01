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

const BRIEF_STYLE = `## 回复风格
像给忙碌的领导汇报一样回复用户：先给结论或答案，再按重要程度给要点。同一件事一句话能讲清就别用两句；用大白话，术语能少用就少用，别整段贴代码标识或日志，不复述过程、不写客套话。要省的是措辞，不是信息——结论、风险、需要用户决定或知道的点必须讲全；拿不准某点是否有用，就用一句话带上，而不是直接删掉。重要的展开，次要的一笔带过，用户要细节时再深入。`;

const DETAILED_STYLE = `## 回复风格
像给领导做汇报一样回复用户：先给结论，再把关键依据、步骤和风险讲清楚，不要省略会影响判断的信息。用大白话，术语能少用就少用，不堆整段日志和空话；该展开的地方要展开，但只为讲清楚，不为凑长度。`;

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
