// Transport contract types: permissions.
// Re-exported through `types/api.ts`; keep existing imports on that path.

export interface PermissionGrantDto {
  toolName: string;
  createdAt: number;
}

export type PermissionDecision = 'allow' | 'deny';

/** UserInput uses the permission queue for pending/resolved lifecycle only.
 * Its toolInput has kind: questions|form|url|unsupported and provider fields.
 * Answers are returned directly to the provider; never persisted in SSE/history. */
export interface PermissionDecisionRequest {
  decision: PermissionDecision | 'allow_all';
  reason?: string;
  response?: unknown;
}

export type PermissionStatus = 'pending' | 'allowed' | 'denied' | 'timed_out';

export interface PermissionDto {
  id: string;
  runId: string;
  sessionId: string;
  toolName: string;
  toolInput: unknown;
  status: PermissionStatus;
  decisionReason: string | null;
  createdAt: number;
  decidedAt: number | null;
}
