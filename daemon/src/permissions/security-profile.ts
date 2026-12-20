import type { ProductPermissionMode } from './permission-mode.js';
import { parseInboundPermissionMode, PRODUCT_PERMISSION_MODES } from './permission-mode.js';

/**
 * The two explicit bypass switches, kept per profile. This is the only config
 * shape the permission gate needs; no separate "resolved policy" type.
 */
export interface SecurityProfileConfig {
  securityProfile: 'local' | 'server-strict';
  allowLocalBypass: boolean;
  allowServerBypass: boolean;
}

/**
 * Partial test contexts (and older call sites) may omit `builtinConfig`; the
 * product default is the local profile, which allows bypass.
 */
export const DEFAULT_SECURITY_PROFILE: SecurityProfileConfig = {
  securityProfile: 'local',
  allowLocalBypass: true,
  allowServerBypass: false,
};

/** Only the flag for the active profile applies. */
export function allowBypassFor(config: SecurityProfileConfig): boolean {
  return config.securityProfile === 'local'
    ? config.allowLocalBypass
    : config.allowServerBypass;
}

export function isBypassAllowed(config: SecurityProfileConfig | undefined | null): boolean {
  return allowBypassFor(config ?? DEFAULT_SECURITY_PROFILE);
}

/**
 * One gate for every runtime and every API that can hand out `bypass`.
 *
 * `server-strict` defaults to disallowing bypass, but `allowServerBypass: true`
 * is an explicit admin override (some servers really do want full access).
 * Without the override, bypass is downgraded to `auto` so routine dev stays
 * smooth while dangerous/irreversible commands and high-impact MCPs still
 * require approval.
 */
export function resolveEffectivePermissionMode(
  requested: ProductPermissionMode,
  config?: SecurityProfileConfig | null,
): ProductPermissionMode {
  if (requested === 'bypass' && !isBypassAllowed(config)) return 'auto';
  return requested;
}

/**
 * The stricter of two modes.
 *
 * An agent's own ceiling and the session's mode both apply, and neither may
 * widen the other: `readOnly < auto < bypass`, so the lower value wins. A
 * room that was opened in "readOnly" must not silently become "bypass" because a
 * loose agent joined it, and an agent that declares itself `readOnly` must not be
 * loosened by a room someone else configured.
 */
export function stricterPermissionMode(
  a: ProductPermissionMode,
  b: ProductPermissionMode,
): ProductPermissionMode {
  const rank = (mode: ProductPermissionMode): number => PRODUCT_PERMISSION_MODES.indexOf(mode);
  return rank(a) <= rank(b) ? a : b;
}

/** Same gate for a raw stored mode that may be legacy/invalid (fail-closed to `auto`). */
export function resolveEffectiveStoredPermissionMode(
  mode: string,
  config?: SecurityProfileConfig | null,
): ProductPermissionMode {
  const parsed = parseInboundPermissionMode(mode) ?? 'auto';
  return resolveEffectivePermissionMode(parsed, config);
}
