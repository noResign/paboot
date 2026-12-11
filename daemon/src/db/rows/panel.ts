/** Database row types for cabinet panels and reusable advisors. */

export interface PanelRow {
  id: string;
  session_id: string;
  workspace_id: string;
  turn_id: string | null;
  idea: string;
  /** scouting | debating | synthesizing | done | failed | cancelled | interrupted */
  status: string;
  /** scout | diverge | critique | synth */
  phase: string;
  round: number;
  max_rounds: number;
  config_json: string | null;
  pending_notes: string;
  plan_doc_id: string | null;
  error: string | null;
  created_at: number;
  updated_at: number;
}

/** A reusable advisor definition; never an `agents` row. */
export interface AdvisorTemplateRow {
  id: string;
  workspace_id: string;
  name: string;
  summary: string;
  instructions: string;
  model: string | null;
  /** null = builtin; otherwise a registered runtime id. */
  runtime: string | null;
  /** Meeting member this template was saved from; null for hand-authored templates. */
  source_agent_id: string | null;
  created_at: number;
  updated_at: number;
}
