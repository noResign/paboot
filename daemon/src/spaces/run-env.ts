import path from 'node:path';

import type { SpaceRegistry } from './registry.js';

/**
 * Environment for one run in a built-in space that ships commands.
 *
 * The space bin directory is **appended** to PATH, never prepended, so shipped
 * commands can never shadow system ones. The value is handed to the spawned
 * runtime only: the daemon's own `process.env`, the operator's shell profile
 * and other sessions are untouched, so the injection disappears with the run.
 */
export function spaceRunEnv(
  spaces: SpaceRegistry | undefined,
  templateKey: string | null | undefined,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv | undefined {
  const bin = spaces?.binFor(templateKey);
  if (!bin) return undefined;
  const env = { ...baseEnv };
  // Windows commonly spells the key `Path`; update the existing spelling
  // instead of adding a second, case-variant `PATH`.
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  const current = env[pathKey] ?? '';
  env[pathKey] = current ? `${current}${path.delimiter}${bin}` : bin;
  return env;
}
