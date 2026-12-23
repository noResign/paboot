import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Db, WorkspaceRow } from '../db/db.js';
import type { ProductPermissionMode } from '../permissions/permission-mode.js';
import {
  workspaceContains,
  workspaceContainsAny,
  workspaceRoots,
} from '../workspaces/workspace-service.js';
import {
  getAgent,
  getLeader,
  listAgents,
  listSessionAgents,
  listThreads,
  toAgent,
  toAgentRow,
  toThread,
} from './store.js';
import type {
  Agent,
  AgentThread,
  CreateAgentInput,
  UpdateAgentInput,
} from './types.js';

/**
 * Agent lifecycle: validation, version bumps, and the delete cascade.
 *
 * Two rules drive most of this file:
 *   1. A name is the `@` handle, so it must be unique per workspace and
 *      case-insensitively so (`@Review` and `@review` are one person).
 *   2. Paths are capability, not configuration: an agent's `cwd` and extra dirs
 *      must stay inside its workspace. A path that escapes is refused at write
 *      time rather than silently trimmed, because a silently narrowed path
 *      looks like "the agent cannot see my file" later.
 */

export class AgentValidationError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AgentValidationError';
  }
}

export const MAX_SUMMARY_CHARS = 40;
/** Agents a room can hold, the leader included (03-room.md §A3). */
export const ROOM_MAX_MEMBERS = 8;
export const MIN_HISTORY_RETENTION_DAYS = 1;
export const MAX_HISTORY_RETENTION_DAYS = 365;
/** Default 1:1 direct-bot history retention when omitted on create. */
export const DEFAULT_HISTORY_RETENTION_DAYS = 7;
const MAX_INSTRUCTIONS_CHARS = 20_000;
/** `@all` / `@全体` are routing keywords, so they cannot also be agent names. */
const RESERVED_MENTION_NAMES = new Set(['all', '全体']);

export function isValidHistoryRetentionDays(value: unknown): value is number | null {
  if (value === null) return true;
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MIN_HISTORY_RETENTION_DAYS &&
    value <= MAX_HISTORY_RETENTION_DAYS
  );
}

function normalizeHistoryRetentionDays(value: number | null | undefined): number | null {
  if (value === undefined || value === null) return null;
  if (!isValidHistoryRetentionDays(value)) {
    throw new AgentValidationError(
      'bad_request',
      `historyRetentionDays must be null or an integer between ${MIN_HISTORY_RETENTION_DAYS} and ${MAX_HISTORY_RETENTION_DAYS}`,
    );
  }
  return value;
}

export function isReservedMentionName(name: string): boolean {
  return RESERVED_MENTION_NAMES.has(name.trim().toLowerCase());
}

export function createAgent(
  db: Db,
  workspace: WorkspaceRow,
  input: CreateAgentInput,
): Agent {
  const kind = input.kind;
  const name = normalizeName(input.name);
  if (!name) throw new AgentValidationError('invalid_name', 'name must not be empty');
  if (RESERVED_MENTION_NAMES.has(name.toLowerCase())) {
    throw new AgentValidationError('reserved_name', `"${name}" is reserved for room-wide mentions`);
  }
  if (db.agents.agentNameConflict(workspace.id, name, null, input.panelId ?? null)) {
    throw new AgentValidationError('name_taken', `an agent named "${name}" already exists`);
  }

  const summary = normalizeSummary(input.summary);
  const instructions = normalizeInstructions(input.instructions);
  const paths = normalizePaths(db, workspace, input.cwd, input.extraDirs);
  const wiring = normalizeWiring(kind, input.runtime ?? null, input.peerId ?? null, input.remoteAgentId ?? null);

  if (input.systemRole === 'space_manager') {
    if (kind !== 'builtin') {
      throw new AgentValidationError('invalid_kind', 'space_manager agent must use builtin runtime');
    }
    if (db.agents.getAgentBySystemRole(workspace.id, 'space_manager')) {
      throw new AgentValidationError('system_role_exists', 'workspace already has a space_manager agent');
    }
  }

  const now = Date.now();
  const agent: Agent = {
    id: `ag_${randomUUID()}`,
    workspaceId: workspace.id,
    name,
    summary,
    avatar: input.avatar ?? null,
    kind,
    runtime: wiring.runtime,
    peerId: wiring.peerId,
    remoteAgentId: wiring.remoteAgentId,
    peerAccess: input.peerAccess ?? null,
    panelId: input.panelId ?? null,
    model: input.model ?? null,
    modelParameters: input.modelParameters ?? null,
    instructions,
    cwd: paths.cwd,
    extraDirs: paths.extraDirs,
    readOnly: input.readOnly ?? false,
    permissionCeiling: normalizeCeiling(input.permissionCeiling, kind, input.readOnly ?? false),
    skills: input.skills ?? null,
    budget: input.budget ?? null,
    historyRetentionDays:
      input.historyRetentionDays === undefined
        ? DEFAULT_HISTORY_RETENTION_DAYS
        : normalizeHistoryRetentionDays(input.historyRetentionDays),
    templateBotKey: input.templateBotKey ?? null,
    systemRole: input.systemRole ?? null,
    heavy: input.heavy ?? false,
    enabled: input.enabled ?? true,
    version: 1,
    isImplicit: false,
    createdAt: now,
    updatedAt: now,
  };
  db.agents.insertAgent(toAgentRow(agent));
  return agent;
}

export function updateAgent(db: Db, workspace: WorkspaceRow, id: string, patch: UpdateAgentInput): Agent {
  const current = getAgent(db, id);
  if (!current) throw new AgentValidationError('not_found', `no agent ${id}`);

  let name = current.name;
  if (patch.name !== undefined) {
    name = normalizeName(patch.name);
    if (!name) throw new AgentValidationError('invalid_name', 'name must not be empty');
    if (RESERVED_MENTION_NAMES.has(name.toLowerCase())) {
      throw new AgentValidationError('reserved_name', `"${name}" is reserved for room-wide mentions`);
    }
    if (db.agents.agentNameConflict(workspace.id, name, id, current.panelId)) {
      throw new AgentValidationError('name_taken', `an agent named "${name}" already exists`);
    }
  }

  const paths =
    patch.cwd !== undefined || patch.extraDirs !== undefined
      ? normalizePaths(
          db,
          workspace,
          patch.cwd !== undefined ? patch.cwd : current.cwd,
          patch.extraDirs !== undefined ? patch.extraDirs : current.extraDirs,
        )
      : { cwd: current.cwd, extraDirs: current.extraDirs };

  const prevBackend =
    current.kind === 'builtin' ? 'builtin' : current.kind === 'peer' ? 'peer' : (current.runtime ?? 'claude');
  let nextKind = current.kind;
  let nextRuntime = current.runtime;
  if (patch.kind !== undefined || patch.runtime !== undefined) {
    if (current.kind === 'peer' || patch.kind === 'peer') {
      throw new AgentValidationError('cannot_change_kind', 'remote peer agents cannot change runtime');
    }
    if (current.isImplicit) {
      throw new AgentValidationError('cannot_change_kind', 'implicit agents cannot change runtime');
    }
    if (current.systemRole === 'space_manager') {
      const wantsNonBuiltin =
        (patch.kind !== undefined && patch.kind !== 'builtin') ||
        (patch.runtime !== undefined && patch.runtime !== null && patch.runtime !== 'builtin');
      if (wantsNonBuiltin) {
        throw new AgentValidationError(
          'cannot_change_kind',
          '空间管家固定使用 Builtin 运行时，无法切换引擎',
        );
      }
    }
    if (patch.kind !== undefined) {
      nextKind = patch.kind;
    } else if (patch.runtime === null) {
      nextKind = 'builtin';
    } else {
      nextKind = 'runtime';
    }
    const candidateRuntime =
      nextKind === 'builtin' ? null : (patch.runtime !== undefined ? patch.runtime : current.runtime);
    const wiring = normalizeWiring(nextKind, candidateRuntime, null, null);
    nextRuntime = wiring.runtime;
  }
  const nextBackend =
    nextKind === 'builtin' ? 'builtin' : nextKind === 'peer' ? 'peer' : (nextRuntime ?? 'claude');
  const backendChanged = nextBackend !== prevBackend;

  // An in-flight run holds the current backend's thread id and may write a
  // native session id on completion. Refuse switching runtimes while the agent
  // has queued/running work so an old backend id can never land on the new one.
  if (backendChanged) {
    for (const sessionId of db.agents.listSessionsForAgent(id)) {
      const busy =
        db.turns.listOpenTasks(sessionId).some((task) => task.agent_id === id) ||
        db.runs.listRunningRunsForAgent(sessionId, id).length > 0;
      if (busy) {
        throw new AgentValidationError(
          'run_in_progress',
          'this agent is still working; wait for it to finish before changing its runtime',
        );
      }
    }
  }

  const nextReadOnly = patch.readOnly !== undefined ? patch.readOnly : current.readOnly;
  const next: Agent = {
    ...current,
    name,
    summary: patch.summary !== undefined ? normalizeSummary(patch.summary) : current.summary,
    avatar: patch.avatar !== undefined ? patch.avatar : current.avatar,
    kind: nextKind,
    runtime: nextRuntime,
    model:
      patch.model !== undefined
        ? patch.model
        : backendChanged
          ? null
          : current.model,
    modelParameters:
      patch.modelParameters !== undefined
        ? patch.modelParameters
        : backendChanged
          ? null
          : current.modelParameters,
    peerAccess: patch.peerAccess !== undefined ? patch.peerAccess : current.peerAccess,
    instructions:
      patch.instructions !== undefined ? normalizeInstructions(patch.instructions) : current.instructions,
    cwd: paths.cwd,
    extraDirs: paths.extraDirs,
    readOnly: nextReadOnly,
    permissionCeiling: nextReadOnly
      ? 'readOnly'
      : patch.permissionCeiling !== undefined
        ? normalizeCeiling(patch.permissionCeiling, nextKind, nextReadOnly)
        : current.permissionCeiling,
    skills: patch.skills !== undefined ? patch.skills : current.skills,
    budget: patch.budget !== undefined ? patch.budget : current.budget,
    historyRetentionDays:
      patch.historyRetentionDays !== undefined
        ? normalizeHistoryRetentionDays(patch.historyRetentionDays)
        : current.historyRetentionDays,
    heavy: patch.heavy !== undefined ? patch.heavy : current.heavy,
    enabled: patch.enabled !== undefined ? patch.enabled : current.enabled,
    version: current.version + 1,
    updatedAt: Date.now(),
  };
  db.agents.updateAgentRow(id, toAgentRow(next));

  if (backendChanged) {
    for (const sessionId of db.agents.listSessionsForAgent(id)) {
      const thread = db.agents.getAgentThread(sessionId, id);
      if (thread) db.agents.resetAgentThreadBackend(thread.id, nextBackend);
      db.agents.clearNativeTranscriptByOwner(sessionId, id);
      if (getLeader(db, sessionId)?.id === id) {
        syncSessionRuntime(db, sessionId);
        // Clear leader model selection even if the leader had not opened a thread yet.
        db.sessions.setSessionModelSelection(sessionId, null, null);
      }
    }
  }

  // A cwd change invalidates every existing thread's working directory; the
  // conversation may still be resumable, but it must run where the agent now
  // points. Threads stay open (no native id reset) — only the path moves.
  if (paths.cwd !== current.cwd) {
    const nextCwd = paths.cwd ?? workspace.path;
    for (const sessionId of db.agents.listSessionsForAgent(id)) {
      const thread = db.agents.getAgentThread(sessionId, id);
      if (thread) db.agents.updateAgentThread(thread.id, { cwd: nextCwd });
      if (getLeader(db, sessionId)?.id === id) {
        db.sessions.updateSessionCwd(sessionId, nextCwd);
      }
    }
  }
  return next;
}

/**
 * Remove an agent and everything that referenced it.
 *
 * A leader cannot be removed silently: the room would lose its default speaker
 * with no successor. Callers must hand the room to someone else first.
 */
export function removeAgent(db: Db, id: string): void {
  const agent = getAgent(db, id);
  if (!agent) throw new AgentValidationError('not_found', `no agent ${id}`);
  if (agent.systemRole === 'space_manager') {
    throw new AgentValidationError(
      'system_agent_protected',
      '空间管家为内置 Bot，无法删除；不需要时可将其停用',
    );
  }

  const sessions = db.agents.listSessionsForAgent(id);
  for (const sessionId of sessions) {
    if (getLeader(db, sessionId)?.id === id) {
      throw new AgentValidationError(
        'leader_required',
        'this agent is a room leader; hand the room to another agent before removing it',
      );
    }
  }

  for (const sessionId of sessions) {
    // Cancel first, then drop the membership: a running task holds the thread,
    // and deleting rows under it would leave telemetry pointing at nothing.
    for (const thread of listThreads(db, sessionId).filter((item) => item.agentId === id)) {
      db.agents.updateAgentThread(thread.id, { status: 'broken' });
    }
    db.agents.deleteSessionAgent(sessionId, id);
  }
  // Threads outlive the agent on purpose: history stays readable, and the
  // status flip above is what stops it from ever speaking again.
  db.agents.deleteAgentRow(id);
}

/**
 * Make `agent` the room's leader.
 *
 * Used when a session is created for a specific assistant (direct chat). Unlike
 * `addToSession`, this may replace the implicit leader that `createSession`
 * seeds. A peer is allowed here even though it can never be *adopted* into an
 * empty room later: a 1:1 session with a remote assistant is the intended
 * shape, and leader-only summons are disabled when the leader is remote.
 */
export function adoptLeader(
  db: Db,
  session: { id: string; workspaceId: string | null },
  agent: Agent,
): void {
  const now = Date.now();
  for (const row of db.agents.listSessionAgents(session.id)) {
    if (row.role !== 'leader' || row.agent_id === agent.id) continue;
    const previous = getAgent(db, row.agent_id);
    // The implicit agent is a stand-in for "no assistant chosen"; once a real
    // one is chosen it should not linger as a read-only extra member.
    if (previous?.isImplicit) {
      db.agents.deleteSessionAgent(session.id, row.agent_id);
      db.agents.deleteAgentThreads(session.id, row.agent_id);
    } else {
      db.agents.upsertSessionAgent({ ...row, role: 'member' });
    }
  }
  const existing = db.agents.listSessionAgents(session.id).find((row) => row.agent_id === agent.id);
  db.agents.upsertSessionAgent({
    session_id: session.id,
    agent_id: agent.id,
    role: 'leader',
    added_by: existing?.added_by ?? null,
    joined_at: existing?.joined_at ?? now,
  });
  syncSessionRuntime(db, session.id);
}

/** Agents in a session, leader first. */
export function sessionRoster(db: Db, sessionId: string): { agent: Agent; role: 'leader' | 'member' }[] {
  return listSessionAgents(db, sessionId);
}

/**
 * Attach an agent to a room without a leader (the first member becomes leader).
 * Re-adding an existing member is a no-op so clients can be optimistic.
 */
export function addToSession(db: Db, session: { id: string; workspaceId: string | null }, agentId: string): void {
  const agent = getAgent(db, agentId);
  if (!agent) throw new AgentValidationError('not_found', `no agent ${agentId}`);
  if (session.workspaceId && agent.workspaceId !== session.workspaceId) {
    throw new AgentValidationError('cross_workspace', 'the agent belongs to another workspace');
  }
  const existing = db.agents.listSessionAgents(session.id);
  if (existing.some((row) => row.agent_id === agentId)) return;
  if (existing.length === 0 && agent.kind === 'peer') {
    // A remote agent cannot be the room's default speaker: every fallback run
    // would become a cross-machine call without the user asking for one.
    throw new AgentValidationError(
      'peer_cannot_be_leader',
      'a remote agent cannot lead a room; connect to that daemon directly',
    );
  }
  // Re-adding an existing member returns above, so a retry never trips the cap.
  assertRoomHasSpace(db, session.id);
  db.agents.upsertSessionAgent({
    session_id: session.id,
    agent_id: agentId,
    role: existing.length === 0 ? 'leader' : 'member',
    added_by: null,
    joined_at: Date.now(),
  });
}

/**
 * The thread an agent runs in for a session, created on first use.
 *
 * Backend and cwd come from the agent, not the session: two agents in one room
 * may run different runtimes from different directories, and the thread is what
 * remembers that. `modelSnapshot`/`agentVersion` record what the conversation
 * was opened under so later edits are visible as drift rather than silence.
 */
export function ensureThread(
  db: Db,
  session: { id: string },
  agent: Agent,
  workspace: WorkspaceRow,
): AgentThread {
  const backend = agent.kind === 'builtin' ? 'builtin' : agent.kind === 'peer' ? 'peer' : (agent.runtime ?? 'claude');
  const cwd = agent.cwd ?? workspace.path;
  const row = db.agents.ensureAgentThread({
    id: `th_${session.id}_${agent.id}`,
    sessionId: session.id,
    agentId: agent.id,
    backend,
    cwd,
    modelSnapshot: agent.model,
    agentVersion: agent.version,
    now: Date.now(),
  });
  return toThread(row);
}

/**
 * Point a session's single-agent record at an agent's runtime.
 *
 * `sessions.runtime` is read by clients that predate agents, so it mirrors the
 * leader's backend; keeping it in sync here means the old read path stays
 * correct without any client change.
 */
export function syncSessionRuntime(db: Db, sessionId: string): void {
  const leader = getLeader(db, sessionId);
  if (!leader) return;
  const backend = leader.kind === 'builtin' ? 'builtin' : leader.kind === 'peer' ? 'peer' : leader.runtime;
  if (backend) db.sessions.setSessionRuntime(sessionId, backend);
}

function normalizeName(raw: string | undefined): string {
  return (raw ?? '').trim().replace(/\s+/g, ' ');
}

function normalizeSummary(raw: string | undefined): string {
  const text = (raw ?? '').trim();
  if (text.length <= MAX_SUMMARY_CHARS) return text;
  throw new AgentValidationError(
    'summary_too_long',
    `summary must be at most ${MAX_SUMMARY_CHARS} characters`,
  );
}

function normalizeInstructions(raw: string | undefined): string {
  const text = raw ?? '';
  if (text.length <= MAX_INSTRUCTIONS_CHARS) return text;
  throw new AgentValidationError(
    'instructions_too_long',
    `instructions must be at most ${MAX_INSTRUCTIONS_CHARS} characters`,
  );
}

function normalizeCeiling(
  value: ProductPermissionMode | undefined,
  kind: Agent['kind'],
  readOnly: boolean,
): ProductPermissionMode {
  // A peer agent runs elsewhere; its ceiling is the contract's, not ours.
  // A read-only agent is unconditionally clamped to `readOnly`.
  if (kind === 'peer' || readOnly) return 'readOnly';
  return value ?? 'bypass';
}

/**
 * When a workspace extra directory is removed, reset any Bot whose `cwd` lived
 * inside that directory back to `null` (workspace primary dir) and strip
 * affected `extraDirs` so no Bot keeps a dangling root.
 */
export function pruneAgentPathsAfterDirRemoved(
  db: Db,
  workspace: WorkspaceRow,
  removedDir: string,
): void {
  const remainingRoots = workspaceRoots(db, workspace);
  for (const agent of listAgents(db, workspace.id)) {
    const cwdAffected =
      agent.cwd !== null &&
      workspaceContains(removedDir, agent.cwd) &&
      !workspaceContainsAny(remainingRoots, agent.cwd);
    const nextExtraDirs = agent.extraDirs.filter(
      (dir) => !workspaceContains(removedDir, dir) || workspaceContainsAny(remainingRoots, dir),
    );
    if (!cwdAffected && nextExtraDirs.length === agent.extraDirs.length) continue;
    updateAgent(db, workspace, agent.id, {
      ...(cwdAffected ? { cwd: null } : {}),
      ...(nextExtraDirs.length !== agent.extraDirs.length ? { extraDirs: nextExtraDirs } : {}),
    });
  }
}

/**
 * Validate and normalize the agent's directories.
 *
 * `cwd === null` means "the workspace primary dir", which is what the run uses
 * at execution time. Both `cwd` and `extraDirs` may live inside the workspace
 * primary directory OR any granted extra directory (`workspace_dirs`), so
 * multi-repo workspaces can bind specialized Bots directly to their target repo.
 */
function normalizePaths(
  db: Db,
  workspace: WorkspaceRow,
  cwd: string | null | undefined,
  extraDirs: string[] | null | undefined,
): { cwd: string | null; extraDirs: string[] } {
  const roots = workspaceRoots(db, workspace);
  let resolvedCwd: string | null = null;
  if (cwd) {
    const absolute = path.resolve(workspace.path, cwd);
    if (!workspaceContainsAny(roots, absolute)) {
      throw new AgentValidationError('cwd_outside_workspace', 'cwd must stay inside the workspace');
    }
    resolvedCwd = absolute === workspace.path ? null : absolute;
  }

  const dirs: string[] = [];
  for (const entry of extraDirs ?? []) {
    const absolute = path.resolve(workspace.path, entry);
    if (!workspaceContainsAny(roots, absolute)) {
      throw new AgentValidationError(
        'extra_dir_outside_workspace',
        `extra dir must stay inside the workspace: ${entry}`,
      );
    }
    if (!dirs.includes(absolute) && absolute !== (resolvedCwd ?? workspace.path)) dirs.push(absolute);
  }
  return { cwd: resolvedCwd, extraDirs: dirs };
}

function normalizeWiring(
  kind: Agent['kind'],
  runtime: string | null,
  peerId: string | null,
  remoteAgentId: string | null,
): { runtime: string | null; peerId: string | null; remoteAgentId: string | null } {
  if (kind === 'runtime') {
    if (!runtime) throw new AgentValidationError('runtime_required', 'kind=runtime needs a runtime id');
    return { runtime, peerId: null, remoteAgentId: null };
  }
  if (kind === 'peer') {
    if (!peerId || !remoteAgentId) {
      throw new AgentValidationError('peer_required', 'kind=peer needs peerId and remoteAgentId');
    }
    return { runtime: null, peerId, remoteAgentId };
  }
  // builtin runs in-process; any runtime id would be a lie.
  return { runtime: null, peerId: null, remoteAgentId: null };
}

/**
 * Room capacity (03-room.md §A3): a room holds at most `ROOM_MAX_MEMBERS`
 * agents, the leader included.
 *
 * A plain constant rather than a DB constraint so raising it never needs a
 * migration. Checked in `addToSession` — the one place membership is written —
 * because that also covers the `@name` admission path, where a single request
 * could otherwise grow the roster past the cap without any explicit "add".
 */
export function assertRoomHasSpace(db: Db, sessionId: string): void {
  const used = db.agents.listSessionAgents(sessionId).length;
  if (used >= ROOM_MAX_MEMBERS) {
    throw new AgentValidationError(
      'room_full',
      `a room holds at most ${ROOM_MAX_MEMBERS} agents; remove one before adding another`,
    );
  }
}

export { getAgent, listAgents, listThreads, toAgent, toThread };
