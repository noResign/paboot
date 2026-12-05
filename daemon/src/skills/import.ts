import fs from 'node:fs';
import path from 'node:path';
import { unzipSync, type UnzipFileInfo } from 'fflate';

import { isInside } from './fs-safety.js';
import { parseSkillDocument, SkillRegistry, SKILL_ID_PATTERN } from './registry.js';
import { skillScopeDir, type SkillScope } from './roots.js';
import { SkillError } from './service.js';
import type { LoadedSkill } from './types.js';

const MAX_ZIP_BYTES = 32 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;
const MAX_ENTRY_BYTES = 10 * 1024 * 1024;
const MAX_ENTRIES = 1_000;
const MAX_SKILL_MD_BYTES = 256 * 1024;

export interface ImportSkillInput {
  scope: SkillScope;
  bytes: Uint8Array;
  /** Optional; otherwise derived from the archive's top-level folder or frontmatter name. */
  id?: string;
  overwrite?: boolean;
}

/**
 * Import one skill directory from a zip produced by hand or by another tool.
 *
 * Accepted layout: `SKILL.md` at the archive root, or a single top-level folder
 * containing `SKILL.md` (optionally with `scripts/`, `references/`, `assets/`).
 * Everything is extracted into a temp dir inside the target scope first, then
 * renamed into place, so a bad archive never leaves a half-written skill.
 */
export function importSkillZip(input: ImportSkillInput): LoadedSkill {
  if (input.bytes.byteLength === 0) {
    throw new SkillError('empty upload', 'invalid_skill_zip', 400);
  }
  if (input.bytes.byteLength > MAX_ZIP_BYTES) {
    throw new SkillError('zip is too large', 'skill_too_large', 413);
  }

  let rejected = false;
  let count = 0;
  let total = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(input.bytes, {
      filter: (file: UnzipFileInfo) => {
        count += 1;
        total += file.originalSize;
        if (count > MAX_ENTRIES || file.originalSize > MAX_ENTRY_BYTES || total > MAX_UNCOMPRESSED_BYTES) {
          rejected = true;
          return false;
        }
        return true;
      },
    });
  } catch (err) {
    throw new SkillError(
      `invalid zip: ${err instanceof Error ? err.message : String(err)}`,
      'invalid_skill_zip',
      400,
    );
  }
  if (rejected) {
    throw new SkillError(
      'zip expands to too many or too large files',
      'skill_too_large',
      413,
    );
  }

  const normalized = new Map<string, Uint8Array>();
  for (const [rawName, data] of Object.entries(files)) {
    // Directory entries arrive as `assets/`. normalizeEntryName drops empty
    // segments, so check the raw name first — otherwise the directory is
    // written as a file and the next entry fails with EEXIST.
    if (rawName.endsWith('/') || rawName.endsWith('\\')) continue;
    const name = normalizeEntryName(rawName);
    if (!name) continue;
    if (name.startsWith('__MACOSX/') || path.posix.basename(name) === '.DS_Store') continue;
    normalized.set(name, data);
  }

  const skillFiles = [...normalized.keys()].filter(
    (name) => name === 'SKILL.md' || name.endsWith('/SKILL.md'),
  );
  if (skillFiles.length !== 1) {
    throw new SkillError(
      `zip must contain exactly one SKILL.md (found ${skillFiles.length})`,
      'invalid_skill_zip',
      400,
    );
  }
  const skillPath = skillFiles[0]!;
  // Accept a hand-made `skill/SKILL.md`, a GitHub-style
  // `repo-main/skills/foo/SKILL.md`, or a bare root SKILL.md. Files outside
  // this folder are ignored, so an enclosing repo wrapper does no harm.
  const prefix = path.posix.dirname(skillPath) === '.' ? '' : path.posix.dirname(skillPath);

  const skillMdBytes = normalized.get(skillPath)!;
  if (skillMdBytes.byteLength > MAX_SKILL_MD_BYTES) {
    throw new SkillError('SKILL.md is too large', 'skill_too_large', 413);
  }
  const parsed = parseSkillDocument(new TextDecoder().decode(skillMdBytes));
  if (!parsed) {
    throw new SkillError(
      'SKILL.md needs frontmatter with a description',
      'invalid_skill',
      400,
    );
  }

  const id = resolveId(input.id, prefix, parsed.name);
  const scopeDir = skillScopeDir(input.scope);
  fs.mkdirSync(scopeDir, { recursive: true });
  const target = path.join(scopeDir, id);
  if (fs.existsSync(target) && !input.overwrite) {
    throw new SkillError(`skill already exists: ${id}`, 'skill_exists', 409);
  }

  // Overwrite replaces the whole directory. Keep the per-skill runtime sync
  // choice out of the zip's reach so a re-import does not silently re-link
  // runtimes the user had turned off.
  const syncFile = path.join(target, '.runtime-sync.json');
  let preservedSync: Buffer | null = null;
  try {
    preservedSync = fs.readFileSync(syncFile);
  } catch {
    preservedSync = null;
  }

  const temp = fs.mkdtempSync(path.join(scopeDir, '.import-'));
  try {
    for (const [name, data] of normalized) {
      if (prefix && !name.startsWith(`${prefix}/`)) continue;
      const relative = prefix ? name.slice(prefix.length + 1) : name;
      if (!relative) continue;
      const destination = path.join(temp, relative);
      if (!isInside(temp, destination)) {
        throw new SkillError('zip contains an unsafe path', 'invalid_skill_zip', 400);
      }
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.writeFileSync(destination, data);
    }

    if (fs.existsSync(target)) {
      fs.rmSync(target, { recursive: true, force: true });
    }
    fs.renameSync(temp, target);
    if (preservedSync) {
      fs.writeFileSync(path.join(target, '.runtime-sync.json'), preservedSync, { mode: 0o600 });
    }
  } catch (err) {
    fs.rmSync(temp, { recursive: true, force: true });
    throw err;
  }

  const loaded = new SkillRegistry([
    { source: input.scope.kind === 'workspace' ? 'workspace' : 'user', path: scopeDir },
  ]).load(id);
  if (!loaded) {
    throw new SkillError('imported skill cannot be parsed', 'invalid_skill', 400);
  }
  return loaded;
}

function normalizeEntryName(name: string): string | null {
  const cleaned = name.replace(/\\/g, '/');
  if (!cleaned || cleaned.startsWith('/') || /^[A-Za-z]:/.test(cleaned)) return null;
  const parts = cleaned.split('/').filter((part) => part && part !== '.');
  if (parts.some((part) => part === '..')) return null;
  return parts.join('/');
}

function resolveId(provided: string | undefined, prefix: string, frontmatterName: string): string {
  const explicit = provided?.trim();
  if (explicit) {
    if (!SKILL_ID_PATTERN.test(explicit)) {
      throw new SkillError(
        'id must match ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$',
        'invalid_skill_id',
        400,
      );
    }
    return explicit;
  }
  const folder = prefix.split('/').filter(Boolean).pop();
  if (folder && SKILL_ID_PATTERN.test(folder)) return folder;
  const slug = frontmatterName
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (SKILL_ID_PATTERN.test(slug)) return slug;
  throw new SkillError(
    'cannot derive a valid skill id; pass ?id=',
    'invalid_skill_id',
    400,
  );
}
