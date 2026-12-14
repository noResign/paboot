// Transport contract types: ends.
// Re-exported through `types/api.ts`; keep existing imports on that path.

export interface SessionEndsResponse {
  primaryEndId: string | null;
  ends: Array<EndDto & { role: 'active' | 'reference' }>;
}

export interface EndDto {
  id: string;
  workspaceId: string;
  family: 'dev' | 'life';
  kind: string;
  name: string;
  status: string;
  roots: string[];
  createdAt: number;
  archivedAt: number | null;
  summary: string;
  notes: string;
}

export interface EndsResponse {
  ends: EndDto[];
}

export interface EndResponse {
  ok: boolean;
  end: EndDto;
}

export interface EndImpactDto {
  endId: string;
  status: string;
  /** Sessions pointing at this end explicitly (`sessions.end_id`). */
  explicitSessions: number;
  /** Sessions with no explicit end whose cwd falls under one of its roots. */
  cwdSessions: number;
  roots: number;
}

export interface EndImpactResponse {
  impact: EndImpactDto;
}

export interface EndSuggestionDto {
  path: string;
  reasons: string[];
}

export interface EndSuggestionsResponse {
  suggestions: EndSuggestionDto[];
}
