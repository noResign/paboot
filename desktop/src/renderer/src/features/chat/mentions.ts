/**
 * `@` handling for the composer.
 *
 * Mentions are derived from the text at send time rather than stored as chips:
 * editing or deleting a name in the draft then does the obvious thing, and
 * there is no second source of truth to drift. The daemon re-resolves names
 * anyway — this only supplies the structured ids for clients that have them.
 */

export interface MentionAgent {
  id: string;
  name: string;
  summary?: string;
  /** Disabled/offline members are listed but cannot be picked. */
  available?: boolean;
  heavy?: boolean;
  /** False for a workspace agent that is not in this room yet. */
  member?: boolean;
  /** This member already has its own provider conversation in the room. */
  hasContext?: boolean;
  /** This member is answering or queued; clearing now would 409. */
  busy?: boolean;
}

const WORD_CHAR = /[\p{L}\p{N}_]/u;

/**
 * A mention must start the text or follow a separator: whitespace, Chinese /
 * ASCII punctuation, or a symbol. `请@审阅` is still rejected — the character
 * before it is a word — while `，@审阅`, `（@审阅）` and `@审阅` work.
 * Keep in sync with `daemon/src/agents/mentions.ts`.
 */
const MENTION_BOUNDARY = /[\s\p{P}\p{S}]/u;

/**
 * Quoted text is not an instruction: code fences/inline code and blockquote
 * lines are removed before looking for `@name`. Must match the daemon's rule in
 * `daemon/src/agents/mentions.ts` — a quote (including the one this composer
 * prepends for "引用") is someone else's words and must not address anyone.
 */
function stripQuoted(text: string): string {
  return text
    .replace(/```[\s\S]*?(?:```|$)/g, '')
    .replace(/`[^`\n]*`/g, '')
    .split('\n')
    .filter((line) => !/^\s*>/.test(line))
    .join('\n');
}

/** Agent ids whose `@name` appears in the text, whole-word, deduped. */
export function mentionedAgentIds(text: string, agents: readonly MentionAgent[]): string[] {
  const said = stripQuoted(text);
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const agent of agents) {
    const needle = `@${agent.name}`;
    let from = 0;
    for (;;) {
      const at = said.indexOf(needle, from);
      if (at < 0) break;
      const end = at + needle.length;
      // Same boundary as the picker: a mention starts the text or follows a
      // separator. `大发@审阅` is prose, not an address.
      if (at > 0 && !MENTION_BOUNDARY.test(said[at - 1]!)) {
        from = end;
        continue;
      }
      const next = said[end];
      if (next === undefined || !WORD_CHAR.test(next)) {
        if (!seen.has(agent.id)) {
          seen.add(agent.id);
          ids.push(agent.id);
        }
        break;
      }
      from = end;
    }
  }
  return ids;
}

/**
 * The `@token` under the caret, if any.
 *
 * Only whitespace terminates the query: names may contain CJK characters,
 * digits and dots, and stopping at the first non-letter would make `@审阅`
 * impossible to type.
 */
export function mentionTokenAt(
  text: string,
  caret: number,
): { start: number; query: string } | null {
  const before = text.slice(0, Math.max(0, Math.min(caret, text.length)));
  const at = before.lastIndexOf('@');
  if (at < 0) return null;
  const query = before.slice(at + 1);
  if (query.length > 40 || /\s/.test(query)) return null;
  // A mention starts the text or follows a separator. `foo@bar` is an email and
  // `大发@得` is prose; neither should open the picker mid-word.
  if (at > 0 && !MENTION_BOUNDARY.test(before[at - 1]!)) return null;
  return { start: at, query };
}

/** Candidates for the popover, available members first. */
export function mentionOptions(
  agents: readonly MentionAgent[],
  query: string,
  limit = 6,
): MentionAgent[] {
  const needle = query.trim().toLowerCase();
  return agents
    .filter((agent) => {
      if (!needle) return true;
      return (
        agent.name.toLowerCase().includes(needle) ||
        (agent.summary ?? '').toLowerCase().includes(needle)
      );
    })
    .sort((a, b) => {
      // Room members first: their rows carry actions (clear context), and they
      // are what the draft usually addresses. Alphabetical order used to push
      // members past the limit.
      const member = Number(b.member === true) - Number(a.member === true);
      if (member !== 0) return member;
      const avail = Number(b.available ?? true) - Number(a.available ?? true);
      return avail !== 0 ? avail : a.name.localeCompare(b.name);
    })
    .slice(0, limit);
}
