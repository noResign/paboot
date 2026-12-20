import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { ensureKnowledgeRoot, resolveDocumentFile } from '../knowledge/paths.js';
import type { KnowledgeStore } from '../knowledge/store.js';
import { log } from '../platform/log.js';
import type { WorkspaceInstructionFile } from '../types/api.js';
import { readWorkspaceInstructionHeads } from '../workspaces/instructions.js';
import type { SpaceDefinition } from './types.js';

export interface SpaceMarker {
  key: string;
  version: string;
  /** Definition name applied last; used to detect "the user renamed it". */
  seededName: string;
  /** SHA-256 of each seeded document when last written by the template. */
  fileHashes?: Record<string, string>;
  /** Template bot keys already seeded into this workspace (deleted bots stay deleted). */
  seededBotKeys?: string[];
}

const MARKER_FILE = '.paboot-space.json';

/** Recognisable header written into auto-generated CLAUDE.md / AGENTS.md stubs. */
export const SPACE_INSTRUCTION_STUB_PREFIX = '# 空间说明\n\n这个空间的完整规则在 `';

export function isGeneratedSpaceInstructionStub(content: string): boolean {
  return content.replace(/\r\n/g, '\n').trimStart().startsWith(SPACE_INSTRUCTION_STUB_PREFIX);
}

/**
 * Return the first non-empty user-authored `CLAUDE.md` or `AGENTS.md` at `cwd`
 * (ignoring auto-generated paboot pointer stubs), or `null` when neither file
 * has real instructions. Reads only the leading 2 KB of each file so oversized
 * files are handled accurately without loading full contents on every run.
 */
export function findRealRepoInstructionFile(cwd: string): WorkspaceInstructionFile | null {
  try {
    const heads = readWorkspaceInstructionHeads(cwd, 2048);
    const real = heads.find(
      (item) => item.prefix.trim().length > 0 && !isGeneratedSpaceInstructionStub(item.prefix),
    );
    return real?.name ?? null;
  } catch {
    return null;
  }
}

/**
 * Return true when `cwd` already contains a non-empty user-authored `CLAUDE.md`
 * or `AGENTS.md` (not an auto-generated paboot pointer stub). In that case the
 * repo file is the workspace's primary overview and we avoid scaffolding a
 * redundant `WORKSPACE.md` alongside it.
 */
export function hasRealRepoInstructions(cwd: string): boolean {
  return findRealRepoInstructionFile(cwd) !== null;
}

export function readSpaceMarker(root: string): SpaceMarker | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(root, MARKER_FILE), 'utf8')) as Partial<SpaceMarker>;
    if (
      typeof parsed.key === 'string' &&
      typeof parsed.version === 'string' &&
      typeof parsed.seededName === 'string'
    ) {
      const fileHashes: Record<string, string> = {};
      if (parsed.fileHashes && typeof parsed.fileHashes === 'object' && !Array.isArray(parsed.fileHashes)) {
        for (const [key, value] of Object.entries(parsed.fileHashes)) {
          if (typeof value === 'string') fileHashes[key] = value;
        }
      }
      const seededBotKeys = Array.isArray(parsed.seededBotKeys)
        ? parsed.seededBotKeys.filter((item): item is string => typeof item === 'string')
        : undefined;
      return {
        key: parsed.key,
        version: parsed.version,
        seededName: parsed.seededName,
        ...(Object.keys(fileHashes).length > 0 ? { fileHashes } : {}),
        ...(seededBotKeys ? { seededBotKeys } : {}),
      };
    }
  } catch {
    // Missing or malformed marker: treat as "never seeded".
  }
  return null;
}

export function writeSpaceMarker(root: string, marker: SpaceMarker): void {
  fs.mkdirSync(root, { recursive: true });
  const file = path.join(root, MARKER_FILE);
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(marker, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // ignore cleanup errors
    }
    throw err;
  }
}

function sha256Buffer(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function readHash(file: string): string | null {
  try {
    return sha256Buffer(fs.readFileSync(file));
  } catch {
    return null;
  }
}

export interface SeedSpaceDocumentsInput {
  knowledge: KnowledgeStore;
  definition: SpaceDefinition;
  workspaceId: string;
  /** Workspace primary cwd; CLAUDE.md / AGENTS.md stubs are only written when `writeRuntimeStubs` is true. */
  cwd: string;
  seededName: string;
  /** Write CLAUDE.md / AGENTS.md pointer stubs into `cwd`. True for singleton/managed dirs, false for user git repos. */
  writeRuntimeStubs?: boolean;
  /** Force overwrite shipped documents even if the user edited them (explicit reset). */
  overwrite?: boolean;
  /** Skip seeding `WORKSPACE.md` (e.g. when the target repo already ships a real `CLAUDE.md`/`AGENTS.md`). */
  skipWorkspaceDoc?: boolean;
  /** Preserve or update the recorded `seededBotKeys` list. */
  seededBotKeys?: readonly string[];
}

/**
 * Seed or safely upgrade shipped template documents.
 *
 * - Missing files are written and their SHA-256 recorded in `.paboot-space.json`.
 * - Untouched files (current disk hash === recorded seeded hash) are smoothly
 *   upgraded when the template ships newer content.
 * - User-edited files are never overwritten unless `overwrite: true` (explicit reset).
 */
export function seedSpaceDocuments(input: SeedSpaceDocumentsInput): string[] {
  const { definition } = input;
  if (!definition.sourceDir) return [];

  const root = ensureKnowledgeRoot(input.knowledge.root(input.workspaceId));
  const previousMarker = readSpaceMarker(root);
  const prevHashes: Record<string, string> =
    previousMarker?.key === definition.key ? { ...(previousMarker.fileHashes ?? {}) } : {};
  const nextHashes: Record<string, string> = { ...prevHashes };
  const written: string[] = [];

  const copy = (source: string, relative: string): void => {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(source);
    } catch {
      return;
    }
    if (!stat.isFile()) return;
    const sourceBytes = fs.readFileSync(source);
    const sourceHash = sha256Buffer(sourceBytes);
    const target = resolveDocumentFile(root, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });

    const existingHash = readHash(target);
    if (existingHash === null) {
      // Respect user deletions: if this path was already seeded before and the
      // user removed it, only an explicit reset (`overwrite: true`) restores it.
      if (prevHashes[relative] !== undefined && input.overwrite !== true) {
        return;
      }
      try {
        fs.writeFileSync(target, sourceBytes, { flag: 'wx' });
        written.push(relative);
        nextHashes[relative] = sourceHash;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      }
      return;
    }

    const untouched = prevHashes[relative] !== undefined && existingHash === prevHashes[relative];
    if (input.overwrite === true || (untouched && existingHash !== sourceHash)) {
      fs.writeFileSync(target, sourceBytes);
      written.push(relative);
      nextHashes[relative] = sourceHash;
    } else if (existingHash === sourceHash) {
      nextHashes[relative] = sourceHash;
    }
  };

  if (!input.skipWorkspaceDoc && definition.content?.workspace) {
    copy(definition.content.workspace, 'WORKSPACE.md');
  }
  seedDirectory(definition.content?.conventions, 'conventions', copy);
  seedDirectory(definition.content?.knowledge, 'knowledge', copy);

  if (input.writeRuntimeStubs !== false) {
    writeRuntimeInstructions(input.cwd, path.join(root, 'WORKSPACE.md'));
  }

  if (written.length > 0) {
    // A daemon-provided definition is trusted content: mark it curated so it
    // is injected as confirmed.
    input.knowledge.markAuthority(input.workspaceId, written, 'curated');
    log.info(`space "${definition.key}": seeded ${written.length} file(s)`);
  }

  const seededBotKeys =
    input.seededBotKeys !== undefined
      ? [...input.seededBotKeys]
      : previousMarker?.key === definition.key
        ? previousMarker.seededBotKeys
        : undefined;

  writeSpaceMarker(root, {
    key: definition.key,
    version: definition.version,
    seededName: input.seededName,
    ...(Object.keys(nextHashes).length > 0 ? { fileHashes: nextHashes } : {}),
    ...(seededBotKeys ? { seededBotKeys } : {}),
  });
  return written;
}

/** Backwards-compatible wrapper used by singleton startup ensure. */
export function seedBuiltinSpace(input: {
  knowledge: KnowledgeStore;
  definition: SpaceDefinition;
  workspaceId: string;
  cwd: string;
  seededName: string;
}): string[] {
  return seedSpaceDocuments({
    ...input,
    writeRuntimeStubs: true,
    overwrite: false,
  });
}

/**
 * Claude reads CLAUDE.md and Codex/DeepSeek read AGENTS.md; builtin skips this
 * stub because it already receives WORKSPACE.md via knowledge injection.
 */
function realOrResolved(target: string): string {
  try {
    return fs.realpathSync.native(target);
  } catch {
    return path.resolve(target);
  }
}

function writeRuntimeInstructions(cwd: string, workspaceDoc: string): void {
  if (!fs.existsSync(workspaceDoc)) return;
  const realCwd = realOrResolved(cwd);
  const realDoc = realOrResolved(workspaceDoc);
  const relative = path.relative(realCwd, realDoc).split(path.sep).join('/');
  const body = `${SPACE_INSTRUCTION_STUB_PREFIX}${relative}\`；需要时请读取该文件。\n`;
  for (const fileName of ['CLAUDE.md', 'AGENTS.md'] as const) {
    const target = path.join(cwd, fileName);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    try {
      fs.writeFileSync(target, body, { encoding: 'utf8', flag: 'wx' });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
}

function seedDirectory(
  dir: string | undefined,
  targetDir: 'conventions' | 'knowledge',
  copy: (source: string, relative: string) => void,
): void {
  if (!dir) return;
  const walk = (currentDir: string, prefix: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, `${prefix}/${entry.name}`);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      copy(fullPath, `${prefix}/${entry.name}`);
    }
  };
  walk(dir, targetDir);
}
