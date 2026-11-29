import type { McpTool } from '../../../types.js';

export const deleteSubtaskTool: McpTool = {
  definition: {
    name: 'delete_subtask',
    description: 'Remove a subtask from a todo.',
    inputSchema: {
      type: 'object',
      properties: {
        todoId: { type: 'string', description: 'Parent todo id.' },
        subtaskId: { type: 'string', description: 'Subtask id.' },
      },
      required: ['todoId', 'subtaskId'],
    },
  },
  run(args, ctx) {
    const todoId = typeof args.todoId === 'string' ? args.todoId : '';
    const subtaskId = typeof args.subtaskId === 'string' ? args.subtaskId : '';
    if (!todoId || !subtaskId) throw new Error('todoId and subtaskId are required');
    return ctx.callDaemon(
      'POST',
      `/api/internal/mcp/todos/${encodeURIComponent(todoId)}/subtasks/${encodeURIComponent(subtaskId)}/delete`,
      { runId: ctx.runId },
    );
  },
};
