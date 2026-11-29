#!/usr/bin/env node
/**
 * Stdio MCP server exposed to every agent runtime as `paboot_todos`.
 *
 * Manages the user's single global todo list. The agent never supplies a
 * workspace id: the daemon resolves the calling run's workspace and stamps it
 * as the todo's origin, and tags the item `source=ai`.
 */
import { serveStdioMcp } from '../../stdio-server.js';
import { TOOLS } from './tools/index.js';

/** Server-level MCP guidance, without touching the agent's own system prompt. */
const SERVER_INSTRUCTIONS =
  "Use paboot_todos to manage the user's global todo list (add/update/complete/delete items and their subtasks). Todos are one shared list across all workspaces; each item records which workspace it came from.";

serveStdioMcp({
  name: 'paboot_todos',
  instructions: SERVER_INSTRUCTIONS,
  tools: TOOLS,
});
