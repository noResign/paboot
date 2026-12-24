import { describe, expect, it } from 'vitest';
import type { WorkspaceDto } from '../../../shared/contract';
import {
  applyWorkspaceOrder,
  isWorkspacePinned,
  reorderWorkspaceOrder,
  resolveBarWorkspaces,
  togglePinnedWorkspace,
} from './pinnedWorkspaces';

function ws(id: string, name = id): WorkspaceDto {
  return {
    id,
    name,
    path: `/repo/${id}`,
    dirs: [],
    shortcutDirs: [],
    isBuiltin: false,
    isDefault: false,
    enabled: true,
    sessionCount: 0,
    createdAt: 0,
    lastUsedAt: 0,
  };
}

describe('pinnedWorkspaces', () => {
  const list = [ws('life', '个人空间'), ws('a', 'Alpha'), ws('b', 'Beta'), ws('c', 'Gamma')];
  const ids = list.map((item) => item.id);

  it('shows every workspace by default when pinnedIds is null', () => {
    const { barWorkspaces, ephemeralIds } = resolveBarWorkspaces(list, null, 'a');
    expect(barWorkspaces.map((w) => w.id)).toEqual(['life', 'a', 'b', 'c']);
    expect(ephemeralIds.size).toBe(0);
    expect(isWorkspacePinned(null, 'b')).toBe(true);
  });

  it('unpinning from default hides only the clicked workspace', () => {
    const next = togglePinnedWorkspace(ids, null, 'c');
    expect(next).toEqual(['life', 'a', 'b']);
    expect(isWorkspacePinned(next, 'c')).toBe(false);
    expect(isWorkspacePinned(next, 'a')).toBe(true);
  });

  it('normalizes back to null once every visible workspace is pinned again', () => {
    const afterUnpin = togglePinnedWorkspace(ids, null, 'c');
    expect(afterUnpin).toEqual(['life', 'a', 'b']);
    const afterRepin = togglePinnedWorkspace(ids, afterUnpin, 'c');
    expect(afterRepin).toBeNull();
  });

  it('shows an active unpinned workspace temporarily at the end of the strip', () => {
    const { barWorkspaces, ephemeralIds } = resolveBarWorkspaces(list, ['life', 'a'], 'c');
    expect(barWorkspaces.map((w) => w.id)).toEqual(['life', 'a', 'c']);
    expect([...ephemeralIds]).toEqual(['c']);

    // Switching back to a pinned workspace collapses the temporary tab.
    const back = resolveBarWorkspaces(list, ['life', 'a'], 'a');
    expect(back.barWorkspaces.map((w) => w.id)).toEqual(['life', 'a']);
    expect(back.ephemeralIds.size).toBe(0);
  });

  it('keeps at least one tab visible when all pinned workspaces are gone and activeId is empty', () => {
    const { barWorkspaces, ephemeralIds } = resolveBarWorkspaces(list, ['deleted-id'], '');
    expect(barWorkspaces.map((w) => w.id)).toEqual(['life']);
    expect([...ephemeralIds]).toEqual(['life']);
  });

  it('applies persisted drag order to both all-visible and pinned workspace tabs and appends new workspaces', () => {
    const ordered = applyWorkspaceOrder(list, ['c', 'a']);
    expect(ordered.map((w) => w.id)).toEqual(['c', 'a', 'life', 'b']);

    const reorderedBefore = reorderWorkspaceOrder(ids, [], 'c', 'life', 'before');
    expect(reorderedBefore).toEqual(['c', 'life', 'a', 'b']);

    const reorderedAfter = reorderWorkspaceOrder(ids, reorderedBefore, 'life', 'b', 'after');
    expect(reorderedAfter).toEqual(['c', 'a', 'b', 'life']);

    const { barWorkspaces: allBar } = resolveBarWorkspaces(list, null, 'a', null, reorderedAfter);
    expect(allBar.map((w) => w.id)).toEqual(['c', 'a', 'b', 'life']);

    const { barWorkspaces: pinnedBar } = resolveBarWorkspaces(list, ['life', 'c', 'a'], 'a', null, reorderedAfter);
    expect(pinnedBar.map((w) => w.id)).toEqual(['c', 'a', 'life']);
  });
});
