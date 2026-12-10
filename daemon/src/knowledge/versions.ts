import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Keep the newest N unpinned versions; pinned versions survive forever. */
export const MAX_PLAN_VERSIONS = 20;

export interface PlanVersionSummary {
  id: string;
  version: number;
  at: number;
  author: 'user' | 'agent';
  title: string;
  bytes: number;
  pinned: boolean;
}

interface VersionManifest {
  docId: string;
  versions: PlanVersionSummary[];
}

const DOC_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const VERSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

function assertId(value: string): string {
  if (!DOC_ID_PATTERN.test(value)) throw new Error(`invalid plan document id: ${value}`);
  return value;
}

function versionsDir(root: string): string {
  // Dot-directories are skipped by the knowledge scanner, so version files never
  // show up as documents.
  return path.join(root, 'plans', '.versions');
}

function manifestPath(root: string, docId: string): string {
  return path.join(versionsDir(root), `${assertId(docId)}.json`);
}

function contentPath(root: string, docId: string, versionId: string): string {
  return path.join(versionsDir(root), assertId(docId), `${assertId(versionId)}.md`);
}

function readManifest(root: string, docId: string): VersionManifest {
  try {
    const raw = JSON.parse(fs.readFileSync(manifestPath(root, docId), 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object') return { docId, versions: [] };
    const versions = (raw as { versions?: unknown }).versions;
    if (!Array.isArray(versions)) return { docId, versions: [] };
    return {
      docId,
      versions: versions
        .filter(
          (item): item is PlanVersionSummary =>
            Boolean(item) &&
            typeof item === 'object' &&
            typeof (item as PlanVersionSummary).id === 'string' &&
            typeof (item as PlanVersionSummary).version === 'number' &&
            VERSION_ID_PATTERN.test((item as PlanVersionSummary).id),
        )
        .map((item): PlanVersionSummary => ({
          id: item.id,
          version: item.version,
          at: typeof item.at === 'number' ? item.at : 0,
          author: item.author === 'agent' ? 'agent' : 'user',
          title: typeof item.title === 'string' ? item.title : '',
          bytes: typeof item.bytes === 'number' ? item.bytes : 0,
          pinned: item.pinned === true,
        }))
        .sort((a, b) => a.version - b.version),
    };
  } catch {
    return { docId, versions: [] };
  }
}

function writeManifest(root: string, manifest: VersionManifest): void {
  const file = manifestPath(root, manifest.docId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/** Newest first, as the client lists them. */
export function listPlanVersions(root: string, docId: string): PlanVersionSummary[] {
  return [...readManifest(root, docId).versions].sort((a, b) => b.version - a.version);
}

export function recordPlanVersion(
  root: string,
  docId: string,
  input: { body: string; title: string; author: 'user' | 'agent'; at?: number },
): PlanVersionSummary {
  const manifest = readManifest(root, docId);
  const latest = manifest.versions.reduce((max, item) => Math.max(max, item.version), 0);
  const summary: PlanVersionSummary = {
    id: `v_${randomUUID()}`,
    version: latest + 1,
    at: input.at ?? Date.now(),
    author: input.author,
    title: input.title,
    bytes: Buffer.byteLength(input.body, 'utf8'),
    pinned: false,
  };
  const file = contentPath(root, docId, summary.id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, input.body, 'utf8');
  manifest.versions.push(summary);
  manifest.versions = prune(root, docId, manifest.versions);
  writeManifest(root, manifest);
  return summary;
}

function prune(
  root: string,
  docId: string,
  versions: PlanVersionSummary[],
): PlanVersionSummary[] {
  const keep = [...versions];
  while (keep.filter((item) => !item.pinned).length > MAX_PLAN_VERSIONS) {
    const index = keep.findIndex((item) => !item.pinned);
    if (index === -1) break;
    const [dropped] = keep.splice(index, 1);
    if (dropped) {
      fs.rmSync(contentPath(root, docId, dropped.id), { force: true });
    }
  }
  return keep;
}

export function readPlanVersion(
  root: string,
  docId: string,
  versionId: string,
): { summary: PlanVersionSummary; body: string } | null {
  const summary = readManifest(root, docId).versions.find((item) => item.id === versionId);
  if (!summary) return null;
  try {
    return { summary, body: fs.readFileSync(contentPath(root, docId, versionId), 'utf8') };
  } catch {
    return null;
  }
}

/** Pin a version (default: the newest); pinned versions are never pruned. */
export function pinPlanVersion(root: string, docId: string, versionId?: string): boolean {
  const manifest = readManifest(root, docId);
  const target =
    versionId !== undefined
      ? manifest.versions.find((item) => item.id === versionId)
      : [...manifest.versions].sort((a, b) => b.version - a.version)[0];
  if (!target) return false;
  target.pinned = true;
  writeManifest(root, manifest);
  return true;
}
