import type { SessionDto } from '../../../../shared/contract';
import type { ChatSessionState } from './types';

/**
 * The rail's "waiting on me" bucket needs to know which *sessions* have a
 * pending approval. Deriving it inside the chat store and handing zustand a
 * stable primitive (a comma-joined id string) keeps the whole shell from
 * re-rendering on every streamed token, which is what returning a fresh `Set`
 * from a selector would do.
 */
export function needsInputKey(byKey: Record<string, ChatSessionState>): string {
  const parts: string[] = [];
  for (const chat of Object.values(byKey)) {
    if (!chat.sessionId) continue;
    const count = (chat.permissions.active ? 1 : 0) + chat.permissions.queue.length;
    if (count > 0) parts.push(`${chat.sessionId}:${count}`);
  }
  return parts.sort().join(',');
}

/** `id:count` pairs → id → how many approvals are waiting in that session. */
export function parseNeedsInput(key: string): Map<string, number> {
  const result = new Map<string, number>();
  if (!key) return result;
  for (const part of key.split(',')) {
    const index = part.lastIndexOf(':');
    if (index <= 0) continue;
    const count = Number.parseInt(part.slice(index + 1), 10);
    if (Number.isFinite(count) && count > 0) result.set(part.slice(0, index), count);
  }
  return result;
}

/**
 * Workspaces that currently have at least one session blocked on a permission
 * approval. Returned as a stable comma-joined string so `AppShell` only
 * re-renders when the waiting workspace set actually changes.
 */
export function workspaceNeedsInputKey(byKey: Record<string, ChatSessionState>): string {
  const ids = new Set<string>();
  for (const chat of Object.values(byKey)) {
    if (!chat.workspaceId) continue;
    const count = (chat.permissions.active ? 1 : 0) + chat.permissions.queue.length;
    if (count > 0) ids.add(chat.workspaceId);
  }
  return [...ids].sort().join(',');
}

/**
 * Sessions this client has personally seen fail. Deliberately client-side: the
 * daemon's session list carries no failure flag, so a session that failed on
 * another device will not appear here (same rule as the mobile client).
 */
export function failedKey(failedIds: readonly string[]): string {
  return [...failedIds].sort().join(',');
}

/**
 * Merge this client's live chat-store permission state with the daemon's
 * per-session `waitingPermissionCount` (which covers sessions this client has
 * never opened, e.g. delegated child sessions). Counts for the same session are
 * combined with `max`, never summed, so an open session is not double-counted.
 */
export function mergeNeedsInputKey(
  chatNeedsInputKey: string,
  sessions: readonly Pick<SessionDto, 'id' | 'waitingPermissionCount'>[],
): string {
  const counts = parseNeedsInput(chatNeedsInputKey);
  for (const session of sessions) {
    const serverCount = session.waitingPermissionCount ?? 0;
    if (serverCount <= 0) continue;
    const current = counts.get(session.id) ?? 0;
    if (serverCount > current) counts.set(session.id, serverCount);
  }
  return [...counts.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([id, count]) => `${id}:${count}`)
    .join(',');
}

/**
 * Workspace ids waiting on the user: the chat-store result plus the current
 * workspace whenever any listed session reports a server-side pending approval.
 */
export function mergeWorkspaceNeedsInputKey(
  chatWorkspaceNeedsInputKey: string,
  workspaceId: string | null,
  sessions: readonly Pick<SessionDto, 'id' | 'waitingPermissionCount'>[],
): string {
  const ids = new Set(chatWorkspaceNeedsInputKey ? chatWorkspaceNeedsInputKey.split(',') : []);
  if (workspaceId && sessions.some((session) => (session.waitingPermissionCount ?? 0) > 0)) {
    ids.add(workspaceId);
  }
  return [...ids].filter(Boolean).sort().join(',');
}
