import type { WorkspaceRow } from '../db/db.js';

/** Queue bound for "补充要求"; the oldest notes drop off. */
export const MAX_PENDING_NOTES = 20;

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
