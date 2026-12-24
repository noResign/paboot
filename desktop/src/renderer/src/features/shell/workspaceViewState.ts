import type { ShellPage } from './moduleRegistry';
import type { SettingsSection } from '../settings/SettingsPage';

/**
 * Per-workspace UI view snapshot remembered in memory across workspace tab
 * switches so switching away and coming back restores the exact page (chat
 * session, workspace overview, tasks/todos/cabinet, space module, or settings).
 */
export interface WorkspaceViewSnapshot {
  page: ShellPage;
  overviewOpen: boolean;
  selectedId: string | null;
  settingsSection: SettingsSection;
}

export function workspaceViewKey(
  connectionId: string | null,
  workspaceId: string | null,
): string | null {
  if (!connectionId || !workspaceId) return null;
  return `${connectionId}::${workspaceId}`;
}

export interface ConnectionScopedChoice<T> {
  connectionId: string | null;
  value: T;
}

/**
 * Resolve a host-scoped UI selection during render so switching hosts never
 * leaves one commit holding the previous host's workspace or session id.
 */
export function resolveScopedChoice<T>(
  choice: ConnectionScopedChoice<T>,
  connectionId: string | null,
  fallback: T,
): T {
  return choice.connectionId === connectionId ? choice.value : fallback;
}

export interface WorkspaceSwitchResolution {
  page: ShellPage;
  overviewOpen: boolean;
  selectedId: string | null;
  settingsSection?: SettingsSection;
  /** True when the caller should skip `lastSession` auto-restore for this visit. */
  skipLastSessionRestore: boolean;
  /** Session id to open immediately when restoring a chat conversation. */
  openSessionId: string | null;
}

/**
 * Decide what the target workspace should display upon switching to it.
 *
 * - If this workspace has a saved view snapshot from earlier in the run,
 *   restore that exact page (including overview, non-chat pages, or the open
 *   session).
 * - Otherwise (first visit to this workspace), land on `chat` and let the
 *   persisted `lastSession` restore effect pick up where the user last left off.
 */
export function resolveWorkspaceSwitchTarget(
  saved: WorkspaceViewSnapshot | undefined,
): WorkspaceSwitchResolution {
  if (!saved) {
    return {
      page: 'chat',
      overviewOpen: false,
      selectedId: null,
      skipLastSessionRestore: false,
      openSessionId: null,
    };
  }
  if (saved.page === 'chat') {
    if (saved.overviewOpen) {
      return {
        page: 'chat',
        overviewOpen: true,
        selectedId: null,
        skipLastSessionRestore: true,
        openSessionId: null,
      };
    }
    return {
      page: 'chat',
      overviewOpen: false,
      selectedId: saved.selectedId,
      skipLastSessionRestore: saved.selectedId !== null,
      openSessionId: saved.selectedId,
    };
  }
  return {
    page: saved.page,
    overviewOpen: false,
    selectedId: saved.selectedId,
    settingsSection: saved.page === 'settings' ? saved.settingsSection : undefined,
    skipLastSessionRestore: true,
    openSessionId: null,
  };
}
