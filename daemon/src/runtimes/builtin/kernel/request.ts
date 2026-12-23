import type {
  LlmMessage,
  LlmRequest,
  LlmSystemPart,
  ToolSchema,
} from '../../../llm/types.js';
import type { ModelSnapshot, ToolDescriptor } from '../types.js';

export function buildStepRequest(input: {
  providerId: string;
  model: string;
  modelSnapshot: ModelSnapshot;
  reasoningEffort?: LlmRequest['reasoningEffort'];
  systemText: string;
  systemParts: LlmSystemPart[];
  messages: LlmMessage[];
  tools: ToolSchema[];
  signal: AbortSignal;
}): LlmRequest {
  return {
    provider: input.providerId,
    model: input.model,
    system: input.systemText,
    ...(input.systemParts.length > 0 ? { systemParts: input.systemParts } : {}),
    messages: input.messages,
    tools: input.tools,
    promptCache: true,
    ...(input.modelSnapshot.maxOutput ? { maxTokens: input.modelSnapshot.maxOutput } : {}),
    ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
    signal: input.signal,
  };
}

export function readErrorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

export function toToolSchema(tool: ToolDescriptor): ToolSchema {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  };
}

export function parseToolInput(
  raw: string,
): { ok: true; input: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, input: raw.trim() ? JSON.parse(raw) : {} };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
