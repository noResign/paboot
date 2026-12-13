import {
  PEER_PROTOCOL_VERSION,
  type ContractAgent,
  type ExposedAgentContract,
  type PeerAccess,
} from './types.js';

export class PeerValidationError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = 'PeerValidationError';
  }
}

export const DEFAULT_QUOTA = {
  runsPerHour: 20,
  maxInputTokensPerRun: 20_000,
  maxWallClockMs: 600_000,
} as const;

const MAX_PUBLIC_NAME = 80;
const MAX_SUMMARY = 200;
const MAX_RUNS_PER_HOUR = 10_000;
const MAX_INPUT_TOKENS = 2_000_000;
const MAX_WALL_CLOCK_MS = 24 * 60 * 60 * 1000;
const MAX_CONCURRENT_RUNS = 8;

/**
 * Backends whose peer paths can be enforced sufficiently for each access mode.
 *
 * builtin can enforce read-only by removing write tools and restricting reads.
 * Claude has no read-only process sandbox in v2, so it may only be shared with
 * explicit write access.
 */
export function shareableAccess(
  kind: string | undefined,
  runtime: string | null | undefined,
): readonly PeerAccess[] {
  if (kind === 'builtin') return ['read', 'write'];
  if (kind === 'runtime' && runtime === 'claude') return ['write'];
  return [];
}

export function isShareableBackend(kind: string | undefined, runtime: string | null | undefined): boolean {
  return shareableAccess(kind, runtime).length > 0;
}

/**
 * Build or update the exposed-agent contract.
 *
 * Defaults to read. The selected backend must support the requested access.
 */
export function buildContract(input: {
  agent: ContractAgent;
  previous?: ExposedAgentContract;
  patch?: Record<string, unknown>;
}): ExposedAgentContract {
  const patch = input.patch ?? {};
  const prev = input.previous;

  const requestedAccess = patch['access'] ?? prev?.access ?? 'read';
  if (requestedAccess !== 'read' && requestedAccess !== 'write') {
    throw new PeerValidationError('access must be "read" or "write"', 'invalid_access');
  }
  if (requestedAccess === 'write' && input.agent.readOnly) {
    throw new PeerValidationError(
      'a locally read-only agent cannot be shared with write access',
      'agent_read_only',
    );
  }
  if (!shareableAccess(input.agent.kind, input.agent.runtime).includes(requestedAccess)) {
    throw new PeerValidationError(
      `${input.agent.runtime ?? input.agent.kind ?? 'unknown'} does not support peer access=${requestedAccess}`,
      'access_not_supported',
    );
  }

  const publicName = readString(patch['publicName'], prev?.publicName ?? input.agent.name, MAX_PUBLIC_NAME, 'publicName');
  const summary = readString(patch['summary'], prev?.summary ?? input.agent.summary, MAX_SUMMARY, 'summary');
  const maxConcurrentRuns = readInt(
    patch['maxConcurrentRuns'],
    prev?.maxConcurrentRuns ?? 1,
    1,
    MAX_CONCURRENT_RUNS,
    'maxConcurrentRuns',
  );
  const quota = {
    runsPerHour: readInt(
      quotaPatch(patch, 'runsPerHour'),
      prev?.quota.runsPerHour ?? DEFAULT_QUOTA.runsPerHour,
      1,
      MAX_RUNS_PER_HOUR,
      'quota.runsPerHour',
    ),
    maxInputTokensPerRun: readInt(
      quotaPatch(patch, 'maxInputTokensPerRun'),
      prev?.quota.maxInputTokensPerRun ?? DEFAULT_QUOTA.maxInputTokensPerRun,
      1_000,
      MAX_INPUT_TOKENS,
      'quota.maxInputTokensPerRun',
    ),
    maxWallClockMs: readInt(
      quotaPatch(patch, 'maxWallClockMs'),
      prev?.quota.maxWallClockMs ?? DEFAULT_QUOTA.maxWallClockMs,
      1_000,
      MAX_WALL_CLOCK_MS,
      'quota.maxWallClockMs',
    ),
  };

  const capture = readBoolean(patch['capture'], prev?.capture ?? false, 'capture');
  if (capture) {
    // Keep the field for a future contract mode, but do not accept a switch
    // that the run path silently ignores.
    throw new PeerValidationError('capture is not available in v1', 'capture_not_supported');
  }

  return {
    agentId: input.agent.id,
    publicName,
    summary,
    access: requestedAccess,
    maxConcurrentRuns,
    quota,
    capture,
    protocolVersion: PEER_PROTOCOL_VERSION,
    // `previous` is always a full stored contract, so this is a real bump.
    version: (prev?.version ?? 0) + 1,
  };
}

/** Parse a stored v2 contract. Older access models fail closed. */
export function parseStoredContract(raw: string): ExposedAgentContract {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new PeerValidationError('stored contract is not valid JSON', 'contract_invalid', 500);
  }
  if (!isRecord(parsed) || typeof parsed['agentId'] !== 'string') {
    throw new PeerValidationError('stored contract is missing agentId', 'contract_invalid', 500);
  }
  if (parsed['access'] !== 'read' && parsed['access'] !== 'write') {
    throw new PeerValidationError('stored contract has an invalid access mode', 'contract_invalid', 500);
  }
  const quota = isRecord(parsed['quota']) ? parsed['quota'] : {};
  return {
    agentId: parsed['agentId'],
    publicName: typeof parsed['publicName'] === 'string' ? parsed['publicName'] : parsed['agentId'],
    summary: typeof parsed['summary'] === 'string' ? parsed['summary'] : '',
    access: parsed['access'],
    maxConcurrentRuns: positiveInt(parsed['maxConcurrentRuns'], 1),
    quota: {
      runsPerHour: positiveInt(quota['runsPerHour'], DEFAULT_QUOTA.runsPerHour),
      maxInputTokensPerRun: positiveInt(quota['maxInputTokensPerRun'], DEFAULT_QUOTA.maxInputTokensPerRun),
      maxWallClockMs: positiveInt(quota['maxWallClockMs'], DEFAULT_QUOTA.maxWallClockMs),
    },
    capture: parsed['capture'] === true,
    protocolVersion: positiveInt(parsed['protocolVersion'], PEER_PROTOCOL_VERSION),
    version: positiveInt(parsed['version'], 1),
  };
}

function readString(value: unknown, fallback: string, max: number, field: string): string {
  const text = value === undefined ? fallback : value;
  if (typeof text !== 'string') throw new PeerValidationError(`${field} must be a string`, 'invalid_contract');
  const trimmed = text.trim();
  if (trimmed.length > max) {
    throw new PeerValidationError(`${field} must be at most ${max} characters`, 'invalid_contract');
  }
  return trimmed;
}

function readBoolean(value: unknown, fallback: boolean, field: string): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') {
    throw new PeerValidationError(`${field} must be a boolean`, 'invalid_contract');
  }
  return value;
}

function readInt(value: unknown, fallback: number, min: number, max: number, field: string): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new PeerValidationError(`${field} must be an integer between ${min} and ${max}`, 'invalid_contract');
  }
  return value;
}

function quotaPatch(patch: Record<string, unknown>, key: string): unknown {
  const quota = patch['quota'];
  return isRecord(quota) ? quota[key] : undefined;
}

function positiveInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
