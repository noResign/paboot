import { create } from 'zustand';

/**
 * Expansion state for inline run traces.
 *
 * Traces always start collapsed — both while running and after finishing — and
 * only open when the user clicks them (or hits `⌘⇧E` to toggle all). Keeping
 * per-run overrides here instead of component-local state means a trace the
 * user opened while it was running stays open when that run commits from
 * `pendingAnswers` into `messages`.
 */
interface ToolGroupState {
  all: boolean | null;
  revision: number;
  expandedTraces: Record<string, boolean>;
  toggleAll(): void;
  setTraceExpanded(traceKey: string, open: boolean): void;
}

export const useToolGroups = create<ToolGroupState>((set, get) => ({
  all: null,
  revision: 0,
  expandedTraces: {},

  toggleAll() {
    const next = !(get().all ?? false);
    set((state) => ({ all: next, revision: state.revision + 1, expandedTraces: {} }));
  },

  setTraceExpanded(traceKey, open) {
    set((state) => ({
      expandedTraces: { ...state.expandedTraces, [traceKey]: open },
    }));
  },
}));
