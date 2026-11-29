import type { McpTool } from '../../../types.js';

export const completeTodoTool: McpTool = {
  definition: {
    name: 'complete_todo',
    description: 'Mark a todo as done.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Todo id.' },
      },
      required: ['id'],
    },
  },
  run(args, ctx) {
    const id = typeof args.id === 'string' ? args.id : '';
    if (!id) throw new Error('id is required');
    return ctx.callDaemon('POST', `/api/internal/mcp/todos/${encodeURIComponent(id)}/complete`, {
      runId: ctx.runId,
    });
  },
};
