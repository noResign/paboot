import type { McpTool } from '../../../types.js';
import { sessionQuery } from './session.js';

export const memorySaveTool: McpTool = {
  definition: {
    name: 'memory_save',
    description:
      'Directly persist or update a durable memory item (fact, preference, relationship, convention, architecture decision, or gotcha). Takes effect immediately without waiting for background extraction.',
    inputSchema: {
      type: 'object',
      properties: {
        content: {
          type: 'string',
          description: 'Concise standalone memory statement (1-2 sentences, never secrets/keys).',
        },
        category: {
          type: 'string',
          description:
            'Personal: identity | preference | relationship | context. Dev: convention | architecture | gotcha | workflow.',
        },
        topicKey: {
          type: 'string',
          description:
            'Optional stable topic key (e.g. "residence", "reply-style", "db-migration-rule") so updates replace older statements on the same topic.',
        },
        keywords: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional synonyms, entity names, aliases, or module names to aid recall.',
        },
        scope: {
          type: 'string',
          enum: ['workspace', 'user_portable'],
          description:
            'Defaults to "workspace". Use "user_portable" only for cross-workspace personal communication/coding preferences when allowed.',
        },
        sensitivity: {
          type: 'string',
          enum: ['normal', 'private'],
          description:
            'Defaults to "normal". Use "private" for sensitive personal/health/finance details that must never cross workspaces.',
        },
      },
      required: ['content'],
    },
  },
  async run(args, ctx) {
    const content = typeof args.content === 'string' ? args.content.trim() : '';
    if (!content) throw new Error('content is required');
    const params = new URLSearchParams(sessionQuery(ctx));
    return ctx.callDaemon('POST', `/api/internal/memory/save?${params.toString()}`, {
      content,
      ...(typeof args.category === 'string' ? { category: args.category } : {}),
      ...(typeof args.topicKey === 'string' ? { topicKey: args.topicKey } : {}),
      ...(Array.isArray(args.keywords) ? { keywords: args.keywords } : {}),
      ...(typeof args.scope === 'string' ? { scope: args.scope } : {}),
      ...(typeof args.sensitivity === 'string' ? { sensitivity: args.sensitivity } : {}),
    });
  },
};
