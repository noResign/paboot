import { describe, expect, it } from 'vitest';
import {
  resolveScopedChoice,
  resolveWorkspaceSwitchTarget,
  workspaceViewKey,
  type WorkspaceViewSnapshot,
} from './workspaceViewState';

describe('workspaceViewState', () => {
  it('resolves connection-scoped choices only while connectionId matches', () => {
    const choice = { connectionId: 'host-a', value: 'sess-from-a' as string | null };
    expect(resolveScopedChoice(choice, 'host-a', null)).toBe('sess-from-a');
    expect(resolveScopedChoice(choice, 'host-b', null)).toBeNull();
    expect(resolveScopedChoice(choice, null, null)).toBeNull();
  });

  it('scopes view keys by connection and workspace', () => {
    expect(workspaceViewKey('c1', 'w1')).toBe('c1::w1');
    expect(workspaceViewKey('c2', 'w1')).toBe('c2::w1');
    expect(workspaceViewKey(null, 'w1')).toBeNull();
    expect(workspaceViewKey('c1', '')).toBeNull();
  });

  it('falls back to chat + lastSession restore on first visit', () => {
    expect(resolveWorkspaceSwitchTarget(undefined)).toEqual({
      page: 'chat',
      overviewOpen: false,
      selectedId: null,
      skipLastSessionRestore: false,
      openSessionId: null,
    });
  });

  it('restores the exact chat session when returning to a chat conversation', () => {
    const saved: WorkspaceViewSnapshot = {
      page: 'chat',
      overviewOpen: false,
      selectedId: 'sess-42',
      settingsSection: 'connection',
    };
    expect(resolveWorkspaceSwitchTarget(saved)).toEqual({
      page: 'chat',
      overviewOpen: false,
      selectedId: 'sess-42',
      skipLastSessionRestore: true,
      openSessionId: 'sess-42',
    });
  });

  it('restores workspace overview without letting lastSession override it', () => {
    const saved: WorkspaceViewSnapshot = {
      page: 'chat',
      overviewOpen: true,
      selectedId: 'sess-42',
      settingsSection: 'connection',
    };
    expect(resolveWorkspaceSwitchTarget(saved)).toEqual({
      page: 'chat',
      overviewOpen: true,
      selectedId: null,
      skipLastSessionRestore: true,
      openSessionId: null,
    });
  });

  it('restores non-chat pages (tasks, todos, cabinet, space modules, settings)', () => {
    const tasks: WorkspaceViewSnapshot = {
      page: 'tasks',
      overviewOpen: false,
      selectedId: 'sess-1',
      settingsSection: 'connection',
    };
    expect(resolveWorkspaceSwitchTarget(tasks)).toEqual({
      page: 'tasks',
      overviewOpen: false,
      selectedId: 'sess-1',
      settingsSection: undefined,
      skipLastSessionRestore: true,
      openSessionId: null,
    });

    const settings: WorkspaceViewSnapshot = {
      page: 'settings',
      overviewOpen: false,
      selectedId: null,
      settingsSection: 'agents',
    };
    expect(resolveWorkspaceSwitchTarget(settings)).toEqual({
      page: 'settings',
      overviewOpen: false,
      selectedId: null,
      settingsSection: 'agents',
      skipLastSessionRestore: true,
      openSessionId: null,
    });
  });
});
