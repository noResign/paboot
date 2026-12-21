import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { runExecutable } from '../platform/executable.js';
import { VERSION } from '../version.js';
import { initializeCodexAppServer, spawnCodexAppServer, type CodexAppServerConnection } from './codex/rpc.js';
import type { QuotaBilling, QuotaWindowDto, RuntimeQuotaDto } from '../types/api.js';

/**
 * Subscription quota ("how much of the plan is left") for the runtimes whose
 * CLI signs in to a *plan* rather than an API key.
 *
 * Why the split matters: a user who pastes their own `ANTHROPIC_API_KEY` /
 * `OPENAI_API_KEY` (or points the runtime at a custom gateway) is billed per
 * token and has no rolling window to show. Clients therefore render the quota
 * badge only for `billing === 'subscription'`; every other case is reported
 * truthfully here and stays invisible.
 *
 * Privacy: credentials are read inside the daemon and never logged, returned or
 * cached — only derived percentages and reset times leave this module.
 */

// A quota read must never be the reason the picker feels slow: the badge is
// optional, so a stalled endpoint (or a Codex app-server with no network) gives
// up quickly and the clients simply render nothing.
const PROBE_TIMEOUT_MS = 8_000;
/** `agy usage --json` connects to/spins up the local CLI server and typically takes ~10–15s. */
const ANTIGRAVITY_PROBE_TIMEOUT_MS = 25_000;
const ANTHROPIC_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
/** The CLI's own OAuth beta header; the usage endpoint rejects requests without it. */
const ANTHROPIC_OAUTH_BETA = 'oauth-2025-04-20';

export interface QuotaProbeInput {
  bin: string;
  env: NodeJS.ProcessEnv;
}

function emptyQuota(
  runtime: string,
  billing: QuotaBilling,
  reason: string | null,
  extra: Partial<RuntimeQuotaDto> = {},
): RuntimeQuotaDto {
  return {
    runtime,
    billing,
    supported: false,
    reason,
    planType: null,
    windows: [],
    fetchedAt: null,
    error: null,
    ...extra,
  };
}

/** `~/.codex` (or `$CODEX_HOME`), where `auth.json` records the login mode. */
function codexHome(env: NodeJS.ProcessEnv): string {
  return homeOr(env['CODEX_HOME'], '.codex');
}

/** `~/.claude` (or `$CLAUDE_CONFIG_DIR`), where `.credentials.json` lives. */
function claudeConfigDir(env: NodeJS.ProcessEnv): string {
  return homeOr(env['CLAUDE_CONFIG_DIR'], '.claude');
}

function homeOr(configured: string | undefined, fallback: string): string {
  const value = configured?.trim();
  if (!value) return join(homedir(), fallback);
  if (value === '~') return homedir();
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(homedir(), value.slice(2));
  return value;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readJsonRecord(path: string): Record<string, unknown> | null {
  try {
    if (!existsSync(path)) return null;
    return asRecord(JSON.parse(readFileSync(path, 'utf8')));
  } catch {
    // A malformed credential file is not evidence either way.
    return null;
  }
}

function readString(record: Record<string, unknown> | null, key: string): string | null {
  const value = record?.[key];
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function readNumber(record: Record<string, unknown> | null, key: string): number | null {
  const value = record?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** A human label for a rolling window length, in the same voice as the UI. */
export function windowLabel(windowMins: number | null): string {
  if (windowMins === null) return '额度';
  if (windowMins === 10_080) return '每周';
  if (windowMins === 43_200) return '每月';
  if (windowMins % 1_440 === 0) return `${windowMins / 1_440} 天`;
  if (windowMins % 60 === 0) return `${windowMins / 60} 小时`;
  return `${windowMins} 分钟`;
}

/**
 * Epoch millis from unix seconds, millis, or an RFC 3339 string. Codex reports
 * seconds; Anthropic reports ISO strings.
 */
function toEpochMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1e11 ? value : value * 1000;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value * 10) / 10));
}

/**
 * The `env` block from Claude's own `settings.json` / `settings.local.json`.
 *
 * The CLI passes these into its child process, not into ours, so a user who
 * points Claude Code at a gateway there looks "logged in to a subscription"
 * from the daemon's point of view unless we read the same file.
 */
function claudeSettingsEnv(env: NodeJS.ProcessEnv): Record<string, unknown> | null {
  const dir = claudeConfigDir(env);
  const merged: Record<string, unknown> = {};
  for (const name of ['settings.json', 'settings.local.json']) {
    const settings = readJsonRecord(join(dir, name));
    const block = asRecord(settings?.['env']);
    if (block) Object.assign(merged, block);
  }
  return Object.keys(merged).length > 0 ? merged : null;
}

/**
 * Every value one key takes, from the process env *and* the settings file.
 *
 * We deliberately take the union rather than guessing which one the CLI lets
 * win: if either source points at a key/gateway, the traffic may never reach
 * the subscription, and showing a quota we cannot vouch for is worse than
 * showing none.
 */
function claudeSettingValues(
  env: NodeJS.ProcessEnv,
  settingsEnv: Record<string, unknown> | null,
  key: string,
): string[] {
  const values: string[] = [];
  const fromEnv = env[key]?.trim();
  if (fromEnv) values.push(fromEnv);
  const fromSettings = readString(settingsEnv, key)?.trim();
  if (fromSettings && !values.includes(fromSettings)) values.push(fromSettings);
  return values;
}

const ANTHROPIC_HOST = 'api.anthropic.com';
/** Model aliases the CLI resolves itself; anything else is a custom route. */
const CLAUDE_MODEL_ALIASES = new Set(['sonnet', 'opus', 'haiku', 'default']);

function isAnthropicModel(name: string): boolean {
  const bare = name.trim().toLowerCase().replace(/\[[^\]]+\]$/, '');
  return bare.startsWith('claude') || CLAUDE_MODEL_ALIASES.has(bare);
}

function isTruthyFlag(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return normalized !== '' && normalized !== '0' && normalized !== 'false';
}

/**
 * Decide whether this Claude Code install is billing against a subscription or
 * against a key/gateway the user pasted in.
 *
 * A pasted API key or auth token overrides the OAuth login, and a non-Anthropic
 * `ANTHROPIC_BASE_URL`, a cloud provider toggle (Bedrock/Vertex/Foundry), or a
 * non-Claude model means the traffic never reaches the subscription endpoint —
 * so there is no plan window to show.
 */
export function claudeCustomRoute(
  env: NodeJS.ProcessEnv,
  settingsEnv: Record<string, unknown> | null = claudeSettingsEnv(env),
): string | null {
  if (claudeSettingValues(env, settingsEnv, 'ANTHROPIC_API_KEY').length > 0) return 'api_key';
  if (claudeSettingValues(env, settingsEnv, 'ANTHROPIC_AUTH_TOKEN').length > 0) return 'api_key';
  for (const key of ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']) {
    if (claudeSettingValues(env, settingsEnv, key).some(isTruthyFlag)) return 'custom_provider';
  }
  for (const baseUrl of claudeSettingValues(env, settingsEnv, 'ANTHROPIC_BASE_URL')) {
    try {
      if (new URL(baseUrl).hostname.toLowerCase() !== ANTHROPIC_HOST) return 'custom_provider';
    } catch {
      return 'custom_provider';
    }
  }
  for (const key of [
    'ANTHROPIC_MODEL',
    'ANTHROPIC_SMALL_FAST_MODEL',
    'ANTHROPIC_DEFAULT_OPUS_MODEL',
    'ANTHROPIC_DEFAULT_SONNET_MODEL',
    'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  ]) {
    if (claudeSettingValues(env, settingsEnv, key).some((model) => !isAnthropicModel(model))) return 'custom_model';
  }
  return null;
}

/**
 * Codex's top-level `model_provider` in `config.toml`, read without a TOML
 * parser: only a `key = "value"` line before the first `[section]` counts.
 */
export function codexModelProvider(env: NodeJS.ProcessEnv): string | null {
  const path = join(codexHome(env), 'config.toml');
  try {
    if (!existsSync(path)) return null;
    for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.startsWith('[')) return null; // reached the first table
      const match = /^model_provider\s*=\s*['"]([^'"]+)['"]/.exec(trimmed);
      if (match) return match[1]!.trim();
    }
  } catch {
    // An unreadable config is not evidence either way.
  }
  return null;
}

const OPENAI_HOST = 'api.openai.com';

/** The ChatGPT login uses the built-in `openai` provider; anything else (or a
 *  non-OpenAI `OPENAI_BASE_URL`) is a third-party base URL the user pasted in,
 *  which has no plan quota. */
export function codexCustomRoute(env: NodeJS.ProcessEnv): string | null {
  const provider = codexModelProvider(env);
  if (provider && provider.toLowerCase() !== 'openai') return 'custom_provider';
  const baseUrl = env['OPENAI_BASE_URL']?.trim();
  if (baseUrl) {
    try {
      if (new URL(baseUrl).hostname.toLowerCase() !== OPENAI_HOST) return 'custom_provider';
    } catch {
      return 'custom_provider';
    }
  }
  return null;
}

/**
 * Claude Code. The CLI's `/usage` screen reads `GET /api/oauth/usage` with the
 * OAuth access token from `~/.claude/.credentials.json`. That endpoint is not
 * in Anthropic's public API docs — we call exactly what the CLI calls, and a
 * failure degrades to "no badge" rather than an error in the picker.
 */
export async function probeClaudeQuota(env: NodeJS.ProcessEnv): Promise<RuntimeQuotaDto> {
  const runtime = 'claude';
  const settingsEnv = claudeSettingsEnv(env);
  // A pasted key, a gateway base URL or a non-Claude model means the traffic
  // never hits the subscription endpoint — nothing to report, so don't call out.
  const customRoute = claudeCustomRoute(env, settingsEnv);
  if (customRoute) return emptyQuota(runtime, 'api_key', customRoute);

  const credentials = readJsonRecord(join(claudeConfigDir(env), '.credentials.json'));
  const oauth = asRecord(credentials?.['claudeAiOauth']);
  const token = readString(oauth, 'accessToken');
  const planType = readString(oauth, 'subscriptionType');
  if (!token) return emptyQuota(runtime, 'none', 'not_logged_in');

  // The CLI's own opt-out for anything beyond the conversation itself; calling
  // the usage endpoint behind that flag would be the wrong side of it.
  const trafficOff = claudeSettingValues(env, settingsEnv, 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC').some(
    isTruthyFlag,
  );
  if (trafficOff) return emptyQuota(runtime, 'subscription', 'disabled', { planType });

  const expiresAt = readNumber(oauth, 'expiresAt');
  if (expiresAt !== null && expiresAt < Date.now()) {
    // Refreshing writes the user's credential store; that is the CLI's job.
    return emptyQuota(runtime, 'subscription', 'token_expired', { planType });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  timer.unref?.();
  try {
    const response = await fetch(ANTHROPIC_USAGE_URL, {
      headers: {
        Authorization: `Bearer ${token}`,
        'anthropic-beta': ANTHROPIC_OAUTH_BETA,
        'content-type': 'application/json',
      },
      signal: controller.signal,
    });
    if (!response.ok) {
      return emptyQuota(runtime, 'subscription', response.status === 401 ? 'token_expired' : 'fetch_failed', {
        planType,
        error: `HTTP ${response.status}`,
      });
    }
    const windows = claudeWindows(asRecord(await response.json()));
    if (windows.length === 0) return emptyQuota(runtime, 'subscription', 'no_data', { planType });
    return {
      runtime,
      billing: 'subscription',
      supported: true,
      reason: null,
      planType,
      windows,
      fetchedAt: Date.now(),
      error: null,
    };
  } catch (error) {
    return emptyQuota(runtime, 'subscription', 'fetch_failed', {
      planType,
      error: error instanceof Error ? error.message : String(error),
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The usage payload carries both the legacy flat buckets (`five_hour`,
 * `seven_day`) and a `limits[]` array whose per-model weekly rows are the only
 * place scoped caps still appear. Prefer `limits[]`, fall back to the legacy
 * keys for accounts that do not report the array.
 */
function claudeWindows(payload: Record<string, unknown> | null): QuotaWindowDto[] {
  const windows: QuotaWindowDto[] = [];
  const limits = Array.isArray(payload?.['limits']) ? (payload!['limits'] as unknown[]) : [];
  for (const entry of limits) {
    const row = asRecord(entry);
    if (!row) continue;
    const percent = readNumber(row, 'percent');
    const kind = readString(row, 'kind');
    if (percent === null || !kind) continue;
    const scope = asRecord(row['scope']);
    const modelName = readString(asRecord(scope?.['model']), 'display_name');
    if (kind === 'session') {
      windows.push({
        id: 'five_hour',
        label: '5 小时',
        utilization: clampPercent(percent),
        resetsAt: toEpochMs(row['resets_at']),
        windowMins: 300,
      });
    } else if (kind === 'weekly_all') {
      windows.push({
        id: 'seven_day',
        label: '每周',
        utilization: clampPercent(percent),
        resetsAt: toEpochMs(row['resets_at']),
        windowMins: 10_080,
      });
    } else if (kind === 'weekly_scoped') {
      windows.push({
        id: `weekly_scoped:${modelName ?? 'unknown'}`,
        label: `每周 · ${modelName ?? '限定模型'}`,
        utilization: clampPercent(percent),
        resetsAt: toEpochMs(row['resets_at']),
        windowMins: 10_080,
      });
    }
  }
  if (windows.length > 0) return windows;

  for (const [key, label, mins] of [
    ['five_hour', '5 小时', 300],
    ['seven_day', '每周', 10_080],
  ] as const) {
    const bucket = asRecord(payload?.[key]);
    const utilization = readNumber(bucket, 'utilization');
    if (utilization === null) continue;
    windows.push({
      id: key,
      label,
      utilization: clampPercent(utilization),
      resetsAt: toEpochMs(bucket?.['resets_at']),
      windowMins: mins,
    });
  }
  return windows;
}

/**
 * Codex. `account/rateLimits/read` on the local app-server is the official
 * surface (a `RateLimitSnapshot` per metered bucket) but it only answers for a
 * ChatGPT login; an API-key login has no rolling window.
 */
export async function probeCodexQuota(input: QuotaProbeInput): Promise<RuntimeQuotaDto> {
  const runtime = 'codex';
  // A custom provider in `config.toml` routes every request to a base URL the
  // user configured; the ChatGPT plan quota does not apply to it, and asking
  // the app-server would just time out against the real backend.
  const customRoute = codexCustomRoute(input.env);
  if (customRoute) return emptyQuota(runtime, 'api_key', customRoute);

  const auth = readJsonRecord(join(codexHome(input.env), 'auth.json'));
  const authMode = readString(auth, 'auth_mode');
  const apiKey = readString(auth, 'OPENAI_API_KEY') ?? (input.env['OPENAI_API_KEY']?.trim() || null);
  // Current builds record the mode explicitly; older ones only carry one of the
  // two credentials, so fall back on what is actually present.
  const hasOauthTokens = asRecord(auth?.['tokens']) !== null;
  const subscription = authMode ? authMode === 'chatgpt' : apiKey === null && hasOauthTokens;
  if (!subscription) {
    const apiKeyLogin = apiKey !== null || authMode === 'apikey';
    return emptyQuota(runtime, apiKeyLogin ? 'api_key' : 'none', apiKeyLogin ? 'api_key' : 'not_logged_in');
  }

  let conn: CodexAppServerConnection | undefined;
  try {
    const deadline = Date.now() + PROBE_TIMEOUT_MS;
    conn = spawnCodexAppServer({
      command: input.bin,
      env: input.env,
      requestTimeoutMs: PROBE_TIMEOUT_MS,
    });
    await initializeCodexAppServer(conn, { name: 'paboot', version: VERSION });
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) throw new Error('codex quota probe timed out');
    const result = asRecord(await conn.request('account/rateLimits/read', {}, remainingMs));
    const snapshot = pickCodexSnapshot(result);
    const planType = readString(snapshot, 'planType');
    const windows = snapshot ? codexWindows(snapshot) : [];
    if (windows.length === 0) return emptyQuota(runtime, 'subscription', 'no_data', { planType });
    return {
      runtime,
      billing: 'subscription',
      supported: true,
      reason: null,
      planType,
      windows,
      fetchedAt: Date.now(),
      error: null,
    };
  } catch (error) {
    return emptyQuota(runtime, 'subscription', 'fetch_failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  } finally {
    if (conn) {
      try {
        await conn.close();
      } catch {
        // The child already exited; nothing left to shut down.
      }
    }
  }
}

/** `rateLimitsByLimitId.codex` first, else the backward-compatible `rateLimits`. */
function pickCodexSnapshot(result: Record<string, unknown> | null): Record<string, unknown> | null {
  const byId = asRecord(result?.['rateLimitsByLimitId']);
  if (byId) {
    const preferred = asRecord(byId['codex']);
    if (preferred) return preferred;
    for (const value of Object.values(byId)) {
      const candidate = asRecord(value);
      if (candidate) return candidate;
    }
  }
  return asRecord(result?.['rateLimits']);
}

function codexWindows(snapshot: Record<string, unknown>): QuotaWindowDto[] {
  const windows: QuotaWindowDto[] = [];
  for (const key of ['primary', 'secondary'] as const) {
    const bucket = asRecord(snapshot[key]);
    const used = readNumber(bucket, 'usedPercent');
    if (used === null) continue;
    const mins = readNumber(bucket, 'windowDurationMins');
    windows.push({
      id: `${key}:${mins ?? 'unknown'}`,
      label: windowLabel(mins),
      utilization: clampPercent(used),
      resetsAt: toEpochMs(bucket?.['resetsAt']),
      windowMins: mins,
    });
  }
  return windows;
}

/**
 * Antigravity. `agy usage --json` queries the signed-in Google account's
 * rolling quota windows grouped by model family (e.g. Gemini Models, Claude
 * and GPT models). Each bucket reports `remaining_fraction` (0–1), which we
 * invert into `utilization` (0–100) to match Claude and Codex.
 */
export async function probeAntigravityQuota(input: QuotaProbeInput): Promise<RuntimeQuotaDto> {
  const runtime = 'antigravity';
  try {
    const result = await runExecutable(input.bin, ['usage', '--json'], {
      env: input.env,
      timeoutMs: ANTIGRAVITY_PROBE_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    });
    if (!result.ok) {
      const detail = `${result.stderr}\n${result.stdout}\n${result.error ?? ''}`;
      if (/\b(?:not\s+logged\s+in|unauthenticated|sign\s+in|login\s+required)\b/i.test(detail)) {
        return emptyQuota(runtime, 'none', 'not_logged_in');
      }
      const message =
        result.error ??
        (result.stderr.trim().split(/\r?\n/)[0] || 'agy usage failed');
      return emptyQuota(runtime, 'unknown', 'fetch_failed', { error: message });
    }

    const payload = parseJsonOutput(result.stdout);
    const windows = parseAntigravityQuotaOutput(payload);
    if (windows.length === 0) {
      return emptyQuota(runtime, 'subscription', 'no_data');
    }
    return {
      runtime,
      billing: 'subscription',
      supported: true,
      reason: null,
      planType: null,
      windows,
      fetchedAt: Date.now(),
      error: null,
    };
  } catch (error) {
    return emptyQuota(runtime, 'unknown', 'fetch_failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function parseJsonOutput(stdout: string): Record<string, unknown> | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    return asRecord(JSON.parse(trimmed));
  } catch {
    // Fall back to the last JSON object line in case the CLI wrote a prelude.
    const lines = trimmed.split(/\r?\n/).reverse();
    for (const line of lines) {
      const clean = line.replace(/.*\r/, '').trim();
      if (!clean.startsWith('{')) continue;
      try {
        return asRecord(JSON.parse(clean));
      } catch {
        // Keep searching earlier lines.
      }
    }
    return null;
  }
}

function shortAntigravityGroup(name: string): string {
  const trimmed = name.trim();
  if (/^gemini\b/i.test(trimmed)) return 'Gemini';
  if (/claude\b.*gpt|gpt\b.*claude/i.test(trimmed)) return 'Claude/GPT';
  return trimmed.replace(/\s+models$/i, '').trim() || trimmed;
}

function antigravityWindowInfo(
  rawWindow: string | null,
  fallbackName: string | null,
): { mins: number | null; label: string } {
  const key = rawWindow?.trim().toLowerCase() ?? '';
  if (key === '5h' || key === 'five_hour') return { mins: 300, label: '5 小时' };
  if (key === 'weekly' || key === '7d' || key === 'seven_day') return { mins: 10_080, label: '每周' };
  if (key === 'monthly' || key === '30d') return { mins: 43_200, label: '每月' };
  if (key === 'daily' || key === '24h' || key === '1d') return { mins: 1_440, label: '1 天' };
  const hours = /^(\d+)h$/.exec(key);
  if (hours) {
    const mins = Number(hours[1]) * 60;
    return { mins, label: windowLabel(mins) };
  }
  const days = /^(\d+)d$/.exec(key);
  if (days) {
    const mins = Number(days[1]) * 1_440;
    return { mins, label: windowLabel(mins) };
  }
  const minutes = /^(\d+)m$/.exec(key);
  if (minutes) {
    const mins = Number(minutes[1]);
    return { mins, label: windowLabel(mins) };
  }
  return { mins: null, label: fallbackName?.trim() || '额度' };
}

/** Parse the JSON payload of `agy usage --json` into normalized quota windows. */
export function parseAntigravityQuotaOutput(payload: Record<string, unknown> | null): QuotaWindowDto[] {
  const command = asRecord(payload?.['command']);
  const data = asRecord(command?.['data']) ?? asRecord(payload?.['data']);
  const groups = Array.isArray(data?.['groups']) ? (data!['groups'] as unknown[]) : [];
  const multipleGroups = groups.length > 1;
  const windows: QuotaWindowDto[] = [];

  for (const rawGroup of groups) {
    const group = asRecord(rawGroup);
    if (!group) continue;
    const groupName = readString(group, 'name');
    const groupPrefix = multipleGroups && groupName ? `${shortAntigravityGroup(groupName)} ` : '';
    const buckets = Array.isArray(group['buckets']) ? (group['buckets'] as unknown[]) : [];

    const groupWindows: QuotaWindowDto[] = [];
    for (const rawBucket of buckets) {
      const bucket = asRecord(rawBucket);
      if (!bucket) continue;
      const remaining = readNumber(bucket, 'remaining_fraction');
      if (remaining === null) continue;
      const clampedRemaining = Math.max(0, Math.min(1, remaining));
      const { mins, label } = antigravityWindowInfo(
        readString(bucket, 'window'),
        readString(bucket, 'name'),
      );
      const id =
        readString(bucket, 'id') ??
        `${groupName ?? 'antigravity'}:${readString(bucket, 'window') ?? 'unknown'}`;
      groupWindows.push({
        id,
        label: `${groupPrefix}${label}`,
        utilization: clampPercent((1 - clampedRemaining) * 100),
        resetsAt: toEpochMs(bucket['reset_time']),
        windowMins: mins,
      });
    }

    // Show shorter windows first (5 小时 before 每周), matching Claude & Codex.
    groupWindows.sort((a, b) => (a.windowMins ?? Number.MAX_SAFE_INTEGER) - (b.windowMins ?? Number.MAX_SAFE_INTEGER));
    windows.push(...groupWindows);
  }
  return windows;
}

/**
 * Runtimes with no subscription surface at all. DeepSeek Harness is configured
 * with an API key (`/user/balance` reports money, not a rolling window) and
 * the in-process builtin runtime talks to `providers.json` API keys.
 */
export function unsupportedQuota(
  runtime: string,
  billing: QuotaBilling,
  reason: string,
): RuntimeQuotaDto {
  return emptyQuota(runtime, billing, reason);
}
