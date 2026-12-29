/**
 * Transport-level contract types. These are the shapes that leave the daemon
 * over HTTP/SSE (and, later, to the Android/iOS client). They intentionally
 * mirror the "contracts" layer of the reference project so a future client
 * package can import them without pulling in Node/Express types.
 *
 * The contract is split by domain under `types/api/`; this file re-exports
 * every domain module with type-only exports so existing `types/api.js`
 * imports keep working unchanged.
 *
 * `NormalizedEvent` is the canonical runtime event stream: every runtime
 * adapter is translated into this union by its stream parser, so the transport
 * never needs to know runtime-specific wire formats.
 *
 * Stream invariant: every `tool_use` is followed by a matching `tool_result`
 * before the run's terminal `status`. A run can end while a tool is still in
 * flight (cancel, crash, idle timeout), in which case the engine synthesizes
 * the missing result with `interrupted: true` — clients can therefore treat a
 * `tool_use` without a result as "still running" and nothing else.
 */

export type * from './api/agents.js';
export type * from './api/common.js';
export type * from './api/events.js';
export type * from './api/files.js';
export type * from './api/health.js';
export type * from './api/knowledge.js';
export type * from './api/mcp.js';
export type * from './api/memory.js';
export type * from './api/panels.js';
export type * from './api/permissions.js';
export type * from './api/providers.js';
export type * from './api/quick-prompts.js';
export type * from './api/runs.js';
export type * from './api/runtimes.js';
export type * from './api/scheduled-tasks.js';
export type * from './api/session-overview.js';
export type * from './api/sessions.js';
export type * from './api/skills.js';
export type * from './api/spaces.js';
export type * from './api/todos.js';
