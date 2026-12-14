// Transport contract types: providers.
// Re-exported through `types/api.ts`; keep existing imports on that path.

/** Optional list price for a provider model, in USD per million tokens. */
export interface ProviderModelPriceDto {
  inputPerMTok: number;
  outputPerMTok: number;
}

/** A model exposed by a configured LLM provider. */
export interface ProviderModelDto {
  id: string;
  label?: string;
  contextWindow?: number;
  maxOutput?: number;
  supportsTools?: boolean;
  supportsImages?: boolean;
  enabled?: boolean;
  price?: ProviderModelPriceDto;
}

/** Public provider config. Plaintext API keys never cross this boundary. */
export interface ProviderDto {
  id: string;
  kind: 'anthropic' | 'openai';
  label: string;
  baseUrl: string;
  models: ProviderModelDto[];
  hasApiKey: boolean;
  apiKeySource: 'file' | 'env' | null;
  builtin: boolean;
}

export interface ProvidersResponse {
  providers: ProviderDto[];
}

export interface ProviderResponse {
  ok: boolean;
  provider: ProviderDto;
}

export interface ProviderTestResponse {
  ok: true;
  status: number;
  latencyMs: number;
  modelCount: number | null;
}
