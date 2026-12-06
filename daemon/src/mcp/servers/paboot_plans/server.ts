#!/usr/bin/env node
/**
 * Stdio MCP server exposed only to cabinet meetings.
 *
 * The agent can persist the final implementation plan. The daemon resolves the
 * session and workspace from `PABOOT_RUN_ID`; the agent never supplies either.
 */
import { serveStdioMcp } from '../../stdio-server.js';
import { TOOLS } from './tools/index.js';

/** Server-level MCP guidance, without touching the agent's own system prompt. */
const SERVER_INSTRUCTIONS =
  'Use paboot_plans only for the cabinet plan. Call save_plan when the meeting converges; call it again in the same meeting only to revise that same plan (draft plans only). Do not use it for ordinary notes.';

serveStdioMcp({
  name: 'paboot_plans',
  instructions: SERVER_INSTRUCTIONS,
  tools: TOOLS,
});
