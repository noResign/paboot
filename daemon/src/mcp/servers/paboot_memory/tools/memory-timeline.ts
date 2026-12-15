import type { McpTool } from '../../../types.js';
import { sessionQuery } from './session.js';

export const memoryTimelineTool: McpTool = {
  definition: {
    name: 'memory_timeline',
    description:
      'List recent session episodes (summary, outcomes, unfinished handoff, and touched files) for the current workspace, newest first.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Maximum session episodes (default 25).' },
      },
    },
  },
  async run(args, ctx) {
    const params = new URLSearchParams(sessionQuery(ctx));
    if (typeof args.limit === 'number') params.set('limit', String(args.limit));
    return ctx.callDaemon('GET', `/api/internal/memory/episodes?${params.toString()}`);
  },
};
