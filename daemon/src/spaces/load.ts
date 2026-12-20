import fs from 'node:fs';
import path from 'node:path';

import { log } from '../platform/log.js';
import { ENV_KEY_PATTERN, HEADER_KEY_PATTERN, MCP_NAME_PATTERN } from '../mcp/user-servers.js';
import { isInside, realOrNull } from '../skills/fs-safety.js';
import type {
  SpaceBotTemplate,
  SpaceDefinition,
  SpaceInstantiationMode,
  SpaceMcpServerSpec,
  SpaceUiManifest,
  SpaceUiNavItem,
  SpaceUiQuickAction,
} from './types.js';

const KEY_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;
const NAV_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const DEFAULT_CONTENT = {
  workspace: 'content/WORKSPACE.md',
  conventions: 'content/conventions',
  knowledge: 'content/knowledge',
} as const;
const ALLOWED_CEILINGS = new Set(['readOnly', 'auto', 'bypass']);

interface RawDefinition {
  schemaVersion?: unknown;
  key?: unknown;
  name?: unknown;
  description?: unknown;
  mode?: unknown;
  order?: unknown;
  family?: unknown;
  cwd?: unknown;
  version?: unknown;
  holdDefault?: unknown;
  legacyNames?: unknown;
  content?: { workspace?: unknown; conventions?: unknown; knowledge?: unknown };
  skills?: unknown;
  bin?: unknown;
  bots?: unknown;
  mcpServers?: unknown;
  ui?: unknown;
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
      if (entry.name.startsWith('.')) continue;
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const dir = path.join(source, entry.name);
      if (entry.isSymbolicLink()) {
        try {
          if (!fs.statSync(dir).isDirectory()) continue;
        } catch {
          continue;
        }
      }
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
  if (raw.description !== undefined && typeof raw.description !== 'string') {
    return reject('description must be a string');
  }
  if (raw.family !== 'life' && raw.family !== 'dev') {
    return reject('family must be dev or life');
  }
  const family = raw.family;
  if ((raw.key === 'life') !== (family === 'life')) {
    return reject('life is family=life; other spaces are family=dev');
  }
  let mode: SpaceInstantiationMode = 'singleton';
  if (raw.mode !== undefined) {
    if (raw.mode !== 'singleton' && raw.mode !== 'reusable') {
      return reject('mode must be singleton or reusable');
    }
    mode = raw.mode;
  }
  if (raw.key === 'life' && mode !== 'singleton') {
    return reject('life space must use mode=singleton');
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
  if (!cwd) return reject('cwd must be a safe relative path below the space runtime home');
  const bin = resolveContainedDir(realDir, raw.bin);
  if (raw.bin !== undefined && bin === null) {
    return reject('bin must be a directory inside the definition');
  }
  const skillsDir = resolveSkillsDir(realDir, raw.skills);
  if (raw.skills !== undefined && skillsDir === null) {
    return reject('skills must be a directory inside the definition');
  }
  const legacyNames = resolveLegacyNames(raw.legacyNames);
  if (raw.legacyNames !== undefined && !legacyNames) return reject('legacyNames is invalid');
  const bots = resolveBots(realDir, raw.bots);
  if (bots === null) return reject('bots definition is invalid');
  const mcpServers = resolveMcpServers(realDir, raw.mcpServers);
  if (raw.mcpServers !== undefined && mcpServers === null) {
    return reject('mcpServers definition is invalid');
  }
  const ui = resolveUi(raw.ui);
  if (raw.ui !== undefined && ui === null) return reject('ui manifest is invalid');

  const description = typeof raw.description === 'string' && raw.description.trim()
    ? raw.description.trim()
    : undefined;

  return {
    schemaVersion: 1,
    key: raw.key,
    name: raw.name.trim(),
    ...(description ? { description } : {}),
    mode,
    order: typeof raw.order === 'number' ? raw.order : 1000,
    family,
    cwd,
    version: raw.version.trim(),
    holdDefault: mode === 'singleton' && raw.holdDefault === true,
    ...(legacyNames ? { legacyNames } : {}),
    ...(bin ? { bin } : {}),
    ...(skillsDir ? { skillsDir } : {}),
    ...(bots.length > 0 ? { bots } : {}),
    ...(mcpServers && mcpServers.length > 0 ? { mcpServers } : {}),
    ...(ui ? { ui } : {}),
    content: {
      workspace: content.workspace,
      conventions: content.conventions,
      knowledge: content.knowledge,
    },
    sourceDir: realDir,
  };
}

/** Resolve an existing directory inside `root` (used for `bin` and `skills`). */
function resolveContainedDir(root: string, value: unknown): string | null {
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

/** Auto-detect `<root>/skills` when `raw.skills` is omitted. */
function resolveSkillsDir(root: string, value: unknown): string | null {
  if (value !== undefined) return resolveContainedDir(root, value);
  return resolveContainedDir(root, 'skills');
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

function resolveLegacyNames(value: unknown): string[] | null {
  if (value === undefined) return null;
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) return null;
  return [...value];
}

function resolveBots(root: string, inlineValue: unknown): SpaceBotTemplate[] | null {
  const out: SpaceBotTemplate[] = [];
  const seenKeys = new Set<string>();

  const pushRaw = (raw: unknown): boolean => {
    const parsed = parseBotTemplate(raw);
    if (!parsed) return false;
    if (seenKeys.has(parsed.key)) return false;
    seenKeys.add(parsed.key);
    out.push(parsed);
    return true;
  };

  if (inlineValue !== undefined) {
    if (!Array.isArray(inlineValue)) return null;
    for (const item of inlineValue) {
      if (!pushRaw(item)) return null;
    }
  }

  const botsDir = resolveContainedDir(root, 'bots');
  if (botsDir) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(botsDir, { withFileTypes: true });
    } catch {
      entries = [];
    }
    const files = entries
      .filter((entry) => entry.isFile() && !entry.isSymbolicLink() && !entry.name.startsWith('.') && entry.name.endsWith('.json'))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));
    for (const name of files) {
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(botsDir, name), 'utf8')) as unknown;
        if (!pushRaw(raw)) return null;
      } catch {
        return null;
      }
    }
  }

  return out;
}

function parseBotTemplate(raw: unknown): SpaceBotTemplate | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec['key'] !== 'string' || !KEY_PATTERN.test(rec['key'])) return null;
  if (typeof rec['name'] !== 'string' || !rec['name'].trim()) return null;
  if (typeof rec['summary'] !== 'string') return null;
  if (typeof rec['instructions'] !== 'string') return null;
  if (rec['avatar'] !== undefined && rec['avatar'] !== null && typeof rec['avatar'] !== 'string') return null;
  if (rec['readOnly'] !== undefined && typeof rec['readOnly'] !== 'boolean') return null;
  if (
    rec['permissionCeiling'] !== undefined &&
    (typeof rec['permissionCeiling'] !== 'string' || !ALLOWED_CEILINGS.has(rec['permissionCeiling']))
  ) {
    return null;
  }
  if (
    rec['preferredBackends'] !== undefined &&
    (!Array.isArray(rec['preferredBackends']) ||
      !rec['preferredBackends'].every((item) => typeof item === 'string' && item.trim().length > 0))
  ) {
    return null;
  }
  if (
    rec['skills'] !== undefined &&
    rec['skills'] !== null &&
    (!Array.isArray(rec['skills']) || !rec['skills'].every((item) => typeof item === 'string'))
  ) {
    return null;
  }
  return {
    key: rec['key'],
    name: rec['name'].trim(),
    summary: rec['summary'].trim(),
    ...(rec['avatar'] !== undefined ? { avatar: rec['avatar'] as string | null } : {}),
    instructions: rec['instructions'],
    ...(rec['readOnly'] !== undefined ? { readOnly: rec['readOnly'] as boolean } : {}),
    ...(rec['permissionCeiling'] !== undefined
      ? { permissionCeiling: rec['permissionCeiling'] as SpaceBotTemplate['permissionCeiling'] }
      : {}),
    ...(rec['preferredBackends'] !== undefined
      ? { preferredBackends: [...(rec['preferredBackends'] as string[])] }
      : {}),
    ...(rec['skills'] !== undefined ? { skills: rec['skills'] as string[] | null } : {}),
  };
}

function resolveUi(raw: unknown): SpaceUiManifest | null {
  if (raw === undefined) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const out: SpaceUiManifest = {};
  if (rec['icon'] !== undefined) {
    if (typeof rec['icon'] !== 'string' || !rec['icon'].trim()) return null;
    out.icon = rec['icon'].trim();
  }
  if (rec['accent'] !== undefined) {
    if (typeof rec['accent'] !== 'string' || !rec['accent'].trim()) return null;
    out.accent = rec['accent'].trim();
  }
  if (rec['tagline'] !== undefined) {
    if (typeof rec['tagline'] !== 'string') return null;
    if (rec['tagline'].trim()) out.tagline = rec['tagline'].trim();
  }
  if (rec['uiProfile'] !== undefined) {
    if (typeof rec['uiProfile'] !== 'string' || !rec['uiProfile'].trim()) return null;
    out.uiProfile = rec['uiProfile'].trim();
  }
  if (rec['modules'] !== undefined) {
    if (!Array.isArray(rec['modules']) || !rec['modules'].every((item) => typeof item === 'string' && item.trim())) {
      return null;
    }
    out.modules = rec['modules'].map((item) => (item as string).trim());
  }
  if (rec['quickActions'] !== undefined) {
    if (!Array.isArray(rec['quickActions'])) return null;
    const actions: SpaceUiQuickAction[] = [];
    for (const item of rec['quickActions']) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
      const a = item as Record<string, unknown>;
      if (typeof a['id'] !== 'string' || !a['id'].trim()) return null;
      if (typeof a['label'] !== 'string' || !a['label'].trim()) return null;
      if (typeof a['prompt'] !== 'string' || !a['prompt'].trim()) return null;
      if (a['description'] !== undefined && typeof a['description'] !== 'string') return null;
      if (a['botKey'] !== undefined && typeof a['botKey'] !== 'string') return null;
      actions.push({
        id: a['id'].trim(),
        label: a['label'].trim(),
        prompt: a['prompt'],
        ...(typeof a['description'] === 'string' && a['description'].trim()
          ? { description: a['description'].trim() }
          : {}),
        ...(typeof a['botKey'] === 'string' && a['botKey'].trim() ? { botKey: a['botKey'].trim() } : {}),
      });
    }
    out.quickActions = actions;
  }
  if (rec['navItems'] !== undefined) {
    if (!Array.isArray(rec['navItems'])) return null;
    const navItems: SpaceUiNavItem[] = [];
    const seenIds = new Set<string>();
    for (const item of rec['navItems']) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
      const n = item as Record<string, unknown>;
      if (typeof n['id'] !== 'string' || !NAV_ID_PATTERN.test(n['id'].trim())) return null;
      const id = n['id'].trim();
      if (seenIds.has(id)) return null;
      seenIds.add(id);
      if (typeof n['label'] !== 'string' || !n['label'].trim()) return null;
      if (typeof n['viewKey'] !== 'string' || !n['viewKey'].trim()) return null;
      if (n['icon'] !== undefined && (typeof n['icon'] !== 'string' || !n['icon'].trim())) return null;
      if (n['order'] !== undefined && (typeof n['order'] !== 'number' || !Number.isInteger(n['order']))) return null;
      navItems.push({
        id,
        label: n['label'].trim(),
        viewKey: n['viewKey'].trim(),
        ...(typeof n['icon'] === 'string' ? { icon: n['icon'].trim() } : {}),
        ...(typeof n['order'] === 'number' ? { order: n['order'] } : {}),
      });
    }
    navItems.sort((a, b) => (a.order ?? 1000) - (b.order ?? 1000));
    out.navItems = navItems;
  }
  return out;
}

function resolveMcpServers(root: string, raw: unknown): SpaceMcpServerSpec[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return null;
  const out: SpaceMcpServerSpec[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const rec = item as Record<string, unknown>;
    if (typeof rec['name'] !== 'string') return null;
    const name = rec['name'].trim();
    if (!MCP_NAME_PATTERN.test(name) || name.toLowerCase().startsWith('paboot_') || seen.has(name)) return null;
    seen.add(name);
    const transport = rec['transport'];
    if (transport === 'stdio') {
      if (typeof rec['command'] !== 'string' || !rec['command'].trim()) return null;
      const rawCommand = rec['command'].trim();
      let command = rawCommand;
      if (/^\.{1,2}[/\\]/.test(rawCommand)) {
        const resolved = resolveInside(root, rawCommand);
        if (!resolved) return null;
        command = resolved;
      }
      let args: string[] | undefined;
      if (rec['args'] !== undefined) {
        if (!Array.isArray(rec['args']) || !rec['args'].every((a) => typeof a === 'string')) return null;
        args = [];
        for (const arg of rec['args'] as string[]) {
          if (/^\.{1,2}[/\\]/.test(arg)) {
            const resolved = resolveInside(root, arg);
            if (!resolved) return null;
            args.push(resolved);
          } else {
            args.push(arg);
          }
        }
      }
      const env = readValidatedEnvMap(rec['env']);
      if (rec['env'] !== undefined && !env) return null;
      out.push({
        name,
        transport: 'stdio',
        command,
        ...(args ? { args } : {}),
        ...(env ? { env } : {}),
      });
    } else if (transport === 'http' || transport === 'sse') {
      if (typeof rec['url'] !== 'string' || !rec['url'].trim()) return null;
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(rec['url'].trim());
      } catch {
        return null;
      }
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') return null;
      const headers = readValidatedHeadersMap(rec['headers']);
      if (rec['headers'] !== undefined && !headers) return null;
      out.push({
        name,
        transport,
        url: parsedUrl.toString(),
        ...(headers ? { headers } : {}),
      });
    } else {
      return null;
    }
  }
  return out;
}

function readValidatedEnvMap(raw: unknown): Record<string, string> | null {
  const map = readStringMap(raw);
  if (!map) return null;
  for (const key of Object.keys(map)) {
    if (!ENV_KEY_PATTERN.test(key) || key.toUpperCase().startsWith('PABOOT_')) return null;
  }
  return map;
}

function readValidatedHeadersMap(raw: unknown): Record<string, string> | null {
  const map = readStringMap(raw);
  if (!map) return null;
  for (const [key, value] of Object.entries(map)) {
    if (!HEADER_KEY_PATTERN.test(key) || /[\r\n]/.test(value)) return null;
  }
  return map;
}

function readStringMap(raw: unknown): Record<string, string> | null {
  if (raw === undefined) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value !== 'string') return null;
    out[key] = value;
  }
  return out;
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
