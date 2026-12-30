import {
  AgentValidationError,
  getAgent,
  removeAgent,
  type Agent,
} from '../agents/index.js';
import type { AppContext } from '../app/context.js';
import { removeExposure } from '../peer/index.js';
import {
  cleanupNativeSessions,
  collectAgentNativeSessions,
  type OwnedNativeSession,
} from './native-session-cleanup.js';
import { destroySession } from './session-destroy.js';

/**
 * Shared full deletion lifecycle for an agent profile, used by both
 * `DELETE /api/agent-profiles/:id` and the built-in space manager's
 * `space_delete_bot` tool so neither path can diverge or leak state.
 *
 * Ordering guarantees:
 * 1. Reject implicit agents and built-in system roles (`space_manager`) BEFORE
 *    touching any 1:1 direct sessions.
 * 2. Refuse if the Bot still leads or is actively running in any non-direct room.
 * 3. Tear down the Bot's own 1:1 direct-bot session(s), then re-check room
 *    leader / active-run invariants against concurrent joins or dispatches.
 * 4. Remove the agent row, drop any peer exposure, and schedule background
 *    native-session cleanup for discarded group-room threads.
 */
export async function deleteAgentProfile(ctx: AppContext, id: string): Promise<Agent> {
  const existing = getAgent(ctx.db, id);
  if (!existing) {
    throw new AgentValidationError('not_found', `no agent ${id}`);
  }
  if (existing.isImplicit) {
    throw new AgentValidationError('invalid_agent', 'implicit runtime agent cannot be deleted');
  }
  if (existing.systemRole === 'space_manager') {
    throw new AgentValidationError(
      'system_agent_protected',
      '空间管家为内置 Bot，无法删除；不需要时可将其停用',
    );
  }

  const boundSessions = ctx.db.agents.listSessionsForAgent(id);
  const directSessionIdSet = new Set<string>(
    ctx.db.sessions
      .listDirectBotSessions()
      .filter((session) => session.direct_agent_id === id)
      .map((session) => session.id),
  );
  const memberSessions: string[] = [];
  for (const sessionId of boundSessions) {
    const session = ctx.db.sessions.getSession(sessionId);
    const isLeader = ctx.db.agents.getSessionLeader(sessionId)?.agent_id === id;
    if (session?.direct_agent_id === id) {
      directSessionIdSet.add(sessionId);
      continue;
    }
    if (isLeader) {
      throw new AgentValidationError(
        'leader_required',
        'this agent is a room leader; hand the room to another agent before removing it',
      );
    }
    const busy =
      ctx.db.turns.listOpenTasks(sessionId).some((task) => task.agent_id === id) ||
      ctx.db.runs.listRunningRunsForAgent(sessionId, id).length > 0;
    if (busy) {
      throw new AgentValidationError(
        'run_in_progress',
        'this agent is still working in a room; wait for it to finish before deleting',
      );
    }
    memberSessions.push(sessionId);
  }

  const discardedMemberSessions: OwnedNativeSession[] = [];
  for (const sessionId of memberSessions) {
    discardedMemberSessions.push(...collectAgentNativeSessions(ctx, sessionId, id));
  }

  for (const sessionId of directSessionIdSet) {
    await destroySession(ctx, sessionId, 'bot deleted');
  }

  // Re-check leader and busy constraints after awaiting async session teardown
  // so a concurrent room join/handoff or turn dispatch cannot be clobbered.
  for (const sessionId of ctx.db.agents.listSessionsForAgent(id)) {
    const session = ctx.db.sessions.getSession(sessionId);
    if (session?.direct_agent_id === id) continue;
    if (ctx.db.agents.getSessionLeader(sessionId)?.agent_id === id) {
      throw new AgentValidationError(
        'leader_required',
        'this agent is a room leader; hand the room to another agent before removing it',
      );
    }
    const busy =
      ctx.db.turns.listOpenTasks(sessionId).some((task) => task.agent_id === id) ||
      ctx.db.runs.listRunningRunsForAgent(sessionId, id).length > 0;
    if (busy) {
      throw new AgentValidationError(
        'run_in_progress',
        'this agent is still working in a room; wait for it to finish before deleting',
      );
    }
  }

  removeAgent(ctx.db, id);
  removeExposure(ctx.db, id);
  // Release Bot-attributed memories back to workspace-wide scope so they
  // naturally follow the existing decay / GC lifecycle without data loss.
  ctx.memory?.items.releaseAgentItems(id);
  void cleanupNativeSessions(ctx, discardedMemberSessions);
  return existing;
}
