import { describe, expect, it } from 'vitest';
import {
  failedKey,
  mergeNeedsInputKey,
  mergeWorkspaceNeedsInputKey,
  needsInputKey,
  parseNeedsInput,
} from './selectors';
import { emptyChat, emptyPermissions } from './types';
import type { ChatSessionState } from './types';

function chat(sessionId: string | null, pending: number): ChatSessionState {
  const base = emptyChat('k', 'c');
  return {
    ...base,
    sessionId,
    permissions: {
      ...emptyPermissions(),
      active:
        pending > 0
          ? { permissionId: 'p', runId: 'r', toolName: 'Bash', toolInput: {}, status: 'pending' }
          : null,
      queue: Array.from({ length: Math.max(0, pending - 1) }, (_, i) => ({
        permissionId: `q${i}`,
        runId: 'r',
        toolName: 'Bash',
        toolInput: {},
        status: 'pending' as const,
      })),
    },
  };
}

describe('needsInputKey', () => {
  it('is a stable primitive so the shell does not re-render per token', () => {
    const byKey = { a: chat('s2', 1), b: chat('s1', 2) };
    expect(needsInputKey(byKey)).toBe('s1:2,s2:1');
    expect(needsInputKey(byKey)).toBe(needsInputKey({ b: chat('s1', 2), a: chat('s2', 1) }));
  });

  it('ignores sessions with nothing pending', () => {
    expect(needsInputKey({ a: chat('s1', 0), b: chat(null, 3) })).toBe('');
  });
});

describe('parseNeedsInput', () => {
  it('round-trips the key', () => {
    const parsed = parseNeedsInput('s1:2,s2:1');
    expect(parsed.get('s1')).toBe(2);
    expect(parsed.get('s2')).toBe(1);
    expect(parsed.size).toBe(2);
  });

  it('handles an empty key', () => {
    expect(parseNeedsInput('').size).toBe(0);
  });
});

describe('failedKey', () => {
  it('sorts so the value is stable', () => {
    expect(failedKey(['b', 'a'])).toBe('a,b');
  });
});

describe('mergeNeedsInputKey', () => {
  it('includes never-opened sessions from the daemon list', () => {
    const child = { id: 's-child', waitingPermissionCount: 2 };
    expect(mergeNeedsInputKey('', [child])).toBe('s-child:2');
  });

  it('takes the max count for a session present in both sources (no double counting)', () => {
    expect(
      mergeNeedsInputKey('s1:1', [{ id: 's1', waitingPermissionCount: 3 }]),
    ).toBe('s1:3');
    expect(
      mergeNeedsInputKey('s1:2', [{ id: 's1', waitingPermissionCount: 1 }]),
    ).toBe('s1:2');
    expect(
      mergeNeedsInputKey('s1:2', [{ id: 's1', waitingPermissionCount: 2 }]),
    ).toBe('s1:2');
  });

  it('keeps chat-only sessions and ignores zero/absent server counts', () => {
    const sessions = [
      { id: 's2', waitingPermissionCount: 0 },
      { id: 's3' },
      { id: 's4', waitingPermissionCount: 1 },
    ];
    expect(mergeNeedsInputKey('s1:2', sessions)).toBe('s1:2,s4:1');
  });

  it('produces a stable, sorted primitive', () => {
    const key = mergeNeedsInputKey('b:1', [{ id: 'a', waitingPermissionCount: 1 }]);
    expect(key).toBe('a:1,b:1');
    expect(mergeNeedsInputKey(key, [{ id: 'a', waitingPermissionCount: 1 }])).toBe(key);
  });
});

describe('mergeWorkspaceNeedsInputKey', () => {
  it('marks the current workspace waiting when any listed session has a server count', () => {
    expect(
      mergeWorkspaceNeedsInputKey('', 'ws-1', [{ id: 's1', waitingPermissionCount: 1 }]),
    ).toBe('ws-1');
  });

  it('does not mark the workspace when no session is waiting and keeps chat-store workspaces', () => {
    expect(
      mergeWorkspaceNeedsInputKey('ws-2', 'ws-1', [{ id: 's1', waitingPermissionCount: 0 }]),
    ).toBe('ws-2');
    expect(mergeWorkspaceNeedsInputKey('', null, [{ id: 's1', waitingPermissionCount: 2 }])).toBe('');
  });
});
