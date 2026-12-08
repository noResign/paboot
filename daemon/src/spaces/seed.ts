import fs from 'node:fs';
import path from 'node:path';

import { ensureKnowledgeRoot, resolveDocumentFile } from '../knowledge/paths.js';
import type { KnowledgeStore } from '../knowledge/store.js';
import { log } from '../platform/log.js';
import type { SpaceDefinition } from './types.js';

export interface SpaceMarker {
  key: string;
  version: string;
  /** Definition name applied last; used to detect "the user renamed it". */
  seededName: string;
}

const MARKER_FILE = '.paboot-space.json';

export function readSpaceMarker(root: string): SpaceMarker | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(root, MARKER_FILE), 'utf8')) as Partial<SpaceMarker>;
    if (
      typeof parsed.key === 'string' &&
      typeof parsed.version === 'string' &&
      typeof parsed.seededName === 'string'
    ) {
      return { key: parsed.key, version: parsed.version, seededName: parsed.seededName };
    }
  } catch {
    // Missing or malformed marker: treat as "never seeded".
  }
  return null;
}

export function writeSpaceMarker(root: string, marker: SpaceMarker): void {
  fs.mkdirSync(root, { recursive: true });
  const file = path.join(root, MARKER_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(marker, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

/**
 * One-shot seed: write each shipped file only if the target does not exist.
 * Never overwrites user edits; version upgrades are an explicit reset later.
 */
export function seedBuiltinSpace(input: {
  knowledge: KnowledgeStore;
  definition: SpaceDefinition;
  workspaceId: string;
  /** Fixed runtime cwd; CLAUDE.md / AGENTS.md are seeded here. */
  cwd: string;
  seededName: string;
}): string[] {
  const { definition } = input;
  if (!definition.sourceDir) return [];

  const root = ensureKnowledgeRoot(input.knowledge.root(input.workspaceId));
  const written: string[] = [];

  const copy = (source: string, relative: string): void => {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(source);
    } catch {
      return;
    }
    if (!stat.isFile()) return;
    const target = resolveDocumentFile(root, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    try {
      fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
      written.push(relative);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  };

  if (definition.content?.workspace) {
    copy(definition.content.workspace, 'WORKSPACE.md');
  }
  seedDirectory(definition.content?.conventions, 'conventions', copy);
  seedDirectory(definition.content?.knowledge, 'knowledge', copy);
  writeRuntimeInstructions(input.cwd, path.join(root, 'WORKSPACE.md'));

  if (written.length > 0) {
    // A daemon-provided definition is trusted content: mark it curated so it
    // is injected as confirmed.
    input.knowledge.markAuthority(input.workspaceId, written, 'curated');
    log.info(`space "${definition.key}": seeded ${written.length} file(s)`);
  }

  writeSpaceMarker(root, {
    key: definition.key,
    version: definition.version,
    seededName: input.seededName,
  });
  return written;
}

/**
 * Claude reads CLAUDE.md and Codex/DeepSeek read AGENTS.md; builtin injects
 * their content as project instructions. Point every runtime at the editable
 * WORKSPACE.md in plain language — the agent decides whether to read it.
 */
function writeRuntimeInstructions(cwd: string, workspaceDoc: string): void {
  if (!fs.existsSync(workspaceDoc)) return;
  const relative = path.relative(cwd, workspaceDoc).split(path.sep).join('/');
  const body = `# 空间说明\n\n这个空间的完整规则在 \`${relative}\`；需要时请读取该文件。\n`;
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
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isFile() || entry.isSymbolicLink()) continue;
    if (entry.name.startsWith('.') || !entry.name.endsWith('.md')) continue;
    copy(path.join(dir, entry.name), `${targetDir}/${entry.name}`);
  }
}
