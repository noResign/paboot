import type { McpTool } from '../../../types.js';

export const addTodoTool: McpTool = {
  definition: {
    name: 'add_todo',
    description:
      "Add an item to the user's single global todo list. The item is tagged with the current workspace as its origin and recorded as AI-created. Optionally include a deadline, priority, tags, and checklist subtasks.",
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'One-line description of what needs doing.' },
        dueAt: {
          type: 'string',
          description: 'Deadline as an ISO 8601 string, e.g. 2026-12-01T09:00:00+08:00. Omit for no deadline.',
        },
        priority: { type: 'string', enum: ['none', 'low', 'medium', 'high'], description: 'Defaults to none.' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Free-form labels (max 10).' },
        subtasks: {
          type: 'array',
          items: { type: 'string' },
          description: 'Checklist items created alongside the todo.',
        },
      },
      required: ['title'],
    },
  },
  run(args, ctx) {
    return ctx.callDaemon('POST', '/api/internal/mcp/todos', {
      runId: ctx.runId,
      title: args.title,
      dueAt: args.dueAt,
      priority: args.priority,
      tags: args.tags,
      subtasks: args.subtasks,
    });
  },
};
