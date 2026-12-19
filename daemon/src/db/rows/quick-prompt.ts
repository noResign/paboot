/** Database row for per-session or per-Bot reusable quick prompts. */
export interface QuickPromptRow {
  id: string;
  scope_type: 'session' | 'agent';
  scope_id: string;
  label: string;
  content: string;
  sort_order: number;
  created_at: number;
  updated_at: number;
}
