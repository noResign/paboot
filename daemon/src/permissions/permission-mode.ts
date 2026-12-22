import type { Config } from '../app/config.js';
import type { Db } from '../db/db.js';

export const PRODUCT_PERMISSION_MODES = ['readOnly', 'auto', 'bypass'] as const;
export type ProductPermissionMode = (typeof PRODUCT_PERMISSION_MODES)[number];

const PERMISSION_RANK: Record<ProductPermissionMode, number> = {
  readOnly: 0,
  auto: 1,
  bypass: 2,
};

/** Return whichever mode is stricter (lower privilege). */
export function stricterPermissionMode(
  a: ProductPermissionMode,
  b: ProductPermissionMode,
): ProductPermissionMode {
  return PERMISSION_RANK[a] <= PERMISSION_RANK[b] ? a : b;
}

export const SETTING_DEFAULT_PERMISSION_MODE = 'default_permission_mode';

export function isProductPermissionMode(value: unknown): value is ProductPermissionMode {
  return typeof value === 'string' && (PRODUCT_PERMISSION_MODES as readonly string[]).includes(value);
}

/**
 * Parse an inbound permission mode from HTTP clients (supporting both current
 * modes `readOnly | auto | bypass` and older clients sending legacy `ask` /
 * `acceptEdits` / `default` / `plan` / `bypassPermissions`).
 *
 * Returns `null` for genuinely invalid values so routes reject with 400 and
 * never silently escalate permissions.
 */
export function parseInboundPermissionMode(value: unknown): ProductPermissionMode | null {
  if (typeof value !== 'string') return null;
  if (value === 'readOnly' || value === 'auto' || value === 'bypass') return value;
  if (value === 'ask' || value === 'acceptEdits' || value === 'default') return 'auto';
  if (value === 'plan') return 'readOnly';
  if (value === 'bypassPermissions') return 'bypass';
  return null;
}

/** Map a stored or env permission mode string to one of the three product modes. */
export function fromLegacyPermissionMode(mode: string): ProductPermissionMode {
  if (mode === 'bypassPermissions' || mode === 'bypass') return 'bypass';
  if (mode === 'readOnly' || mode === 'plan') return 'readOnly';
  return 'auto';
}

/** Map the product mode to Claude Code's `--permission-mode` value. */
export function toClaudePermissionMode(mode: ProductPermissionMode): string {
  if (mode === 'bypass') return 'bypassPermissions';
  if (mode === 'auto') return 'acceptEdits';
  return 'default';
}

export function getDefaultPermissionMode(db: Db, config: Config): ProductPermissionMode {
  const saved = db.misc.getSetting(SETTING_DEFAULT_PERMISSION_MODE);
  if (isProductPermissionMode(saved)) return saved;
  return fromLegacyPermissionMode(config.permissionMode);
}
