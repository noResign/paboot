import { useEffect, useState } from 'react';
import { api } from '../../ipc/client';
import { subscribePanelUpdates } from '../../store/sessionBus';
import type { PanelDto } from '../../../../shared/contract';

/** The cabinet meeting bound to a room, if any. */
export function useSessionPanel(sessionId: string | null): {
  panel: PanelDto | null;
  setPanel(panel: PanelDto | null): void;
} {
  const [panel, setPanel] = useState<PanelDto | null>(null);

  useEffect(() => {
    let live = true;
    // Drop the previous room's panel immediately; otherwise a switched-to chat
    // renders the old meeting bar (and disables its composer) until the fetch.
    setPanel(null);
    if (!sessionId) {
      return undefined;
    }
    const load = async (): Promise<void> => {
      const res = await api.sessionPanel(sessionId);
      if (!live) return;
      setPanel(res.ok ? res.data.panel : null);
    };
    void load();
    // The hint carries a summary; rounds/participants need the detail endpoint,
    // so use it as a trigger instead of painting a partial panel.
    const unsubscribe = subscribePanelUpdates((changed) => {
      if (live && changed === sessionId) void load();
    });
    const timer = setInterval(() => void load(), 10_000);
    return () => {
      live = false;
      unsubscribe();
      clearInterval(timer);
    };
  }, [sessionId]);

  return { panel, setPanel };
}
