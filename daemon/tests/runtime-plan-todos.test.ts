import { describe, expect, it } from 'vitest';
import type { NormalizedEvent } from '../src/types/api';
import { createCodexStreamMapper } from '../src/runtimes/codex/map';
import { createDeepSeekStreamMapper } from '../src/runtimes/deepseek/map';
import { createAntigravityStreamMapper } from '../src/runtimes/antigravity/map';

describe('runtime plan updates -> TodoWrite normalization', () => {
  it('maps Codex turn/plan/updated into a TodoWrite tool_use event', () => {
    const events: NormalizedEvent[] = [];
    const mapper = createCodexStreamMapper((ev) => events.push(ev));
    mapper.onNotification('turn/plan/updated', {
      turnId: 't1',
      plan: [
        { step: 'Inspect files', status: 'completed' },
        { step: 'Apply patch', status: 'inProgress' },
        { step: 'Run tests', status: 'pending' },
      ],
    });
    expect(events).toEqual([
      {
        type: 'tool_use',
        id: 'codex-plan-1',
        name: 'TodoWrite',
        input: {
          todos: [
            { content: 'Inspect files', status: 'completed' },
            { content: 'Apply patch', status: 'in_progress' },
            { content: 'Run tests', status: 'pending' },
          ],
        },
      },
    ]);
  });

  it('maps DeepSeek ACP plan updates into TodoWrite tool_use events', () => {
    const events: NormalizedEvent[] = [];
    const mapper = createDeepSeekStreamMapper((ev) => events.push(ev));
    mapper.onUpdate({
      sessionUpdate: 'plan',
      entries: [
        { content: 'Read code', status: 'completed' },
        { content: 'Fix bug', status: 'in_progress' },
      ],
    });
    expect(events).toEqual([
      {
        type: 'tool_use',
        id: 'acp-plan-1',
        name: 'TodoWrite',
        input: {
          todos: [
            { content: 'Read code', status: 'completed' },
            { content: 'Fix bug', status: 'in_progress' },
          ],
        },
      },
    ]);
  });

  it('maps Antigravity ACP plan and update_steps tool calls into TodoWrite', () => {
    const events: NormalizedEvent[] = [];
    const mapper = createAntigravityStreamMapper((ev) => events.push(ev));
    mapper.onUpdate({
      sessionUpdate: 'plan',
      entries: [{ content: 'Step A', status: 'done' }],
    });
    mapper.onUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'call-steps-1',
      name: 'update_steps',
      rawInput: {
        steps: [
          { title: 'Step A', status: 'done' },
          { title: 'Step B', status: 'in_progress' },
        ],
      },
    });
    expect(events).toEqual([
      {
        type: 'tool_use',
        id: 'acp-plan-1',
        name: 'TodoWrite',
        input: { todos: [{ content: 'Step A', status: 'completed' }] },
      },
      {
        type: 'tool_use',
        id: 'call-steps-1',
        name: 'TodoWrite',
        input: {
          todos: [
            { content: 'Step A', status: 'completed' },
            { content: 'Step B', status: 'in_progress' },
          ],
        },
      },
    ]);
  });
});
