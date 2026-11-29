import type { McpTool } from '../../../types.js';

export const updateTodoTool: McpTool = {
  definition: {
    name: 'update_todo',
    description:
      "Update an existing todo (any todo in the global list, whether AI- or user-created). Tags are replaced wholesale when provided. Use complete_todo to mark done, or pass status here.",
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Todo id, from list_todos or add_todo.' },
        title: { type: 'string' },
        dueAt: {
          type: ['string', 'null'],
          description: 'New deadline as an ISO 8601 string, or null to clear it.',
        },
        priority: { type: 'string', enum: ['none', 'low', 'medium', 'high'] },
        status: { type: 'string', enum: ['open', 'done'] },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Replaces the todo’s entire tag list when present.',
        },
      },
      required: ['id'],
    },
  },
  run(args, ctx) {
    const id = typeof args.id === 'string' ? args.id : '';
    if (!id) throw new Error('id is required');
    return ctx.callDaemon('POST', `/api/internal/mcp/todos/${encodeURIComponent(id)}/update`, {
      runId: ctx.runId,
      title: args.title,
      dueAt: args.dueAt,
      priority: args.priority,
      status: args.status,
      tags: args.tags,
    });
  },
};
