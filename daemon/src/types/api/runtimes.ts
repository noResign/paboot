// Transport contract types: runtimes.
// Re-exported through `types/api.ts`; keep existing imports on that path.

/**
 * Which credential the runtime is billing against.
 *
 * Only `subscription` has a rolling quota window to show. `api_key` covers a
 * user-pasted key (per-token billing, no window at all), `none` means no
 * usable login was found and `unknown` means the daemon could not tell.
 */
export type QuotaBilling = 'subscription' | 'api_key' | 'none' | 'unknown';

/** One metered window of a subscription plan (5-hour session, weekly, …). */
export interface QuotaWindowDto {
  /** Stable id (`five_hour`, `seven_day`, `primary:300`, …). */
  id: string;
  /** Ready-to-render label: `5 小时`, `每周`, `每周 · Sonnet`. */
  label: string;
  /** Share of the window already consumed, 0–100. */
  utilization: number;
  /** When the window refills (epoch ms); `null` when the runtime omits it. */
  resetsAt: number | null;
  /** Window length in minutes when known (300 / 10080). */
  windowMins: number | null;
}

/**
 * `GET /api/agents/:id/quota` — how much of a *subscription* plan is left.
 *
 * `supported: false` is the normal answer for API-key runtimes: DeepSeek
 * Harness and the in-process builtin runtime bill against an API key, and
 * Claude Code / Codex pointed at a custom provider or model still answer
 * `api_key` because that traffic never reaches a subscription. Clients must
 * render nothing in that case — an empty badge is worse than no badge.
 */
export interface RuntimeQuotaDto {
  runtime: string;
  billing: QuotaBilling;
  /** True only when `windows` carries real data. */
  supported: boolean;
  /**
   * Why there is nothing to show: `api_key` / `custom_provider` / `custom_model`
   * / `not_logged_in` / `token_expired` / `no_data` / `fetch_failed` /
   * `disabled` (CLI opted out of non-conversation traffic) / `unsupported`.
   */
  reason: string | null;
  /** Plan name reported by the runtime (e.g. `max_5x`, …), for the tooltip. */
  planType: string | null;
  windows: QuotaWindowDto[];
  /** When the snapshot was fetched (epoch ms); `null` when nothing was read. */
  fetchedAt: number | null;
  /** Transport/parse failure detail. Never contains credentials. */
  error: string | null;
}

export interface RuntimeQuotaResponse {
  quota: RuntimeQuotaDto;
}
