export interface SessionOverviewItemRow {
  id: string;
  session_id: string;
  content: string;
  source: 'user' | 'ai';
  author_agent_id: string | null;
  created_at: number;
  updated_at: number;
}
