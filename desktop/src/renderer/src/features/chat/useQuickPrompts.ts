import { useEffect, useState } from 'react';
import { api } from '../../ipc/client';
import type { QuickPromptDto, QuickPromptScopeType } from '../../../../shared/contract';

const QUICK_BAR_STORAGE_PREFIX = 'paboot.quickBarVisible.';

function readQuickBarVisible(
  scopeType: QuickPromptScopeType | null,
  scopeId: string | null,
): boolean {
  if (!scopeType || !scopeId) return false;
  const fallback = scopeType === 'agent';
  try {
    const raw = window.localStorage.getItem(`${QUICK_BAR_STORAGE_PREFIX}${scopeType}:${scopeId}`);
    if (raw === '1') return true;
    if (raw === '0') return false;
  } catch {
    // Ignore storage failures.
  }
  return fallback;
}

function writeQuickBarVisible(
  scopeType: QuickPromptScopeType,
  scopeId: string,
  visible: boolean,
): void {
  try {
    window.localStorage.setItem(
      `${QUICK_BAR_STORAGE_PREFIX}${scopeType}:${scopeId}`,
      visible ? '1' : '0',
    );
  } catch {
    // Ignore storage failures.
  }
}

export interface QuickPromptsState {
  scopeType: QuickPromptScopeType | null;
  scopeId: string | null;
  prompts: QuickPromptDto[];
  barVisible: boolean;
  dialogOpen: boolean;
  setDialogOpen(open: boolean): void;
  setBarVisible(visible: boolean): void;
  updatePrompts(next: QuickPromptDto[]): void;
}

/**
 * Own quick-prompt fetching, bar visibility persistence, and editor modal state
 * for the active Bot (1:1 direct chat) or ordinary session.
 */
export function useQuickPrompts(input: {
  chatKey: string | null;
  isDirectBot: boolean;
  directAgentId: string | null;
  sessionId: string | null;
}): QuickPromptsState {
  const scopeType: QuickPromptScopeType | null = input.isDirectBot
    ? input.directAgentId
      ? 'agent'
      : null
    : input.sessionId
      ? 'session'
      : null;
  const scopeId =
    scopeType === 'agent'
      ? input.directAgentId
      : scopeType === 'session'
        ? input.sessionId
        : null;

  const [prompts, setPrompts] = useState<QuickPromptDto[]>([]);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [barVisible, setBarVisibleState] = useState(false);

  useEffect(() => {
    setDialogOpen(false);
  }, [input.chatKey]);

  useEffect(() => {
    setBarVisibleState(readQuickBarVisible(scopeType, scopeId));
    if (!scopeType || !scopeId) {
      setPrompts([]);
      return;
    }
    let live = true;
    void api.quickPrompts(scopeType, scopeId).then((res) => {
      if (!live) return;
      setPrompts(res.ok ? res.data.prompts : []);
    });
    return () => {
      live = false;
    };
  }, [scopeType, scopeId]);

  function setBarVisible(visible: boolean): void {
    setBarVisibleState(visible);
    if (scopeType && scopeId) {
      writeQuickBarVisible(scopeType, scopeId, visible);
    }
  }

  function updatePrompts(next: QuickPromptDto[]): void {
    if (next.length > prompts.length && !barVisible) {
      setBarVisible(true);
    }
    setPrompts(next);
  }

  return {
    scopeType,
    scopeId,
    prompts,
    barVisible,
    dialogOpen,
    setDialogOpen,
    setBarVisible,
    updatePrompts,
  };
}
