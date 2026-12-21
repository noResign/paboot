import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => ({
  request: vi.fn(),
  close: vi.fn(),
  runExecutable: vi.fn(),
}));

vi.mock('../src/runtimes/codex/rpc', () => ({
  initializeCodexAppServer: vi.fn(async () => ({})),
  spawnCodexAppServer: vi.fn(() => ({ request: rpc.request, close: rpc.close })),
}));

vi.mock('../src/platform/executable', () => ({
  runExecutable: rpc.runExecutable,
}));

import {
  claudeCustomRoute,
  codexCustomRoute,
  parseAntigravityQuotaOutput,
  probeAntigravityQuota,
  probeClaudeQuota,
  probeCodexQuota,
  unsupportedQuota,
  windowLabel,
} from '../src/runtimes/quota';
import { createRegistry } from '../src/runtimes/registry';

const homes: string[] = [];

/** A throwaway `$HOME` holding one runtime's credential file. */
function fakeHome(relPath: string, contents: unknown): string {
  const root = mkdtempSync(join(tmpdir(), 'paboot-quota-'));
  homes.push(root);
  const path = join(root, relPath);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, JSON.stringify(contents));
  return root;
}

beforeEach(() => {
  rpc.request.mockReset();
  rpc.close.mockReset().mockResolvedValue(undefined);
  rpc.runExecutable.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const root of homes.splice(0)) rmSync(root, { recursive: true, force: true });
});

function mockFetch(status: number, body: unknown): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status })),
  );
}

describe('probeClaudeQuota', () => {
  it('reports api_key billing when ANTHROPIC_API_KEY is set and never calls the endpoint', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const quota = await probeClaudeQuota({ ANTHROPIC_API_KEY: 'sk-test' });
    expect(quota.billing).toBe('api_key');
    expect(quota.supported).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('reports not_logged_in when there is no credential file', async () => {
    const home = fakeHome('empty/.keep', {});
    const quota = await probeClaudeQuota({ CLAUDE_CONFIG_DIR: join(home, 'empty'), ANTHROPIC_API_KEY: '' });
    expect(quota.supported).toBe(false);
    expect(quota.reason).toBe('not_logged_in');
  });

  it('reads the usage endpoint and maps the generic limits array', async () => {
    const home = fakeHome('claude/.credentials.json', {
      claudeAiOauth: {
        accessToken: 'tok',
        expiresAt: Date.now() + 60_000,
        subscriptionType: 'max',
      },
    });
    mockFetch(200, {
      five_hour: { utilization: 35, resets_at: '2030-01-01T00:00:00+00:00' },
      limits: [
        { kind: 'session', percent: 35, resets_at: '2030-01-01T00:00:00+00:00' },
        { kind: 'weekly_all', percent: 14, resets_at: '2030-01-08T00:00:00+00:00' },
        {
          kind: 'weekly_scoped',
          percent: 39,
          resets_at: '2030-01-05T00:00:00+00:00',
          scope: { model: { display_name: 'Sonnet' } },
        },
        // Unknown/non-window kinds (e.g. extra_usage) are ignored instead of
        // being mislabeled as a weekly model bucket.
        { kind: 'extra_usage', percent: 80, resets_at: null },
      ],
    });

    const quota = await probeClaudeQuota({ CLAUDE_CONFIG_DIR: join(home, 'claude') });

    expect(quota.billing).toBe('subscription');
    expect(quota.supported).toBe(true);
    expect(quota.planType).toBe('max');
    expect(quota.windows.map((w) => [w.label, w.utilization, w.windowMins])).toEqual([
      ['5 小时', 35, 300],
      ['每周', 14, 10_080],
      ['每周 · Sonnet', 39, 10_080],
    ]);
    expect(quota.windows[0]?.resetsAt).toBe(Date.parse('2030-01-01T00:00:00+00:00'));
  });

  it('falls back to the legacy flat buckets when limits[] is absent', async () => {
    const home = fakeHome('claude/.credentials.json', {
      claudeAiOauth: { accessToken: 'tok', expiresAt: Date.now() + 60_000 },
    });
    mockFetch(200, {
      five_hour: { utilization: 12.34, resets_at: '2030-01-01T00:00:00+00:00' },
      seven_day: { utilization: 50, resets_at: null },
    });

    const quota = await probeClaudeQuota({ CLAUDE_CONFIG_DIR: join(home, 'claude') });

    expect(quota.windows.map((w) => [w.id, w.utilization])).toEqual([
      ['five_hour', 12.3],
      ['seven_day', 50],
    ]);
    expect(quota.windows[1]?.resetsAt).toBeNull();
  });

  it('degrades to an unsupported snapshot instead of throwing on a 401', async () => {
    const home = fakeHome('claude/.credentials.json', {
      claudeAiOauth: { accessToken: 'tok', expiresAt: Date.now() + 60_000 },
    });
    mockFetch(401, {});
    const quota = await probeClaudeQuota({ CLAUDE_CONFIG_DIR: join(home, 'claude') });
    expect(quota.supported).toBe(false);
    expect(quota.reason).toBe('token_expired');
    expect(quota.error).toBe('HTTP 401');
  });

  it('does not call out when the cached token already expired', async () => {
    const home = fakeHome('claude/.credentials.json', {
      claudeAiOauth: { accessToken: 'tok', expiresAt: Date.now() - 1000, subscriptionType: 'pro' },
    });
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const quota = await probeClaudeQuota({ CLAUDE_CONFIG_DIR: join(home, 'claude') });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(quota.reason).toBe('token_expired');
    expect(quota.planType).toBe('pro');
  });
});

describe('probeCodexQuota', () => {
  it('reports api_key billing for an API-key login and never spawns the app-server', async () => {
    const home = fakeHome('codex/auth.json', { auth_mode: 'apikey', OPENAI_API_KEY: 'sk-test' });
    const quota = await probeCodexQuota({ bin: 'codex', env: { CODEX_HOME: join(home, 'codex') } });
    expect(quota.billing).toBe('api_key');
    expect(quota.supported).toBe(false);
    expect(rpc.request).not.toHaveBeenCalled();
  });

  it('maps the ChatGPT rate-limit windows from account/rateLimits/read', async () => {
    const home = fakeHome('codex/auth.json', { auth_mode: 'chatgpt', tokens: { access_token: 't' } });
    rpc.request.mockResolvedValue({
      rateLimitsByLimitId: {
        codex: {
          planType: 'plus',
          primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1_900_000_000 },
          secondary: { usedPercent: 7, windowDurationMins: 10_080, resetsAt: 1_900_500_000 },
        },
      },
    });

    const quota = await probeCodexQuota({ bin: 'codex', env: { CODEX_HOME: join(home, 'codex') } });

    expect(rpc.request).toHaveBeenCalledWith('account/rateLimits/read', {}, expect.any(Number));
    expect(quota.supported).toBe(true);
    expect(quota.planType).toBe('plus');
    expect(quota.windows.map((w) => [w.label, w.utilization, w.resetsAt])).toEqual([
      ['5 小时', 42, 1_900_000_000_000],
      ['每周', 7, 1_900_500_000_000],
    ]);
  });

  it('treats an empty OPENAI_API_KEY env var as absent instead of an API-key login', async () => {
    const home = fakeHome('codex/auth.json', { tokens: { access_token: 't' } });
    rpc.request.mockResolvedValue({
      rateLimits: { primary: { usedPercent: 10, windowDurationMins: 300 } },
    });
    const quota = await probeCodexQuota({
      bin: 'codex',
      env: { CODEX_HOME: join(home, 'codex'), OPENAI_API_KEY: '   ' },
    });
    expect(quota.billing).toBe('subscription');
    expect(quota.supported).toBe(true);
  });

  it('falls back to the single rateLimits snapshot and survives a transport error', async () => {
    const home = fakeHome('codex/auth.json', { auth_mode: 'chatgpt', tokens: { access_token: 't' } });
    rpc.request.mockResolvedValueOnce({
      rateLimits: { primary: { usedPercent: 90, windowDurationMins: 300 } },
    });
    const first = await probeCodexQuota({ bin: 'codex', env: { CODEX_HOME: join(home, 'codex') } });
    expect(first.windows.map((w) => w.utilization)).toEqual([90]);

    rpc.request.mockRejectedValueOnce(new Error('failed to fetch codex rate limits'));
    const second = await probeCodexQuota({ bin: 'codex', env: { CODEX_HOME: join(home, 'codex') } });
    expect(second.supported).toBe(false);
    expect(second.reason).toBe('fetch_failed');
    expect(second.billing).toBe('subscription');
  });
});

describe('probeAntigravityQuota', () => {
  it('parses multi-group agy usage --json output with shorter windows first', async () => {
    rpc.runExecutable.mockResolvedValue({
      ok: true,
      exitCode: 0,
      stdout: JSON.stringify({
        status: 'SUCCESS',
        command: {
          name: 'usage',
          data: {
            groups: [
              {
                name: 'Gemini Models',
                buckets: [
                  {
                    id: 'gemini-weekly',
                    name: 'Weekly Limit Remaining',
                    window: 'weekly',
                    remaining_fraction: 0.634,
                    reset_time: '2026-12-25T08:31:00Z',
                  },
                  {
                    id: 'gemini-5h',
                    name: 'Five Hour Limit Remaining',
                    window: '5h',
                    remaining_fraction: 0.924,
                    reset_time: '2026-12-21T18:03:35Z',
                  },
                ],
              },
              {
                name: 'Claude and GPT models',
                buckets: [
                  {
                    id: '3p-weekly',
                    name: 'Weekly Limit Remaining',
                    window: 'weekly',
                    remaining_fraction: 0.686,
                    reset_time: '2026-12-26T05:17:26Z',
                  },
                  {
                    id: '3p-5h',
                    name: 'Five Hour Limit Remaining',
                    window: '5h',
                    remaining_fraction: 1,
                  },
                ],
              },
            ],
          },
        },
      }),
      stderr: '',
    });

    const quota = await probeAntigravityQuota({ bin: 'agy', env: {} });

    expect(rpc.runExecutable).toHaveBeenCalledWith(
      'agy',
      ['usage', '--json'],
      expect.objectContaining({ timeoutMs: 25_000 }),
    );
    expect(quota.billing).toBe('subscription');
    expect(quota.supported).toBe(true);
    expect(quota.windows.map((w) => [w.id, w.label, w.utilization, w.windowMins])).toEqual([
      ['gemini-5h', 'Gemini 5 小时', 7.6, 300],
      ['gemini-weekly', 'Gemini 每周', 36.6, 10_080],
      ['3p-5h', 'Claude/GPT 5 小时', 0, 300],
      ['3p-weekly', 'Claude/GPT 每周', 31.4, 10_080],
    ]);
    expect(quota.windows[0]?.resetsAt).toBe(Date.parse('2026-12-21T18:03:35Z'));
    expect(quota.windows[2]?.resetsAt).toBeNull();
  });

  it('omits the group prefix when agy reports only one group', () => {
    const windows = parseAntigravityQuotaOutput({
      command: {
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                { id: 'gemini-5h', window: '5h', remaining_fraction: 0.5 },
              ],
            },
          ],
        },
      },
    });
    expect(windows.map((w) => [w.label, w.utilization])).toEqual([['5 小时', 50]]);
  });

  it('reports not_logged_in when agy asks to sign in, and fetch_failed on other errors', async () => {
    rpc.runExecutable.mockResolvedValueOnce({
      ok: false,
      exitCode: 1,
      stdout: '',
      stderr: 'Error: not logged in. Run `agy login` first.',
    });
    const unauth = await probeAntigravityQuota({ bin: 'agy', env: {} });
    expect(unauth.billing).toBe('none');
    expect(unauth.supported).toBe(false);
    expect(unauth.reason).toBe('not_logged_in');

    rpc.runExecutable.mockResolvedValueOnce({
      ok: false,
      exitCode: null,
      stdout: '',
      stderr: '',
      error: 'timed out',
    });
    const failed = await probeAntigravityQuota({ bin: 'agy', env: {} });
    expect(failed.supported).toBe(false);
    expect(failed.reason).toBe('fetch_failed');
    expect(failed.error).toBe('timed out');
  });
});

describe('windowLabel', () => {
  it('names the common windows in the UI vocabulary', () => {
    expect(windowLabel(300)).toBe('5 小时');
    expect(windowLabel(10_080)).toBe('每周');
    expect(windowLabel(43_200)).toBe('每月');
    expect(windowLabel(1_440)).toBe('1 天');
    expect(windowLabel(null)).toBe('额度');
  });
});

describe('unsupportedQuota', () => {
  it('reports an API-key runtime without data', () => {
    expect(unsupportedQuota('deepseek', 'api_key', 'api_key')).toEqual({
      runtime: 'deepseek',
      billing: 'api_key',
      supported: false,
      reason: 'api_key',
      planType: null,
      windows: [],
      fetchedAt: null,
      error: null,
    });
  });
});

describe('claudeCustomRoute', () => {
  it('detects a key or auth token on the process env', () => {
    expect(claudeCustomRoute({ ANTHROPIC_API_KEY: 'sk-test' })).toBe('api_key');
    expect(claudeCustomRoute({ ANTHROPIC_AUTH_TOKEN: 'tok' })).toBe('api_key');
  });

  it('detects a key, gateway base URL and custom model in settings.json', () => {
    const keyed = fakeHome(
      'claude/settings.json',
      { env: { ANTHROPIC_AUTH_TOKEN: 'tok' } },
    );
    expect(claudeCustomRoute({ CLAUDE_CONFIG_DIR: join(keyed, 'claude') })).toBe('api_key');

    const gateway = fakeHome(
      'claude/settings.json',
      { env: { ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic' } },
    );
    expect(claudeCustomRoute({ CLAUDE_CONFIG_DIR: join(gateway, 'claude') })).toBe('custom_provider');

    const model = fakeHome(
      'claude/settings.json',
      { env: { ANTHROPIC_MODEL: 'deepseek-flash[1m]' } },
    );
    expect(claudeCustomRoute({ CLAUDE_CONFIG_DIR: join(model, 'claude') })).toBe('custom_model');

    for (const key of [
      'ANTHROPIC_DEFAULT_OPUS_MODEL',
      'ANTHROPIC_DEFAULT_SONNET_MODEL',
      'ANTHROPIC_DEFAULT_HAIKU_MODEL',
    ]) {
      const aliasHome = fakeHome('claude/settings.json', { env: { [key]: 'deepseek-chat' } });
      expect(claudeCustomRoute({ CLAUDE_CONFIG_DIR: join(aliasHome, 'claude') })).toBe('custom_model');
    }
  });

  it('treats the real Anthropic endpoint and Claude models (including context suffixes) as a subscription', () => {
    const home = fakeHome(
      'claude/settings.json',
      {
        env: {
          ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
          ANTHROPIC_MODEL: 'opus[1m]',
          ANTHROPIC_SMALL_FAST_MODEL: 'haiku',
          ANTHROPIC_DEFAULT_SONNET_MODEL: 'sonnet',
        },
      },
    );
    expect(claudeCustomRoute({ CLAUDE_CONFIG_DIR: join(home, 'claude') })).toBeNull();
  });

  it('flags Bedrock/Vertex/Foundry toggles as a custom provider', () => {
    const emptyDir = join(fakeHome('empty/.keep', {}), 'empty');
    expect(claudeCustomRoute({ CLAUDE_CONFIG_DIR: emptyDir, CLAUDE_CODE_USE_BEDROCK: '1' })).toBe(
      'custom_provider',
    );
    expect(claudeCustomRoute({ CLAUDE_CONFIG_DIR: emptyDir, CLAUDE_CODE_USE_VERTEX: 'true' })).toBe(
      'custom_provider',
    );
    expect(claudeCustomRoute({ CLAUDE_CONFIG_DIR: emptyDir, CLAUDE_CODE_USE_BEDROCK: '0' })).toBeNull();
  });

  it('skips the network entirely for a custom route', async () => {
    const home = fakeHome('claude/.credentials.json', {
      claudeAiOauth: { accessToken: 'tok', expiresAt: Date.now() + 60_000 },
    });
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const quota = await probeClaudeQuota({
      CLAUDE_CONFIG_DIR: join(home, 'claude'),
      ANTHROPIC_API_KEY: 'sk-test',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(quota.billing).toBe('api_key');
    expect(quota.supported).toBe(false);
  });
});

describe('codexCustomRoute', () => {
  it('flags a third-party model_provider in config.toml', () => {
    const home = fakeHome('codex/config.toml', {});
    writeFileSync(
      join(home, 'codex', 'config.toml'),
      'model = "deepseek-flash"\nmodel_provider = "deepseek"\n\n[model_providers.deepseek]\nbase_url = "https://api.deepseek.com/v1"\n',
    );
    expect(codexCustomRoute({ CODEX_HOME: join(home, 'codex') })).toBe('custom_provider');
  });

  it('does not mistake a table key for the top-level provider', () => {
    const home = fakeHome('codex/config.toml', {});
    writeFileSync(
      join(home, 'codex', 'config.toml'),
      'model = "gpt-5"\n\n[model_providers.openai]\nmodel_provider = "something"\n',
    );
    expect(codexCustomRoute({ CODEX_HOME: join(home, 'codex') })).toBeNull();
  });

  it('accepts the built-in openai provider and a missing config, and flags custom OPENAI_BASE_URL', () => {
    const home = fakeHome('codex/config.toml', {});
    writeFileSync(join(home, 'codex', 'config.toml'), 'model_provider = "openai"\n');
    expect(codexCustomRoute({ CODEX_HOME: join(home, 'codex') })).toBeNull();
    expect(codexCustomRoute({ CODEX_HOME: join(home, 'missing') })).toBeNull();
    expect(
      codexCustomRoute({
        CODEX_HOME: join(home, 'missing'),
        OPENAI_BASE_URL: 'https://api.openai.com/v1',
      }),
    ).toBeNull();
    expect(
      codexCustomRoute({
        CODEX_HOME: join(home, 'missing'),
        OPENAI_BASE_URL: 'https://relay.example.com/v1',
      }),
    ).toBe('custom_provider');
  });

  it('answers api_key without spawning the app-server for a custom provider', async () => {
    const home = fakeHome('codex/auth.json', { auth_mode: 'chatgpt', tokens: { access_token: 't' } });
    writeFileSync(join(home, 'codex', 'config.toml'), 'model_provider = "deepseek"\n');
    const quota = await probeCodexQuota({ bin: 'codex', env: { CODEX_HOME: join(home, 'codex') } });
    expect(quota.billing).toBe('api_key');
    expect(quota.reason).toBe('custom_provider');
    expect(quota.supported).toBe(false);
    expect(rpc.request).not.toHaveBeenCalled();
  });
});

describe('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', () => {
  it('respects the CLI opt-out for non-conversation traffic', async () => {
    const home = fakeHome('claude/.credentials.json', {
      claudeAiOauth: { accessToken: 'tok', expiresAt: Date.now() + 60_000 },
    });
    writeFileSync(
      join(home, 'claude', 'settings.json'),
      JSON.stringify({ env: { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' } }),
    );
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const quota = await probeClaudeQuota({ CLAUDE_CONFIG_DIR: join(home, 'claude') });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(quota.reason).toBe('disabled');
    expect(quota.billing).toBe('subscription');
    expect(quota.supported).toBe(false);
  });
});

describe('Registry.quota refresh concurrency', () => {
  it('prevents a stale pre-refresh probe from overwriting the newer snapshot or clearing its in-flight slot', async () => {
    const home = fakeHome('claude/.credentials.json', {
      claudeAiOauth: { accessToken: 'tok', expiresAt: Date.now() + 60_000 },
    });
    const env = { CLAUDE_CONFIG_DIR: join(home, 'claude') };

    const resolvers: Array<(value: Response) => void> = [];
    const fetchSpy = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    vi.stubGlobal('fetch', fetchSpy);

    const registry = createRegistry();
    const first = registry.quota('claude', env);
    await vi.waitFor(() => expect(resolvers).toHaveLength(1));

    // User forces a refresh while the first probe is still in flight.
    registry.invalidateQuota('claude');
    const second = registry.quota('claude', env);
    await vi.waitFor(() => expect(resolvers).toHaveLength(2));

    // The newer probe finishes first with fresh data (utilization = 10).
    resolvers[1]!(
      new Response(JSON.stringify({ five_hour: { utilization: 10, resets_at: null } }), { status: 200 }),
    );
    const fresh = await second;
    expect(fresh?.windows[0]?.utilization).toBe(10);

    // The older probe finishes later with stale data (utilization = 90).
    resolvers[0]!(
      new Response(JSON.stringify({ five_hour: { utilization: 90, resets_at: null } }), { status: 200 }),
    );
    await first;

    // Cache must still hold the fresh snapshot, not the stale one.
    const cached = await registry.quota('claude', env);
    expect(cached?.windows[0]?.utilization).toBe(10);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('does not let a stale probe delete a newer in-flight probe on completion', async () => {
    const home = fakeHome('claude/.credentials.json', {
      claudeAiOauth: { accessToken: 'tok', expiresAt: Date.now() + 60_000 },
    });
    const env = { CLAUDE_CONFIG_DIR: join(home, 'claude') };

    const resolvers: Array<(value: Response) => void> = [];
    const fetchSpy = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    vi.stubGlobal('fetch', fetchSpy);

    const registry = createRegistry();
    const first = registry.quota('claude', env);
    await vi.waitFor(() => expect(resolvers).toHaveLength(1));

    registry.invalidateQuota('claude');
    const second = registry.quota('claude', env);
    await vi.waitFor(() => expect(resolvers).toHaveLength(2));

    // Old probe finishes while the new probe is STILL in flight.
    resolvers[0]!(
      new Response(JSON.stringify({ five_hour: { utilization: 90, resets_at: null } }), { status: 200 }),
    );
    await first;

    // A third caller arriving now must deduplicate onto `second`, not spawn a 3rd fetch.
    const third = registry.quota('claude', env);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    resolvers[1]!(
      new Response(JSON.stringify({ five_hour: { utilization: 25, resets_at: null } }), { status: 200 }),
    );
    expect((await second)?.windows[0]?.utilization).toBe(25);
    expect((await third)?.windows[0]?.utilization).toBe(25);
  });
});
