import type { McpTool } from '../../../types.js';
import { sessionQuery } from './session.js';

export const sessionOverviewUpdateTool: McpTool = {
  definition: {
    name: 'session_overview_update',
    description:
      'Maintain the concise bullet list in this session\'s top-right overview panel. Supports atomic batch operations: add, update, merge (combine 2+ AI items into one), and remove. Keep items short (<=160 chars, one sentence each) and prefer merging/updating over unbounded appending. Never modify, merge, or remove user-authored items (source="user").',
    inputSchema: {
      type: 'object',
      properties: {
        operations: {
          type: 'array',
          description: 'Ordered batch of overview edits executed atomically.',
          items: {
            type: 'object',
            properties: {
              op: {
                type: 'string',
                enum: ['add', 'update', 'merge', 'remove'],
                description:
                  'add: append one item; update: rewrite an AI item by id; merge: combine 2+ AI item ids into one; remove: delete an obsolete AI item by id.',
              },
              id: {
                type: 'string',
                description: 'Required for update and remove.',
              },
              ids: {
                type: 'array',
                items: { type: 'string' },
                description: 'Required for merge (at least 2 existing AI item ids).',
              },
              content: {
                type: 'string',
                description: 'One concise sentence (<=160 chars). Required for add, update, and merge.',
              },
            },
            required: ['op'],
          },
        },
      },
      required: ['operations'],
    },
  },
  async run(args, ctx) {
    if (!Array.isArray(args.operations) || args.operations.length === 0) {
      throw new Error('operations must be a non-empty array');
    }
    const params = new URLSearchParams(sessionQuery(ctx));
    return ctx.callDaemon('POST', `/api/internal/session-overview/update?${params.toString()}`, {
      operations: args.operations,
    });
  },
};
