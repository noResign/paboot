import type { WorkspaceRow } from '../db/db.js';

/** Hard cap for user-triggered extra rounds (`extend`) in one pass. */
export const MAX_USER_ROUNDS = 5;
/** Max additional debate rounds per post-meeting continuation request. */
export const MAX_CONTINUE_ROUNDS = 3;
/** Safety ceiling on total rounds across all continuations of a single meeting. */
export const MAX_TOTAL_ROUNDS = 20;

/**
 * Maximum `max_rounds` reachable via user-triggered `extend` from `currentRound`.
 * Initial meetings allow extending up to `MAX_USER_ROUNDS`; continued meetings
 * at higher rounds allow +2 beyond the current round, capped at `MAX_TOTAL_ROUNDS`.
 */
export function extendRoundCap(currentRound: number): number {
  return Math.min(MAX_TOTAL_ROUNDS, Math.max(MAX_USER_ROUNDS, currentRound + 2));
}

export interface AdvisorDraft {
  name: string;
  summary?: string;
  instructions: string;
  model?: string | null;
  /** null/absent = builtin; otherwise a registered runtime id. */
  runtime?: string | null;
}

export interface CreatePanelInput {
  workspace: WorkspaceRow;
  idea: string;
  advisors: AdvisorDraft[];
  maxRounds?: number;
  /** False keeps the meeting in `pending` until the user's first message. */
  autoStart?: boolean;
  /** False disables the per-round host digest (saves one call per round). */
  digest?: boolean;
}

export interface CreatedPanel {
  panelId: string;
  sessionId: string;
  /** Null for a pending meeting: it has no turn until the user speaks. */
  turnId: string | null;
}

export interface ContinuePanelInput {
  prompt: string;
  rounds?: number;
}

export interface ContinuedPanel {
  turnId: string;
  userMessageId: number;
  text: string;
  startRound: number;
  endRound: number;
  skipScout: boolean;
}

export interface PanelConfig {
  mode: 'generated';
  generatedFromIdea: true;
  hostAgentId: string;
  advisorIds: string[];
  advisorSnapshots: {
    agentId: string;
    name: string;
    summary: string;
    version: number;
    promptHash: string;
    runtime: string | null;
  }[];
  maxRounds: number;
  budget: { wallClockMs: number };
  /** Per-round host digest; absent means enabled (older meetings). */
  digest?: boolean;
}

export class PanelError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'PanelError';
  }
}
