import fs from 'node:fs';
import path from 'node:path';

import { log } from '../platform/log.js';
import { isInside, realOrNull } from '../skills/fs-safety.js';
import type { SpaceDefinition } from './types.js';

const KEY_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;
const DEFAULT_CONTENT = {
  workspace: 'content/WORKSPACE.md',
  conventions: 'content/conventions',
  knowledge: 'content/knowledge',
} as const;

interface RawDefinition {
  schemaVersion?: unknown;
  key?: unknown;
  name?: unknown;
  order?: unknown;
  family?: unknown;
  cwd?: unknown;
  version?: unknown;
  holdDefault?: unknown;
  legacyNames?: unknown;
  end?: { kind?: unknown; name?: unknown; status?: unknown };
  content?: { workspace?: unknown; conventions?: unknown; knowledge?: unknown };
  bin?: unknown;
}

/**
 * Load every `<source>/<key>/space.json`, first source wins. A malformed entry
 * is skipped with a warning; it must never stop the daemon from booting.
 *
 * Production passes the package's `spaces/` asset directory. The loader still
 * accepts multiple sources for tests and future extension packs; first source
 * wins for duplicate keys.
 */
export function loadSpaceDefinitions(sources: readonly string[]): SpaceDefinition[] {
  const byKey = new Map<string, SpaceDefinition>();
  for (const source of sources) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(source, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const dir = path.join(source, entry.name);
      const definition = loadOne(dir);
      if (!definition) continue;
      if (byKey.has(definition.key)) {
        log.warn(`space "${definition.key}": duplicate definition ignored at ${dir}`);
        continue;
      }
      byKey.set(definition.key, definition);
    }
  }
  return [...byKey.values()].sort((a, b) => a.order - b.order || a.key.localeCompare(b.key));
}

function loadOne(dir: string): SpaceDefinition | null {
  let raw: RawDefinition;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(dir, 'space.json'), 'utf8')) as RawDefinition;
  } catch (err) {
    log.warn(`space definition skipped (${dir}): ${String(err)}`);
    return null;
  }

  const reject = (reason: string): null => {
    log.warn(`space definition skipped (${dir}): ${reason}`);
    return null;
  };

  if (raw.schemaVersion !== 1) return reject('schemaVersion must be 1');
  if (typeof raw.key !== 'string' || !KEY_PATTERN.test(raw.key)) {
    return reject('invalid key');
  }
  if (typeof raw.name !== 'string' || !raw.name.trim()) return reject('name is required');
  if (raw.family !== 'life' && raw.family !== 'dev') {
    return reject('family must be dev or life');
  }
  const family = raw.family;
  if ((raw.key === 'life') !== (family === 'life')) {
    return reject('life is family=life; other spaces are family=dev');
  }
  if (
    raw.order !== undefined &&
    (typeof raw.order !== 'number' || !Number.isInteger(raw.order) || raw.order < 0)
  ) {
    return reject('order must be a non-negative integer');
  }
  if (typeof raw.version !== 'string' || !raw.version.trim()) return reject('version is required');
  if (raw.holdDefault !== undefined && typeof raw.holdDefault !== 'boolean') {
    return reject('holdDefault must be boolean');
  }

  const realDir = realOrNull(dir);
  if (!realDir) return reject('definition directory disappeared');

  const content = {
    workspace: resolveContent(realDir, raw.content?.workspace ?? DEFAULT_CONTENT.workspace),
    conventions: resolveContent(realDir, raw.content?.conventions ?? DEFAULT_CONTENT.conventions),
    knowledge: resolveContent(realDir, raw.content?.knowledge ?? DEFAULT_CONTENT.knowledge),
  };
  if (!content.workspace || !content.conventions || !content.knowledge) {
    return reject('content path escapes the definition directory');
  }
  const cwd = resolveRuntimeCwd(raw.key, raw.cwd ?? 'workspace');
  if (!cwd) return reject('cwd must be a safe absolute-dataDir or relative-space path');
  const bin = resolveBinDir(realDir, raw.bin);
  if (raw.bin !== undefined && bin === null) {
    return reject('bin must be a directory inside the definition');
  }
  const end = resolveEnd(raw.end, family);
  if (raw.end !== undefined && !end) return reject('end is invalid');
  const legacyNames = resolveLegacyNames(raw.legacyNames);
  if (raw.legacyNames !== undefined && !legacyNames) return reject('legacyNames is invalid');

  return {
    schemaVersion: 1,
    key: raw.key,
    name: raw.name.trim(),
    order: typeof raw.order === 'number' ? raw.order : 1000,
    family,
    cwd,
    version: raw.version.trim(),
    holdDefault: raw.holdDefault === true,
    ...(legacyNames ? { legacyNames } : {}),
    ...(end ? { end } : {}),
    ...(bin ? { bin } : {}),
    content: {
      workspace: content.workspace,
      conventions: content.conventions,
      knowledge: content.knowledge,
    },
    sourceDir: realDir,
  };
}

/** Commands shipped with the definition; an existing directory inside it. */
function resolveBinDir(root: string, value: unknown): string | null {
  if (value === undefined) return null;
  const resolved = resolveInside(root, value);
  if (!resolved) return null;
  const real = realOrNull(resolved);
  if (!real || !isInside(root, real)) return null;
  try {
    return fs.statSync(real).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

/**
 * Definitions are read-only package assets. Their cwd is a path below the
 * writable runtime home `<dataDir>/spaces/<key>/`, not below the install dir.
 */
function resolveRuntimeCwd(
  key: string,
  value: unknown,
): { base: 'dataDir'; path: string } | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const normalized = normalizeRelative(value);
  return normalized ? { base: 'dataDir', path: path.join('spaces', key, normalized) } : null;
}

function normalizeRelative(value: string): string | null {
  if (path.isAbsolute(value)) return null;
  const normalized = path.normalize(value);
  if (normalized === '.' || normalized === '..' || normalized.startsWith(`..${path.sep}`)) {
    return null;
  }
  return normalized;
}

function resolveEnd(
  value: RawDefinition['end'],
  family: 'dev' | 'life',
): SpaceDefinition['end'] | null {
  if (value === undefined) return null;
  if (
    !value ||
    typeof value.kind !== 'string' ||
    !value.kind.trim() ||
    typeof value.name !== 'string' ||
    !value.name.trim() ||
    typeof value.status !== 'string' ||
    !value.status.trim() ||
    family !== 'life'
  ) {
    return null;
  }
  return { kind: value.kind.trim(), name: value.name.trim(), status: value.status.trim() };
}

function resolveLegacyNames(value: unknown): string[] | null {
  if (value === undefined) return null;
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) return null;
  return [...value];
}

/** Relative path must stay inside the definition, even through symlinks. */
function resolveContent(root: string, value: unknown): string | null {
  return resolveInside(root, value);
}

/**
 * Resolve `value` under `root`, rejecting both lexical escapes and symlink
 * escapes. A missing target is checked through its nearest existing ancestor,
 * so `link/new` cannot smuggle the path outside when `link` points elsewhere.
 */
function resolveInside(root: string, value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const absolute = path.resolve(root, value);
  if (!isInside(root, absolute)) return null;
  const existing = nearestExisting(absolute);
  if (!existing) return null;
  const real = realOrNull(existing);
  if (!real || !isInside(root, real)) return null;
  return absolute;
}

function nearestExisting(target: string): string | null {
  let current = target;
  for (;;) {
    try {
      fs.lstatSync(current);
      return current;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return null;
      current = parent;
    }
  }
}
