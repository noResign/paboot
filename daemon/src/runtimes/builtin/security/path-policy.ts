import fs from 'node:fs';
import path from 'node:path';

import { isSensitivePath as isSensitiveCredentialPath } from '../../../permissions/sensitive-paths.js';
import type { PathCapability, ResolvedPathPolicy } from '../types.js';

export class PathPolicyError extends Error {
  constructor(
    message: string,
    readonly code:
      | 'invalid_path'
      | 'denied_root'
      | 'outside_allowed_roots'
      | 'capability_denied'
      | 'symlink_escape',
  ) {
    super(message);
    this.name = 'PathPolicyError';
  }
}

export interface PathAccessRequest {
  policy: ResolvedPathPolicy;
  cwd: string;
  requestedPath: string;
  capability: PathCapability;
}

export interface PathAccessResult {
  /** Real path when the target exists; canonicalized parent + tail for writes. */
  path: string;
}

/**
 * Resolve one model-requested path against the effective filesystem policy.
 * `bypass` intentionally skips root/symlink containment checks; OS permissions
 * and the surrounding sandbox remain the boundary.
 */
export function resolvePathAccess(request: PathAccessRequest): PathAccessResult {
  if (!request.requestedPath || request.requestedPath.includes('\0')) {
    throw new PathPolicyError('invalid path', 'invalid_path');
  }
  const absolute = path.isAbsolute(request.requestedPath)
    ? path.resolve(request.requestedPath)
    : path.resolve(request.cwd, request.requestedPath);

  if (request.policy.mode === 'bypass') {
    return { path: canonicalizeForAccess(absolute) };
  }

  const canonical = canonicalizeForAccess(absolute);
  if (isSensitivePath(canonical, request.policy)) {
    throw new PathPolicyError('path is denied by policy', 'denied_root');
  }
  const readLike = request.capability === 'read' || request.capability === 'list';
  // Deny roots are absolute: they apply even under `local`, where reads are
  // otherwise ungated. Peer runs use this to keep `~/.paboot` out of reach,
  // while a more-specific `unrestrictedRoot` (or `allowRoot` for reads) can
  // override an ancestor deny without disabling deeper denies like
  // `knowledge/.meta.json` or `.paboot-space.json`.
  const effectiveUnrestricted = readLike
    ? [...(request.policy.unrestrictedRoots ?? []), ...(request.policy.allowRoots ?? [])]
    : (request.policy.unrestrictedRoots ?? []);
  if (
    isDeniedByRoots(
      request.policy.denyRoots,
      effectiveUnrestricted,
      absolute,
      canonical,
    )
  ) {
    throw new PathPolicyError('path is denied by policy', 'denied_root');
  }

  // Workspace knowledge lives under a denied root; reads there stay allowed
  // once deeper denies inside it have been checked above.
  const allowRead = readLike && matchesAny(request.policy.allowRoots ?? [], absolute, canonical);
  if (allowRead) return { path: canonical };

  // Local product semantics (`builtin.json` securityProfile=local): reads are not
  // gated, matching Claude/Codex; mutations stay inside the granted roots.
  if (request.policy.mode === 'local' && readLike && request.policy.readRootsOnly !== true) {
    return { path: canonical };
  }

  const matching = request.policy.grants.filter((grant) => {
    const lexicalRoot = path.resolve(grant.root);
    const canonicalRoot = canonicalizeRoot(grant.root);
    return (
      isInside(canonicalRoot, canonical) &&
      (isInside(lexicalRoot, absolute) || isInside(canonicalRoot, absolute))
    );
  });
  if (matching.length === 0) {
    throw new PathPolicyError('path is outside allowed roots', 'outside_allowed_roots');
  }
  if (!matching.some((grant) => grant.capabilities.includes(request.capability))) {
    throw new PathPolicyError(
      `path capability "${request.capability}" is not granted`,
      'capability_denied',
    );
  }
  return { path: canonical };
}

/**
 * resolve the real location of the nearest existing ancestor, then append the
 * not-yet-existing tail. This catches symlinked directories while still
 * allowing Write/Edit to target a file that does not exist yet.
 */
function canonicalizeForAccess(absolute: string): string {
  if (fs.existsSync(absolute)) {
    try {
      return fs.realpathSync.native(absolute);
    } catch {
      throw new PathPolicyError('path cannot be resolved', 'symlink_escape');
    }
  }
  let probe = absolute;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  try {
    const realProbe = fs.realpathSync.native(probe);
    return path.resolve(realProbe, path.relative(probe, absolute));
  } catch {
    throw new PathPolicyError('path cannot be resolved', 'symlink_escape');
  }
}

function canonicalizeRoot(root: string): string {
  const absolute = path.resolve(root);
  try {
    return fs.realpathSync.native(absolute);
  } catch {
    return absolute;
  }
}

export function isSensitivePath(candidate: string, policy: ResolvedPathPolicy): boolean {
  return policy.protectSensitiveFiles === true && isSensitiveCredentialPath(candidate);
}

function matchesAny(roots: readonly string[], absolute: string, canonical: string): boolean {
  return roots.some((root) => {
    const lexicalRoot = path.resolve(root);
    const canonicalRoot = canonicalizeRoot(root);
    return (
      isInside(canonicalRoot, canonical) &&
      (isInside(lexicalRoot, absolute) || isInside(canonicalRoot, absolute))
    );
  });
}

function isDeniedByRoots(
  denyRoots: readonly string[],
  unrestrictedRoots: readonly string[],
  absolute: string,
  canonical: string,
): boolean {
  for (const rawDeny of denyRoots) {
    const lexicalDeny = path.resolve(rawDeny);
    const canonicalDeny = canonicalizeRoot(rawDeny);
    const matchesTarget =
      isInside(lexicalDeny, absolute) || isInside(canonicalDeny, canonical);
    if (!matchesTarget) continue;

    // Only an unrestricted root that covers the target AND sits inside (or
    // equals) this deny root can override it. Deeper denies such as
    // `<knowledgeRoot>/knowledge/.meta.json` remain strictly enforced.
    const overridden = unrestrictedRoots.some((rawAllow) => {
      const lexicalAllow = path.resolve(rawAllow);
      const canonicalAllow = canonicalizeRoot(rawAllow);
      const coversTarget =
        isInside(canonicalAllow, canonical) &&
        (isInside(lexicalAllow, absolute) || isInside(canonicalAllow, absolute));
      if (!coversTarget) return false;
      return isInside(lexicalDeny, lexicalAllow) || isInside(canonicalDeny, canonicalAllow);
    });
    if (!overridden) return true;
  }
  return false;
}

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}
