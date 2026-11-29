import type { McpTool } from '../../../types.js';

export const listTodosTool: McpTool = {
  definition: {
    name: 'list_todos',
    description:
      "List todos from the user's global todo list. Defaults to open items across all workspaces; filter by status, tag, priority, source, or origin workspace.",
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['open', 'done', 'all'], description: 'Defaults to open.' },
        tag: { type: 'string', description: 'Only todos carrying this tag.' },
        priority: { type: 'string', enum: ['none', 'low', 'medium', 'high'] },
        source: { type: 'string', enum: ['user', 'ai'], description: 'Who created the todo.' },
        workspaceId: { type: 'string', description: 'Only todos whose origin is this workspace.' },
      },
    },
  },
  run(args, ctx) {
    const params = new URLSearchParams({ runId: ctx.runId });
    for (const key of ['status', 'tag', 'priority', 'source', 'workspaceId'] as const) {
      const value = args[key];
      if (typeof value === 'string' && value) params.set(key, value);
    }
    return ctx.callDaemon('GET', `/api/internal/mcp/todos?${params.toString()}`);
  },
};
