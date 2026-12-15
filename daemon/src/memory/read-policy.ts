import type { MemorySettingsRow, WorkspaceRow } from '../db/db.js';
import { effectiveMemorySettings, type MemoryProfileMode } from './settings.js';
import type { MemoryItem, MemoryScope, Sensitivity } from './types.js';

export interface ReadScope {
  scope: MemoryScope;
  /**
   * Whether `private` items from this scope are readable. Cross-workspace
   * reads are normal-only; `secret` is never readable anywhere.
   */
  includePrivate: boolean;
}

export interface MemoryReadPolicy {
  scopes: ReadScope[];
  profileMode: MemoryProfileMode;
  includesUser: boolean;
}

export interface ReadPolicyInput {
  workspace: WorkspaceRow;
  workspaces: readonly WorkspaceRow[];
  getSettings(workspaceId: string): MemorySettingsRow | undefined;
}

/**
 * Memory v2 read composition:
 *  - disabled workspace → own workspace scope only (for UI inspection & forget)
 *  - `dev` (enabled)    → optional `user` (`portable` only, default `off`) + own workspace
 *  - `life` (enabled)   → `user` (`portable` or `full`) + life workspace + `life_readable=1` dev workspaces
 */
export function resolveReadPolicy(input: ReadPolicyInput): MemoryReadPolicy {
  const { workspace } = input;
  const own = effectiveMemorySettings(workspace, input.getSettings(workspace.id));
  if (!own.enabled) {
    return {
      scopes: [{ scope: `workspace:${workspace.id}`, includePrivate: true }],
      profileMode: 'off',
      includesUser: false,
    };
  }

  if (workspace.family === 'dev') {
    const scopes: ReadScope[] = [];
    const includePortableUser = own.profileMode === 'portable';
    if (includePortableUser) {
      scopes.push({ scope: 'user', includePrivate: false });
    }
    scopes.push({ scope: `workspace:${workspace.id}`, includePrivate: true });
    return {
      scopes,
      profileMode: includePortableUser ? 'portable' : 'off',
      includesUser: includePortableUser,
    };
  }

  const profileMode = own.profileMode;
  const scopes: ReadScope[] = [];
  if (profileMode !== 'off') {
    scopes.push({ scope: 'user', includePrivate: profileMode === 'full' });
  }
  scopes.push({ scope: `workspace:${workspace.id}`, includePrivate: true });
  for (const candidate of input.workspaces) {
    if (candidate.id === workspace.id || candidate.family !== 'dev') continue;
    if (candidate.life_readable !== 1 || candidate.enabled !== 1) continue;
    const settings = effectiveMemorySettings(candidate, input.getSettings(candidate.id));
    if (!settings.enabled) continue;
    scopes.push({ scope: `workspace:${candidate.id}`, includePrivate: false });
  }
  return { scopes, profileMode, includesUser: profileMode !== 'off' };
}

/** Explicit `scope=user` reads (operator / CLI). */
export function userReadPolicy(): MemoryReadPolicy {
  return {
    scopes: [{ scope: 'user', includePrivate: true }],
    profileMode: 'full',
    includesUser: true,
  };
}

export function scopeAllowsSensitivity(
  policy: MemoryReadPolicy,
  scope: MemoryScope,
  sensitivity: Sensitivity,
): boolean {
  if (sensitivity === 'secret') return false;
  const readScope = policy.scopes.find((item) => item.scope === scope);
  if (!readScope) return false;
  return readScope.includePrivate || sensitivity === 'normal';
}

export function itemAllowed(item: MemoryItem, policy: MemoryReadPolicy): boolean {
  if (item.status !== 'active') return false;
  if (!scopeAllowsSensitivity(policy, item.scope, item.sensitivity)) return false;
  if (item.scope === 'user') {
    if (policy.profileMode === 'off') return false;
    if (policy.profileMode === 'portable') return item.shareClass === 'portable';
  }
  return true;
}
