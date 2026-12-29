import { CORE_SCHEMA_SQL } from './tables/core.js';
import { WORKSPACES_SCHEMA_SQL } from './tables/workspaces.js';
import { RUNTIME_SCHEMA_SQL } from './tables/runtime.js';
import { TASKS_SCHEMA_SQL } from './tables/tasks.js';
import { AGENTS_SCHEMA_SQL } from './tables/agents.js';
import { PEERS_SCHEMA_SQL } from './tables/peers.js';
import { SESSION_OVERVIEW_SCHEMA_SQL } from './tables/session-overview.js';

/**
 * Baseline CREATE TABLE / INDEX / TRIGGER statements for the daemon database.
 * Idempotent (`IF NOT EXISTS`), executed by migration v1.
 */
export const BASE_SCHEMA_SQL = [
  CORE_SCHEMA_SQL,
  WORKSPACES_SCHEMA_SQL,
  RUNTIME_SCHEMA_SQL,
  TASKS_SCHEMA_SQL,
  AGENTS_SCHEMA_SQL,
  PEERS_SCHEMA_SQL,
  SESSION_OVERVIEW_SCHEMA_SQL,
].join('\n');
