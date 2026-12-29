import type { PanelSummaryDto, SessionOverviewItemDto } from '../../../shared/contract';

/**
 * In-renderer fan-out for session hints that the chat store receives.
 *
 * The chat store owns the single session stream; components that need the same
 * hint (the meeting strip, the roster) subscribe here instead of opening a
 * second stream or polling.
 */
type PanelListener = (sessionId: string, panel: PanelSummaryDto) => void;
const panelListeners = new Set<PanelListener>();

export function publishPanelUpdate(sessionId: string, panel: PanelSummaryDto): void {
  for (const listener of panelListeners) {
    try {
      listener(sessionId, panel);
    } catch {
      // A broken subscriber must not break the chat store.
    }
  }
}

export function subscribePanelUpdates(listener: PanelListener): () => void {
  panelListeners.add(listener);
  return () => panelListeners.delete(listener);
}

type MembersListener = (sessionId: string) => void;
const membersListeners = new Set<MembersListener>();

export function publishMembersChanged(sessionId: string): void {
  for (const listener of membersListeners) {
    try {
      listener(sessionId);
    } catch {
      // Same isolation as above.
    }
  }
}

export function subscribeMembersChanged(listener: MembersListener): () => void {
  membersListeners.add(listener);
  return () => membersListeners.delete(listener);
}

type OpenSessionListener = (sessionId: string) => void;
const openSessionListeners = new Set<OpenSessionListener>();

export function publishOpenSession(sessionId: string): void {
  for (const listener of openSessionListeners) {
    try {
      listener(sessionId);
    } catch {
      // Same isolation as above.
    }
  }
}

export function subscribeOpenSession(listener: OpenSessionListener): () => void {
  openSessionListeners.add(listener);
  return () => openSessionListeners.delete(listener);
}

type WorkspaceBotsListener = (workspaceId: string) => void;
const workspaceBotsListeners = new Set<WorkspaceBotsListener>();

export function publishWorkspaceBotsChanged(workspaceId: string): void {
  for (const listener of workspaceBotsListeners) {
    try {
      listener(workspaceId);
    } catch {
      // Same isolation as above.
    }
  }
}

export function subscribeWorkspaceBotsChanged(listener: WorkspaceBotsListener): () => void {
  workspaceBotsListeners.add(listener);
  return () => workspaceBotsListeners.delete(listener);
}

type OverviewListener = (sessionId: string, items: SessionOverviewItemDto[]) => void;
const overviewListeners = new Set<OverviewListener>();

export function publishOverviewUpdated(
  sessionId: string,
  items: SessionOverviewItemDto[],
): void {
  for (const listener of overviewListeners) {
    try {
      listener(sessionId, items);
    } catch {
      // Same isolation as above.
    }
  }
}

export function subscribeOverviewUpdated(listener: OverviewListener): () => void {
  overviewListeners.add(listener);
  return () => overviewListeners.delete(listener);
}
