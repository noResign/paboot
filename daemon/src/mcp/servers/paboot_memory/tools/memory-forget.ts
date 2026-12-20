import { requireToolPermission } from '../../../gate.js';
import type { McpTool } from '../../../types.js';
import { sessionQuery } from './session.js';

export const memoryForgetTool: McpTool = {
  definition: {
    name: 'memory_forget',
    description:
      'Forget (archive and tombstone) an inaccurate or obsolete memory item in the current workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        itemId: {
          type: 'string',
          description: 'Full item UUID or short `#mem_xxxx` tag from the memory block.',
        },
        reason: {
          type: 'string',
          description: 'Optional short reason why this memory was forgotten.',
        },
      },
      required: ['itemId'],
    },
  },
  async run(args, ctx) {
    const itemId = typeof args.itemId === 'string' ? args.itemId.trim() : '';
    if (!itemId) throw new Error('itemId is required');
    await requireToolPermission(ctx, 'mcp__paboot_memory__memory_forget', args);
    const params = new URLSearchParams(sessionQuery(ctx));
    return ctx.callDaemon('POST', `/api/internal/memory/forget?${params.toString()}`, {
      itemId,
      ...(typeof args.reason === 'string' ? { reason: args.reason } : {}),
    });
  },
};
