import { useEffect, useState } from 'react';
import { api } from '../../ipc/client';
import type { PanelDto } from '../../../../shared/contract';

/** The cabinet meeting bound to a room, if any; polled while the room is open. */
export function useSessionPanel(sessionId: string | null): { panel: PanelDto | null } {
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
    const timer = setInterval(() => void load(), 3_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [sessionId]);

  return { panel };
}
