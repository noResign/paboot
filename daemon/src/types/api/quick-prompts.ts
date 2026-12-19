// Transport contract types: reusable quick prompts per session or Bot.
// Re-exported through `types/api.ts`.

export type QuickPromptScopeType = 'session' | 'agent';

export interface QuickPromptDto {
  id: string;
  scopeType: QuickPromptScopeType;
  scopeId: string;
  /** Optional short display label; empty string falls back to a snippet of `content`. */
  label: string;
  content: string;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

export interface QuickPromptsResponse {
  prompts: QuickPromptDto[];
}

export interface QuickPromptResponse {
  prompt: QuickPromptDto;
}
