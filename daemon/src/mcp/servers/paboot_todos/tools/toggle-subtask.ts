import type { McpTool } from '../../../types.js';

export const toggleSubtaskTool: McpTool = {
  definition: {
    name: 'toggle_subtask',
    description: 'Toggle a subtask done/undone, or set it explicitly with `done`.',
    inputSchema: {
      type: 'object',
      properties: {
        todoId: { type: 'string', description: 'Parent todo id.' },
        subtaskId: { type: 'string', description: 'Subtask id (from the todo’s subtasks).' },
        done: { type: 'boolean', description: 'Set explicitly; omit to flip the current value.' },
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
      `/api/internal/mcp/todos/${encodeURIComponent(todoId)}/subtasks/${encodeURIComponent(subtaskId)}/toggle`,
      { runId: ctx.runId, done: args.done },
    );
  },
};
