import type { McpTool } from '../../../types.js';

export const deleteTodoTool: McpTool = {
  definition: {
    name: 'delete_todo',
    description:
      'Permanently delete a todo and its subtasks. This cannot be undone; prefer complete_todo unless the user asked to remove it.',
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
    return ctx.callDaemon('POST', `/api/internal/mcp/todos/${encodeURIComponent(id)}/delete`, {
      runId: ctx.runId,
    });
  },
};
