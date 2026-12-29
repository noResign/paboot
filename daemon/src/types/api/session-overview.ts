// Transport contract types: session overview.
// Re-exported through `types/api.ts`; keep existing imports on that path.

export type SessionOverviewItemSource = 'user' | 'ai';

export interface SessionOverviewItemDto {
  id: string;
  content: string;
  source: SessionOverviewItemSource;
  authorAgentId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface SessionOverviewResponse {
  sessionId: string;
  items: SessionOverviewItemDto[];
}

export interface CreateSessionOverviewItemRequest {
  content: string;
}

export interface UpdateSessionOverviewItemRequest {
  content: string;
}

export interface OrganizeSessionOverviewResponse {
  turnId: string;
  taskId: string;
  agentId: string;
  agentName: string;
}
