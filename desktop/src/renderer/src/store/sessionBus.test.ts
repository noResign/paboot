import { describe, expect, it, vi } from 'vitest';
import {
  publishMembersChanged,
  publishOpenSession,
  publishPanelUpdate,
  publishWorkspaceBotsChanged,
  subscribeMembersChanged,
  subscribeOpenSession,
  subscribePanelUpdates,
  subscribeWorkspaceBotsChanged,
} from './sessionBus';
import type { PanelSummaryDto } from '../../../shared/contract';

function panel(): PanelSummaryDto {
  return {
    id: 'panel_1',
    sessionId: 's1',
    title: '会议',
    idea: '想法',
    status: 'debating',
    phase: 'diverge',
    round: 1,
    maxRounds: 2,
    planDocId: null,
    error: null,
    createdAt: 0,
    updatedAt: 0,
  };
}

describe('sessionBus', () => {
  it('forwards panel updates and unsubscribes', () => {
    const listener = vi.fn();
    const off = subscribePanelUpdates(listener);
    publishPanelUpdate('s1', panel());
    expect(listener).toHaveBeenCalledWith('s1', expect.objectContaining({ id: 'panel_1' }));
    off();
    publishPanelUpdate('s1', panel());
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('forwards membership changes', () => {
    const listener = vi.fn();
    const off = subscribeMembersChanged(listener);
    publishMembersChanged('s2');
    expect(listener).toHaveBeenCalledWith('s2');
    off();
  });

  it('forwards open-session navigation requests and unsubscribes', () => {
    const listener = vi.fn();
    const off = subscribeOpenSession(listener);
    publishOpenSession('child-1');
    expect(listener).toHaveBeenCalledWith('child-1');
    off();
    publishOpenSession('child-2');
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('forwards workspace-bots refresh signals and unsubscribes', () => {
    const listener = vi.fn();
    const off = subscribeWorkspaceBotsChanged(listener);
    publishWorkspaceBotsChanged('ws-1');
    expect(listener).toHaveBeenCalledWith('ws-1');
    off();
    publishWorkspaceBotsChanged('ws-2');
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
