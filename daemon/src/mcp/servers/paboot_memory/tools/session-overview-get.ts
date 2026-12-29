import type { McpTool } from '../../../types.js';
import { sessionQuery } from './session.js';

export const sessionOverviewGetTool: McpTool = {
  definition: {
    name: 'session_overview_get',
    description:
      'Read the current session overview list (concise bullet items shown in the top-right overview panel of this session). Returns each item id, source ("user" or "ai"), and content.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  async run(_args, ctx) {
    const params = new URLSearchParams(sessionQuery(ctx));
    return ctx.callDaemon('GET', `/api/internal/session-overview?${params.toString()}`);
  },
};
