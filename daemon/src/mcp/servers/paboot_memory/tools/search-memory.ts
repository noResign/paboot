import type { McpTool } from '../../../types.js';
import { sessionQuery } from './session.js';

export const searchMemoryTool: McpTool = {
  definition: {
    name: 'search_memory',
    description:
      'Search long-term memory items, past session episodes (with handoffs), and knowledge documents for the current workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keywords, entity names, or a short question.' },
        category: {
          type: 'string',
          description:
            'Optional category filter: identity | preference | relationship | context | convention | architecture | gotcha | workflow.',
        },
        limit: { type: 'number', description: 'Maximum hits (default 20).' },
        files: {
          type: 'string',
          description: 'Comma-separated file paths; restricts results to session episodes touching them.',
        },
      },
      required: ['query'],
    },
  },
  async run(args, ctx) {
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    if (!query) throw new Error('query is required');
    const params = new URLSearchParams(sessionQuery(ctx));
    params.set('q', query);
    if (typeof args.category === 'string' && args.category.trim()) {
      params.set('category', args.category.trim());
    }
    if (typeof args.limit === 'number') params.set('limit', String(args.limit));
    if (typeof args.files === 'string' && args.files.trim()) params.set('files', args.files.trim());
    return ctx.callDaemon('GET', `/api/internal/memory/search?${params.toString()}`);
  },
};
