import type { McpTool } from '../../../types.js';

export const savePlanTool: McpTool = {
  definition: {
    name: 'save_plan',
    description:
      'Persist the final implementation plan into this workspace knowledge base. Call once when the cabinet meeting converges; calling it again in the same meeting revises that same plan file (it must still be a draft). The daemon scopes it to the current run/session/workspace. Provide a complete markdown plan: recommended route, alternatives and tradeoffs, phased steps with acceptance, risks and rollback, tests, and cross-client impact.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Plan title, at most 200 characters.' },
        body: {
          type: 'string',
          description: 'Complete plan body as markdown, at most 80000 characters.',
        },
        summary: { type: 'string', description: 'Optional one-line summary.' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Optional tags.' },
      },
      required: ['title', 'body'],
    },
  },
  run(args, ctx) {
    return ctx.callDaemon('POST', '/api/internal/mcp/save-plan', {
      runId: ctx.runId,
      title: args.title,
      body: args.body,
      summary: args.summary,
      tags: args.tags,
    });
  },
};
