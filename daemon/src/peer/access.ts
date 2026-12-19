import fs from 'node:fs';
import path from 'node:path';
import { isSensitivePath } from '../permissions/sensitive-paths.js';
import type { ExposedAgentContract, PeerAccess } from './types.js';

export interface PeerCapabilities {
  access: PeerAccess;
  readOnly: boolean;
  tools: 'read-set' | 'all';
  shell: 'none' | 'full';
  pathScope: 'workspace' | 'local';
}

export interface NormalizedPeerToolCall {
  toolName: string;
  toolInput: unknown;
  paths: readonly string[];
}

export type PeerToolDecision = 'allow' | 'deny';

export interface PeerAuthorizationResult {
  decision: PeerToolDecision;
  reason: string;
}

export const PEER_READ_TOOLS: ReadonlySet<string> = new Set([
  'Read',
  'Grep',
  'Glob',
  'LS',
  'NotebookRead',
]);

/** Resolve the effective contract once; the local read-only ceiling always wins. */
export function resolveCapabilities(
  contract: Pick<ExposedAgentContract, 'access'>,
  agentReadOnly: boolean,
): PeerCapabilities {
  const access: PeerAccess = agentReadOnly ? 'read' : contract.access;
  if (access === 'read') {
    return {
      access,
      readOnly: true,
      tools: 'read-set',
      // Read-only Bash is intentionally absent until a platform sandbox passes
      // the M0 acceptance checks. Missing a capability is safer than a
      // heuristic shell boundary.
      shell: 'none',
      pathScope: 'workspace',
    };
  }
  return {
    access,
    readOnly: false,
    tools: 'all',
    shell: 'full',
    pathScope: 'local',
  };
}

/** Authorization itself is pure; filesystem normalization happens beforehand. */
export function decideTool(
  caps: PeerCapabilities,
  call: NormalizedPeerToolCall,
): PeerAuthorizationResult {
  if (call.toolName === 'AskUserQuestion' || call.toolName === 'UserInput') {
    return { decision: 'deny', reason: 'interactive input is not available to peer runs' };
  }
  if (caps.tools === 'all') return { decision: 'allow', reason: 'peer write access' };
  if (PEER_READ_TOOLS.has(call.toolName)) {
    return { decision: 'allow', reason: 'peer read access' };
  }
  return {
    decision: 'deny',
    reason: `tool "${call.toolName}" is not available in read-only peer access`,
  };
}

/**
 * Extract and canonicalize the file paths that are meaningful to peer policy.
 * Bash is never inspected heuristically: read access does not mount it, and
 * write access explicitly grants local execution.
 */
export function normalizeToolCall(input: {
  cwd: string;
  toolName: string;
  toolInput: unknown;
}): NormalizedPeerToolCall {
  if (typeof input.toolInput !== 'object' || input.toolInput === null) {
    return { toolName: input.toolName, toolInput: input.toolInput, paths: [] };
  }
  const record = input.toolInput as Record<string, unknown>;
  const raw = [record['file_path'], record['path'], record['notebook_path']].filter(
    (value): value is string => typeof value === 'string' && value.trim() !== '',
  );
  return {
    toolName: input.toolName,
    toolInput: input.toolInput,
    paths: raw.map((value) => canonicalizeForAccess(path.resolve(input.cwd, value.trim()))),
  };
}

export function deniedPathReason(
  call: NormalizedPeerToolCall,
  input: {
    dataDir: string;
    roots: readonly string[];
    pathScope: 'workspace' | 'local';
    /** Daemon-managed workspace roots inside `dataDir` (e.g. built-in spaces) allowed for peer access. */
    exemptRoots?: readonly string[];
  },
): string | null {
  const canonicalRoots = input.roots.map(canonicalizeRoot);
  const canonicalExempt = (input.exemptRoots ?? []).map(canonicalizeRoot);
  const dataDir = canonicalizeRoot(input.dataDir);
  for (const candidate of call.paths) {
    if (isSensitivePath(candidate)) return 'peer path is sensitive';
    const exempted = canonicalExempt.some((root) => isInside(root, candidate));
    if (dataDir && !exempted && isInside(dataDir, candidate)) {
      return 'peer run may not touch the daemon data dir';
    }
    if (input.pathScope === 'workspace' && !canonicalRoots.some((root) => isInside(root, candidate))) {
      return 'peer path is outside the shared workspace';
    }
  }
  return null;
}

export { isSensitivePath };

function canonicalizeForAccess(absolute: string): string {
  if (fs.existsSync(absolute)) {
    try {
      return fs.realpathSync.native(absolute);
    } catch {
      return path.resolve(absolute);
    }
  }
  let probe = absolute;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  try {
    return path.resolve(fs.realpathSync.native(probe), path.relative(probe, absolute));
  } catch {
    return path.resolve(absolute);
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

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}
