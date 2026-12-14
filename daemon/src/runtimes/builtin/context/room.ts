import type {
  RuntimeContextCollectContext,
  RuntimeContextContribution,
  RuntimeContextSource,
} from '../runtime-context.js';

/**
 * Room instructions for the builtin runtime (roster, routing/reply rules, peer
 * boundary).
 *
 * External runtimes receive this block through the system-prompt prelude;
 * builtin has no such channel (`systemContext` is ignored), so before this
 * source existed a builtin member never learned who else was in the room or
 * how to hand work back to the leader.
 */
export class RoomContextSource implements RuntimeContextSource {
  readonly id = 'room';

  constructor(private readonly text: string) {}

  collect(_context: RuntimeContextCollectContext): RuntimeContextContribution[] {
    const content = this.text.trim();
    if (!content) return [];
    return [
      {
        source: this.id,
        kind: 'other',
        stability: 'dynamic',
        trust: 'system',
        priority: 90,
        content,
        required: true,
      },
    ];
  }
}
