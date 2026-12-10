import type { WorkspaceRow } from '../db/db.js';

/** Hard cap for user-triggered extra rounds (`extend`). */
export const MAX_USER_ROUNDS = 5;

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
  /** Chat session the meeting was launched from; its recent turns seed scouting. */
  sourceSessionId?: string | null;
}

export interface CreatedPanel {
  panelId: string;
  sessionId: string;
  /** Null for a pending meeting: it has no turn until the user speaks. */
  turnId: string | null;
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
  /** Origin chat session for `/cabinet` launches; null for idea-only meetings. */
  sourceSessionId?: string | null;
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
