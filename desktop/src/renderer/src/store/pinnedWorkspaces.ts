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
const ORDER_PREFIX = 'paboot.workspaceOrder.';

export function readWorkspaceOrder(identity: string | null): string[] {
  if (!identity) return [];
  try {
    const raw = localStorage.getItem(ORDER_PREFIX + identity);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const ids = parsed.filter((item): item is string => typeof item === 'string' && item.length > 0);
    return [...new Set(ids)];
  } catch {
    return [];
  }
}

export function writeWorkspaceOrder(identity: string | null, ids: readonly string[]): void {
  if (!identity) return;
  try {
    const deduped = [...new Set(ids.filter((id) => id.length > 0))];
    if (deduped.length === 0) {
      localStorage.removeItem(ORDER_PREFIX + identity);
    } else {
      localStorage.setItem(ORDER_PREFIX + identity, JSON.stringify(deduped));
    }
  } catch {
    // Storage disabled/full: the in-memory preference still applies for this session.
  }
}

/** Order workspaces according to a saved id list; unlisted workspaces stay at the end in original order. */
export function applyWorkspaceOrder(
  workspaces: readonly WorkspaceDto[],
  order: readonly string[],
): WorkspaceDto[] {
  if (order.length === 0 || workspaces.length <= 1) return [...workspaces];
  const rank = new Map(order.map((id, index) => [id, index] as const));
  return [...workspaces].sort((a, b) => {
    const ra = rank.get(a.id);
    const rb = rank.get(b.id);
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;
    return 0;
  });
}

/**
 * Move `sourceId` immediately before or after `targetId` in the persisted
 * workspace order while keeping all other known workspace ids intact.
 */
export function reorderWorkspaceOrder(
  currentVisibleIds: readonly string[],
  savedOrder: readonly string[],
  sourceId: string,
  targetId: string,
  position: 'before' | 'after',
): string[] {
  const merged = [...new Set([...savedOrder, ...currentVisibleIds])];
  if (!sourceId || !targetId || sourceId === targetId) return merged;
  if (!merged.includes(sourceId) || !merged.includes(targetId)) return merged;
  const withoutSource = merged.filter((id) => id !== sourceId);
  const targetIndex = withoutSource.indexOf(targetId);
  if (targetIndex < 0) return merged;
  const insertAt = position === 'before' ? targetIndex : targetIndex + 1;
  withoutSource.splice(insertAt, 0, sourceId);
  return withoutSource;
}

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
  order: readonly string[] = [],
): ResolvedBarWorkspaces {
  const orderedWorkspaces = applyWorkspaceOrder(allWorkspaces, order);
  const ephemeralIds = new Set<string>();
  const activeFromList = orderedWorkspaces.find((ws) => ws.id === activeId) ?? null;
  const activeWorkspace = activeFromList ?? (fallbackWorkspace?.id === activeId ? fallbackWorkspace : null);

  if (pinnedIds === null) {
    const bar =
      activeWorkspace && !activeFromList
        ? [activeWorkspace, ...orderedWorkspaces]
        : [...orderedWorkspaces];
    if (activeWorkspace && !activeFromList) ephemeralIds.add(activeWorkspace.id);
    return { barWorkspaces: bar, ephemeralIds };
  }

  const pinnedSet = new Set(pinnedIds);
  const bar = orderedWorkspaces.filter((ws) => pinnedSet.has(ws.id));

  if (activeWorkspace && !bar.some((ws) => ws.id === activeWorkspace.id)) {
    bar.push(activeWorkspace);
    ephemeralIds.add(activeWorkspace.id);
  } else if (bar.length === 0 && orderedWorkspaces.length > 0) {
    // Never leave the topbar completely empty when workspaces exist.
    bar.push(orderedWorkspaces[0]!);
    ephemeralIds.add(orderedWorkspaces[0]!.id);
  }

  return { barWorkspaces: bar, ephemeralIds };
}
