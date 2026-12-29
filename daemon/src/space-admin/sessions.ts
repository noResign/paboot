import type { AppContext } from '../app/context.js';
import { listSessionAgents } from '../agents/index.js';
import { destroySession } from '../runs/session-destroy.js';
import { getActiveRun } from '../runtimes/active-runs.js';
import { SPACE_MANAGER_ROLE } from './ensure.js';
import { SpaceAdminError, requireWorkspace, resolveWorkspaceBot } from './shared.js';

function clipText(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(0, maxChars - 14))}…（已截断，共 ${trimmed.length} 字）`;
}

function makeSnippet(content: string, query: string, maxChars = 280): string {
  const flat = content.replace(/\s+/g, ' ').trim();
  if (flat.length <= maxChars) return flat;
  const idx = flat.toLowerCase().indexOf(query.toLowerCase());
  if (idx < 0) return `${flat.slice(0, maxChars)}…`;
  const half = Math.floor((maxChars - query.length) / 2);
  const start = Math.max(0, idx - half);
  const end = Math.min(flat.length, start + maxChars);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < flat.length ? '…' : '';
  return `${prefix}${flat.slice(start, end)}${suffix}`;
}

const MAX_SEARCH_QUERY_CHARS = 200;

export function listWorkspaceSessions(
  ctx: AppContext,
  workspaceId: string,
  options: {
    currentSessionId?: string;
    includeCurrent?: boolean;
    agentId?: string;
    limit?: number;
    offset?: number;
  } = {},
) {
  requireWorkspace(ctx, workspaceId);
  const limit = Math.max(1, Math.min(50, options.limit ?? 20));
  const offset = Math.max(0, options.offset ?? 0);
  const resolvedAgentId = options.agentId
    ? resolveWorkspaceBot(ctx, workspaceId, options.agentId).id
    : undefined;
  const { total, sessions: page } = ctx.db.sessions.listWorkspaceSessionsPage(workspaceId, {
    excludeSessionId: !options.includeCurrent ? options.currentSessionId : undefined,
    agentId: resolvedAgentId,
    limit,
    offset,
  });
  const pageIds = page.map((s) => s.id);
  const msgCounts = ctx.db.messages.countMessagesBySessionIds(pageIds);
  const membersBySession = ctx.db.agents.listSessionAgentMembersBySessionIds(pageIds);
  const overviewBySession = ctx.db.sessionOverview.listItemsBySessionIds(pageIds);
  const items = page.map((s) => {
    const overviewRows = overviewBySession.get(s.id) ?? [];
    return {
      id: s.id,
      title: s.title || '(未命名会话)',
      purpose: s.purpose ?? null,
      directAgentId: s.direct_agent_id ?? null,
      planId: s.plan_id ?? null,
      permissionMode: s.permission_mode,
      cwd: s.cwd,
      messageCount: msgCounts.get(s.id) ?? 0,
      members: membersBySession.get(s.id) ?? [],
      overview: overviewRows.slice(0, 6).map((row) => clipText(row.content, 160)),
      overviewTotal: overviewRows.length,
      createdAt: s.created_at,
      lastActiveAt: s.last_active_at,
    };
  });
  return { total, offset, limit, sessions: items };
}

export function searchWorkspaceSessions(
  ctx: AppContext,
  workspaceId: string,
  options: {
    query: string;
    currentSessionId?: string;
    includeCurrent?: boolean;
    beforeId?: number;
    titleBeforeLastActiveAt?: number;
    titleBeforeId?: string;
    limit?: number;
    maxScanRows?: number;
  },
) {
  requireWorkspace(ctx, workspaceId);
  const query = options.query.trim();
  if (!query) throw new SpaceAdminError('query is required', 'bad_request');
  if (query.length > MAX_SEARCH_QUERY_CHARS) {
    throw new SpaceAdminError(`query must be at most ${MAX_SEARCH_QUERY_CHARS} characters`, 'bad_request');
  }
  const limit = Math.max(1, Math.min(30, options.limit ?? 15));
  const excludeSessionId = options.includeCurrent ? undefined : options.currentSessionId;
  const hasTitleCursor =
    options.titleBeforeLastActiveAt !== undefined || options.titleBeforeId !== undefined;
  if (
    (options.titleBeforeLastActiveAt === undefined) !== (options.titleBeforeId === undefined)
  ) {
    throw new SpaceAdminError(
      'titleBeforeLastActiveAt and titleBeforeId must be provided together',
      'bad_request',
    );
  }
  const hasMessageCursor = options.beforeId !== undefined;
  // Independent cursors: the first page searches both sides; a continuation
  // cursor only re-queries the side it belongs to (so passing the message
  // cursor never re-emits the first page's title matches and vice versa).
  const isInitialPage = !hasTitleCursor && !hasMessageCursor;

  // Title matches use a bounded SQL query with a stable title cursor and are
  // capped so combined title+message items per page stay within `limit`.
  const titleBudget = isInitialPage || hasTitleCursor
    ? limit <= 1
      ? 1
      : Math.max(1, Math.min(5, Math.floor(limit / 3)))
    : 0;
  const titleSearch =
    titleBudget > 0
      ? ctx.db.sessions.searchWorkspaceSessionTitles(workspaceId, query, {
          excludeSessionId,
          limit: titleBudget,
          beforeLastActiveAt: hasTitleCursor ? options.titleBeforeLastActiveAt : undefined,
          beforeId: hasTitleCursor ? options.titleBeforeId : undefined,
        })
      : { sessions: [], hasMore: false, nextTitleCursor: null };
  const titleMatches = titleSearch.sessions.map((s) => ({
    sessionId: s.id,
    sessionTitle: s.title || '(未命名会话)',
    matchType: 'title' as const,
    sender: null as string | null,
    createdAt: s.last_active_at,
    snippet: s.title || '',
  }));

  const runMessageSearch = isInitialPage || hasMessageCursor;
  const messageLimit = Math.max(0, limit - titleMatches.length);
  let searched: ReturnType<typeof ctx.db.messages.searchWorkspaceMessages>;
  if (!runMessageSearch) {
    searched = { matches: [], hasMore: false, nextBeforeId: null, scannedWindow: 0 };
  } else if (messageLimit > 0) {
    searched = ctx.db.messages.searchWorkspaceMessages(workspaceId, query, {
      excludeSessionId,
      beforeId: options.beforeId,
      limit: messageLimit,
      maxScanRows: options.maxScanRows,
    });
  } else {
    // Even when title hits fill `limit` (e.g. limit=1), probe 1 message so we
    // never falsely claim `hasMore: false` when message matches still exist.
    const probe = ctx.db.messages.searchWorkspaceMessages(workspaceId, query, {
      excludeSessionId,
      beforeId: options.beforeId,
      limit: 1,
      maxScanRows: options.maxScanRows,
    });
    const probeHasMessages = probe.matches.length > 0 || probe.hasMore;
    const probeCursor = probe.matches[0] ? probe.matches[0].messageId + 1 : probe.nextBeforeId;
    searched = {
      matches: [],
      hasMore: probeHasMessages,
      nextBeforeId: probeHasMessages ? probeCursor : null,
      scannedWindow: probe.scannedWindow,
    };
  }

  const agentNames = ctx.db.agents.getAgentNamesByIds(
    searched.matches.map((row) => row.agentId).filter((id): id is string => Boolean(id)),
  );
  const messageMatches = searched.matches.map((row) => ({
    sessionId: row.sessionId,
    sessionTitle: row.sessionTitle || '(未命名会话)',
    matchType: 'message' as const,
    messageId: row.messageId,
    sender:
      row.role === 'user'
        ? '用户'
        : row.agentId
          ? (agentNames.get(row.agentId) ?? 'Bot')
          : 'Bot',
    createdAt: row.createdAt,
    snippet: makeSnippet(row.content, query),
  }));

  return {
    query,
    limit,
    scannedWindow: searched.scannedWindow,
    titleHasMore: titleSearch.hasMore,
    titleMatches,
    nextTitleCursor: titleSearch.nextTitleCursor,
    messageHasMore: searched.hasMore,
    messageMatches,
    nextBeforeId: searched.nextBeforeId,
    hasMore: titleSearch.hasMore || searched.hasMore,
  };
}

export function readWorkspaceSession(
  ctx: AppContext,
  workspaceId: string,
  sessionId: string,
  options: {
    afterId?: number;
    beforeId?: number;
    limit?: number;
    order?: 'asc' | 'desc';
    maxCharsPerMessage?: number;
  } = {},
) {
  requireWorkspace(ctx, workspaceId);
  const session = ctx.db.sessions.getSession(sessionId);
  if (
    !session ||
    session.workspace_id !== workspaceId ||
    session.kind !== 'chat' ||
    session.purpose === 'peer'
  ) {
    throw new SpaceAdminError(`session not found in this workspace: ${sessionId}`, 'session_not_found');
  }
  const maxChars = Math.max(200, Math.min(8_000, options.maxCharsPerMessage ?? 2_000));
  const page = ctx.db.messages.listSessionMessagesPage(sessionId, {
    afterId: options.afterId,
    beforeId: options.beforeId,
    limit: options.limit ?? 30,
    order: options.order ?? 'desc',
  });
  const ordered = options.order === 'asc' ? page.messages : [...page.messages].reverse();
  const agentNames = ctx.db.agents.getAgentNamesByIds(
    ordered.map((m) => m.agent_id).filter((id): id is string => Boolean(id)),
  );
  const members = listSessionAgents(ctx.db, sessionId).map((m) => ({
    id: m.agent.id,
    name: m.agent.name,
    role: m.role,
  }));
  return {
    session: {
      id: session.id,
      title: session.title || '(未命名会话)',
      purpose: session.purpose ?? null,
      directAgentId: session.direct_agent_id ?? null,
      cwd: session.cwd,
      permissionMode: session.permission_mode,
      createdAt: session.created_at,
      lastActiveAt: session.last_active_at,
      members,
    },
    totalMessages: page.total,
    returnedCount: ordered.length,
    messages: ordered.map((m) => ({
      id: m.id,
      seq: m.committed_seq,
      role: m.role,
      sender: m.role === 'user' ? '用户' : (m.agent_id ? (agentNames.get(m.agent_id) ?? 'Bot') : 'Bot'),
      createdAt: m.created_at,
      content: clipText(m.content, maxChars),
    })),
  };
}

export async function deleteWorkspaceSession(
  ctx: AppContext,
  workspaceId: string,
  currentSessionId: string,
  targetSessionId: string,
): Promise<{ deleted: true; sessionId: string; title: string | null }> {
  requireWorkspace(ctx, workspaceId);
  if (targetSessionId === currentSessionId) {
    throw new SpaceAdminError('不能删除当前正在对话的会话', 'cannot_delete_current_session');
  }
  const session = ctx.db.sessions.getSession(targetSessionId);
  if (
    !session ||
    session.workspace_id !== workspaceId ||
    session.kind !== 'chat' ||
    session.purpose === 'peer'
  ) {
    throw new SpaceAdminError(`session not found in this workspace: ${targetSessionId}`, 'session_not_found');
  }
  await destroySession(ctx, targetSessionId, 'deleted by space manager');
  return { deleted: true, sessionId: targetSessionId, title: session.title };
}

export function cancelWorkspaceSession(
  ctx: AppContext,
  workspaceId: string,
  currentSessionId: string,
  targetSessionId: string,
): { cancelled: boolean; cancelledCount: number; sessionId: string; title: string } {
  requireWorkspace(ctx, workspaceId);
  const id = targetSessionId.trim();
  if (!id) throw new SpaceAdminError('sessionId is required', 'bad_request');
  if (id === currentSessionId) {
    throw new SpaceAdminError('不能取消当前正在对话的会话', 'cannot_cancel_current_session');
  }
  const session = ctx.db.sessions.getSession(id);
  if (
    !session ||
    session.workspace_id !== workspaceId ||
    session.kind !== 'chat' ||
    session.purpose === 'peer'
  ) {
    throw new SpaceAdminError(`session not found in this workspace: ${id}`, 'session_not_found');
  }
  const managerRow = ctx.db.agents.getAgentBySystemRole(workspaceId, SPACE_MANAGER_ROLE);
  if (managerRow && session.direct_agent_id === managerRow.id) {
    throw new SpaceAdminError('不能取消空间管家自身的会话', 'recursion_blocked');
  }

  const now = Date.now();
  const touchedTurns = new Set<string>();
  let cancelledCount = 0;
  for (const task of ctx.db.turns.listOpenTasks(session.id)) {
    touchedTurns.add(task.turn_id);
    if (task.status === 'queued' && !task.run_id) {
      ctx.db.turns.updateTask(task.id, {
        status: 'cancelled',
        endedAt: now,
        error: 'cancelled by space manager',
      });
      cancelledCount += 1;
    }
  }
  for (const run of ctx.db.runs.listRunningRuns()) {
    if (run.session_id !== session.id) continue;
    const active = getActiveRun(run.id);
    if (active) {
      active.cancel('cancelled by space manager');
      ctx.permissions.clearRun(run.id);
      cancelledCount += 1;
    }
  }
  for (const turnId of touchedTurns) {
    ctx.db.turns.finishTurnIfSettled(turnId, now);
  }
  ctx.db.misc.audit(
    'space_admin_cancel_session',
    JSON.stringify({ sessionId: session.id, cancelledCount }),
  );
  return {
    cancelled: cancelledCount > 0,
    cancelledCount,
    sessionId: session.id,
    title: session.title || '(未命名会话)',
  };
}
