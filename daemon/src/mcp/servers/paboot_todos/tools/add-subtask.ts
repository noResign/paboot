import type { McpTool } from '../../../types.js';

export const addSubtaskTool: McpTool = {
  definition: {
    name: 'add_subtask',
    description: 'Append a checklist item to an existing todo.',
    inputSchema: {
      type: 'object',
      properties: {
        todoId: { type: 'string', description: 'Parent todo id.' },
        title: { type: 'string', description: 'Subtask text.' },
      },
      required: ['todoId', 'title'],
    },
  },
  run(args, ctx) {
    const todoId = typeof args.todoId === 'string' ? args.todoId : '';
    if (!todoId) throw new Error('todoId is required');
    return ctx.callDaemon(
      'POST',
      `/api/internal/mcp/todos/${encodeURIComponent(todoId)}/subtasks`,
      { runId: ctx.runId, title: args.title },
    );
  },
};
