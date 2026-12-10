#!/usr/bin/env node
/**
 * Stdio MCP server for cabinet meetings and plan implementation sessions.
 *
 * The agent can persist/resolve the session's plan. The daemon resolves the
 * session and workspace from `PABOOT_RUN_ID`; the agent never supplies either.
 */
import { serveStdioMcp } from '../../stdio-server.js';
import { TOOLS } from './tools/index.js';

/** Server-level MCP guidance, without touching the agent's own system prompt. */
const SERVER_INSTRUCTIONS =
  'Use paboot_plans only for the plan bound to this session. In a cabinet meeting, call save_plan when the meeting converges; call it again only to revise that same draft. In an implementation session, call update_plan_task as each stage is finished. Do not use it for ordinary notes.';

serveStdioMcp({
  name: 'paboot_plans',
  instructions: SERVER_INSTRUCTIONS,
  tools: TOOLS,
});
