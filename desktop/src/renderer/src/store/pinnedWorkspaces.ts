import type { WorkspaceDto } from '../../../shared/contract';

/**
 * Per-device set of workspaces pinned to the topbar tab strip, keyed by daemon
 * identity (`serverId ?? connectionId`).
 *
 * `null` means "not customized yet" → show every enabled workspace. Once the
 * user toggles any pin, only pinned workspaces stay permanently in the strip,
 * while an active unpinned workspace appears temporarily at the end.
 */
const PREFIX = 'paboot.pinnedWorkspaces.';

export function readPinnedWorkspaces(identity: string | null): string[] | null {
  if (!identity) return null;
  try {
    const raw = localStorage.getItem(PREFIX + identity);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const ids = parsed.filter((item): item is string => typeof item === 'string' && item.length > 0);
    return [...new Set(ids)];
  } catch {
    return null;
  }
}

export function writePinnedWorkspaces(
  identity: string | null,
  ids: readonly string[] | null,
): void {
  if (!identity) return;
  try {
    if (ids === null) {
      localStorage.removeItem(PREFIX + identity);
    } else {
      localStorage.setItem(PREFIX + identity, JSON.stringify([...new Set(ids)]));
    }
  } catch {
    // Storage disabled/full: the in-memory preference still applies for this session.
  }
}

export function isWorkspacePinned(
  pinnedIds: readonly string[] | null,
  workspaceId: string,
): boolean {
  return pinnedIds === null ? true : pinnedIds.includes(workspaceId);
}

/**
 * Toggle one workspace's pinned state.
 *
 * - From default (`null` = all shown), unpinning one workspace hides only that
 *   workspace rather than collapsing the whole strip.
 * - When every visible workspace ends up pinned again, normalize back to `null`
 *   so newly created workspaces appear automatically.
 */
export function togglePinnedWorkspace(
  visibleIds: readonly string[],
  currentPinned: readonly string[] | null,
  targetId: string,
): string[] | null {
  const validSet = new Set(visibleIds);
  const base =
    currentPinned === null
      ? [...visibleIds]
      : currentPinned.filter((id) => validSet.has(id));
  const exists = base.includes(targetId);
  const next = exists ? base.filter((id) => id !== targetId) : [...base, targetId];
  if (visibleIds.length > 0 && visibleIds.every((id) => next.includes(id))) {
    return null;
  }
  return next;
}

export interface ResolvedBarWorkspaces {
  barWorkspaces: WorkspaceDto[];
  /** Workspaces shown only because they are currently active (not pinned). */
  ephemeralIds: Set<string>;
}

export function resolveBarWorkspaces(
  allWorkspaces: readonly WorkspaceDto[],
  pinnedIds: readonly string[] | null,
  activeId: string,
  fallbackWorkspace: WorkspaceDto | null = null,
): ResolvedBarWorkspaces {
  const ephemeralIds = new Set<string>();
  const activeFromList = allWorkspaces.find((ws) => ws.id === activeId) ?? null;
  const activeWorkspace = activeFromList ?? (fallbackWorkspace?.id === activeId ? fallbackWorkspace : null);

  if (pinnedIds === null) {
    const bar =
      activeWorkspace && !activeFromList
        ? [activeWorkspace, ...allWorkspaces]
        : [...allWorkspaces];
    if (activeWorkspace && !activeFromList) ephemeralIds.add(activeWorkspace.id);
    return { barWorkspaces: bar, ephemeralIds };
  }

  const pinnedSet = new Set(pinnedIds);
  const bar = allWorkspaces.filter((ws) => pinnedSet.has(ws.id));

  if (activeWorkspace && !bar.some((ws) => ws.id === activeWorkspace.id)) {
    bar.push(activeWorkspace);
    ephemeralIds.add(activeWorkspace.id);
  } else if (bar.length === 0 && allWorkspaces.length > 0) {
    // Never leave the topbar completely empty when workspaces exist.
    bar.push(allWorkspaces[0]!);
    ephemeralIds.add(allWorkspaces[0]!.id);
  }

  return { barWorkspaces: bar, ephemeralIds };
}
