#!/usr/bin/env node
/**
 * Memory v2 MCP tools for the current run/session. Scope is resolved server-side
 * by the daemon from `PABOOT_RUN_ID`; tools execute directly without blocking
 * approval modals (guarded by workspace switch, read-only ceiling and peer taint).
 */
import { serveStdioMcp } from '../../stdio-server.js';
import { TOOLS } from './tools/index.js';

serveStdioMcp({
  name: 'paboot_memory',
  instructions:
    'Use paboot_memory to search long-term memories, inspect session episodes & handoffs, or directly save/forget durable memories.',
  tools: TOOLS,
});
