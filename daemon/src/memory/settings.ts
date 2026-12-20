import type { MemorySettingsRow, WorkspaceRow } from '../db/db.js';

export type MemoryProfileMode = 'off' | 'portable' | 'full';

export interface EffectiveMemorySettings {
  enabled: boolean;
  injectionEnabled: boolean;
  providerOverride: string | null;
  /**
   * `life`: `'off' | 'portable' | 'full'` (default `'portable'`).
   * `dev`:  `'off' | 'portable'` (default `'off'`, isolated until opted in).
   */
  profileMode: MemoryProfileMode;
  /** Only meaningful for dev; undefined for life. */
  lifeReadable?: boolean;
}

export function isMemoryProfileMode(value: unknown): value is MemoryProfileMode {
  return value === 'off' || value === 'portable' || value === 'full';
}

export function isWorkspaceProfileModeAllowed(
  family: string,
  value: unknown,
): value is MemoryProfileMode {
  if (!isMemoryProfileMode(value)) return false;
  if (family !== 'life' && value === 'full') return false;
  return true;
}

/**
 * Product defaults (Memory v2):
 *  - Every workspace (`life` and `dev`) starts with `enabled = false` so memory
 *    never captures pending sources or spends extraction tokens until the user
 *    explicitly turns memory on for that workspace.
 *  - Once enabled: `life` defaults to `profileMode = 'portable'`, while `dev`
 *    stays isolated (`profileMode = 'off'`, `lifeReadable = false`) until opted in.
 */
export function effectiveMemorySettings(
  workspace: WorkspaceRow,
  row: MemorySettingsRow | undefined,
): EffectiveMemorySettings {
  const life = workspace.family === 'life';
  const storedMode = workspace.profile_mode;
  const profileMode: MemoryProfileMode = life
    ? isMemoryProfileMode(storedMode)
      ? storedMode
      : 'portable'
    : storedMode === 'portable'
      ? 'portable'
      : 'off';

  return {
    enabled: row ? row.enabled === 1 : false,
    injectionEnabled: row ? row.injection_enabled === 1 : true,
    providerOverride: row?.provider_override ?? null,
    profileMode,
    ...(life ? {} : { lifeReadable: workspace.life_readable === 1 }),
  };
}

export function isMemoryEnabled(
  workspace: WorkspaceRow,
  row: MemorySettingsRow | undefined,
): boolean {
  return effectiveMemorySettings(workspace, row).enabled;
}

export function isMemoryInjectionEnabled(
  workspace: WorkspaceRow,
  row: MemorySettingsRow | undefined,
): boolean {
  const settings = effectiveMemorySettings(workspace, row);
  return settings.enabled && settings.injectionEnabled;
}
