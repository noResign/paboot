import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { runExecutable, type CommandResult } from '../../platform/executable.js';
import type { RuntimeCapabilities, RuntimeDetection } from '../types.js';

/** The Antigravity CLI, found through the daemon's PATH like `claude`/`codex`/`dsh`. */
export const ANTIGRAVITY_BIN = 'agy';

function run(
  bin: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs = 15_000,
): Promise<CommandResult> {
  return runExecutable(bin, args, { env, timeoutMs });
}

function parseVersion(stdout: string): string | null {
  const m = /(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/.exec(stdout);
  return m ? m[1] : null;
}

/**
 * `RuntimeCapabilities` describes the Claude argv contract (which flags the
 * adapter may pass). Antigravity is driven over ACP (`agy acp`), so every argv
 * flag is false; only `imageInput` is advertised because ACP supports image
 * prompt blocks (and the actual session still checks `promptCapabilities.image`).
 */
const NO_CAPABILITIES: RuntimeCapabilities = {
  partialMessages: false,
  inputStreamJson: false,
  resume: false,
  sessionId: false,
  addDir: false,
  permissionHook: false,
  effort: false,
  mcpConfig: false,
  nativeSystemPrompt: false,
  imageInput: true,
};

function antigravityCliHome(env: NodeJS.ProcessEnv): string {
  const configured = env['ANTIGRAVITY_HOME']?.trim();
  if (!configured) return join(homedir(), '.gemini', 'antigravity-cli');
  if (configured === '~') return homedir();
  if (configured.startsWith('~/')) return join(homedir(), configured.slice(2));
  return configured;
}

/**
 * Best-effort auth probe. Antigravity CLI caches Google account OAuth tokens or
 * accepts `GEMINI_API_KEY` / GCP credentials. Missing local files are reported
 * as unknown (`null`) rather than `false` because credentials may live in the
 * OS keychain or be supplied by enterprise SSO.
 */
function detectAuth(env: NodeJS.ProcessEnv): boolean | null {
  if (env['GEMINI_API_KEY']?.trim() || env['GOOGLE_API_KEY']?.trim()) return true;
  try {
    const cliHome = antigravityCliHome(env);
    if (existsSync(join(cliHome, 'settings.json'))) return true;
    if (existsSync(join(homedir(), '.gemini', 'antigravity'))) return true;
  } catch {
    // Unreadable config directory is not evidence either way.
  }
  return null;
}

/**
 * Probe the `agy` CLI via `--version`. Never spawns `agy acp` during detection
 * so probing stays fast and side-effect free.
 */
export async function detectAntigravity(
  bin: string,
  env: NodeJS.ProcessEnv,
): Promise<RuntimeDetection> {
  const base = { id: 'antigravity', name: 'Antigravity', bin };

  const versionRes = await run(bin, ['--version'], env);
  if (!versionRes.ok) {
    return {
      ...base,
      available: false,
      version: null,
      authed: null,
      capabilities: NO_CAPABILITIES,
      models: [],
      error:
        versionRes.stderr.trim() ||
        `agy not found (${bin}); install Antigravity CLI and authenticate with \`agy\` or \`agy acp --login\`${
          versionRes.error ? ` (${versionRes.error})` : ''
        }`,
    };
  }

  return {
    ...base,
    available: true,
    version: parseVersion(versionRes.stdout) ?? parseVersion(versionRes.stderr),
    authed: detectAuth(env),
    capabilities: NO_CAPABILITIES,
    // Registry serves the catalogue through `listAntigravityModels`.
    models: [],
    error: null,
  };
}
