// Transport contract types: runs.
// Re-exported through `types/api.ts`; keep existing imports on that path.

import type { SseFrame } from './events.js';

export interface RunDto {
  id: string;
  sessionId: string;
  workspaceId: string | null;
  runtime: string;
  model: string | null;
  modelParameters: Record<string, string> | null;
  status: string;
  prompt: string;
  /** Image attachments admitted with this run (ids; fetch bytes by id). */
  attachmentIds: string[];
  startedAt: number;
  endedAt: number | null;
  exitCode: number | null;
  error: string | null;
  /** Set when the run was triggered by a scheduled task. */
  taskId?: string | null;
  /** How the run was started; older daemons omit it. */
  trigger?: 'user' | 'scheduled' | 'run_now' | 'peer';
  /** Permission mode actually used for this run (bypass for scheduled runs). */
  permissionMode?: string | null;
  /** The agent that produced this run; omitted by pre-agent daemons. */
  agentId?: string | null;
  /**
   * Timeline position of this run's committed answer (null while running or
   * when it produced no visible text). Clients use it to rebuild a room in the
   * same completion order the live reducer showed.
   */
  answerCommittedSeq?: number | null;
  /**
   * The turn this run belongs to, when it was a room task.
   *
   * Several runs share one turn (one per answering agent); clients use this to
   * draw the user's question once instead of once per answer.
   */
  turnId?: string | null;
  /** Command tasks: aggregated stdout/stderr (tail-capped) for the detail view. */
  output?: string | null;
}

/** `POST /api/runs/events/batch` — one-shot replay of multiple runs in one round trip. */
export interface BatchRunEventsRequest {
  runIds: string[];
}

export interface BatchRunEventsResponse {
  eventsByRunId: Record<string, SseFrame[]>;
}

/** ---- deploy ---- */

export type DeployChannel = 'alpha' | 'prod';

export type DeployTarget = 'auto' | 'daemon' | 'android' | 'desktop' | 'all';

export type DeployJobStatus = 'queued' | 'running' | 'succeeded' | 'failed';

export interface DeployJobDto {
  id: string;
  channel: DeployChannel;
  target: DeployTarget;
  status: DeployJobStatus;
  /** systemd transient unit name, e.g. paboot-deploy-... */
  unit: string;
  /** server-side log file path */
  logPath: string;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  exitCode: number | null;
  error: string | null;
}

export interface DeployRequest {
  channel: DeployChannel | 'test';
  target?: DeployTarget;
}
