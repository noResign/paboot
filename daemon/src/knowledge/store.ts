import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  allocateDocumentPathForKind,
  assertEndId,
  assertWorkspaceId,
  documentDirForKind,
  ensureKnowledgeRoot,
  knowledgeRoot,
  manifestPath,
  resolveDocumentFile,
  scanDocumentFiles,
} from './paths.js';
import { hashContent, inferMetadata, readManifest, summaryFromContent, writeManifest } from './manifest.js';
import {
  KnowledgeError,
  isDocumentKind,
  isPlanStatus,
  type CreateAgentDocumentInput,
  type CreateKnowledgeInput,
  type DocumentAuthority,
  type DocumentKind,
  type DocumentOrigin,
  type KnowledgeDocument,
  type KnowledgeDocumentDetail,
  type KnowledgeDocumentMeta,
  type LastEditedBy,
  type ListKnowledgeFilter,
  type PlanMetaInput,
  type PlanStatus,
  type UpdateKnowledgeInput,
} from './types.js';
import { log } from '../platform/log.js';
import { togglePlanTask } from './progress.js';
import {
  listPlanVersions as listVersionSummaries,
  pinPlanVersion as pinVersionSummary,
  readPlanVersion as readVersionSummary,
  recordPlanVersion,
  type PlanVersionSummary,
} from './versions.js';
import { createZip, type ZipEntry } from './zip.js';

interface WriteActor {
  origin: DocumentOrigin;
  authority: DocumentAuthority;
  lastEditedBy: LastEditedBy;
}

const USER_WRITE: WriteActor = { origin: 'user', authority: 'curated', lastEditedBy: 'user' };
const AGENT_WRITE: WriteActor = { origin: 'agent', authority: 'derived', lastEditedBy: 'agent' };

/** Minimal workspace view the knowledge root needs; avoids a db/ import. */
export interface WorkspaceRootLookup {
  (workspaceId: string): { builtinKey: string | null; path: string } | undefined;
}

/**
 * Production factory: built-in spaces keep knowledge inside their fixed cwd
 * (which is also the agent's workspace), user workspaces keep the isolated
 * `<dataDir>/workspaces/<id>` root. Use this everywhere a real Db exists so the
 * layout can never diverge between entry points.
 */
export function createKnowledgeStore(dataDir: string, lookup: WorkspaceRootLookup): KnowledgeStore {
  return new KnowledgeStore(dataDir, {
    rootForWorkspace: (workspaceId) => {
      const workspace = lookup(workspaceId);
      return workspace?.builtinKey ? workspace.path : undefined;
    },
  });
}

/**
 * File-backed knowledge store.
 *
 * Every read reconciles first: file hashes are the authority. A discovered file
 * is collected immediately as `confirmed / derived` (unverified); an external
 * content change keeps it included but resets the human-verification marker to
 * `authority=derived`, so pointers carry「未核验」. Reconciliation is idempotent,
 * which also covers duplicate fs events without a watcher.
 */
export class KnowledgeStore {
  constructor(
    private readonly dataDir: string,
    private readonly options: { rootForWorkspace?: (workspaceId: string) => string | undefined } = {},
  ) {}

  root(workspaceId: string): string {
    assertWorkspaceId(workspaceId);
    return this.options.rootForWorkspace?.(workspaceId) ?? knowledgeRoot(this.dataDir, workspaceId);
  }

  /**
   * Register new files, mark vanished ones missing. External content is
   * included immediately but starts unverified (`authority=derived`); a content
   * change resets verification, because the old human review no longer covers
   * the new text.
   */
  reconcile(workspaceId: string, now: number = Date.now()): KnowledgeDocument[] {
    const root = this.root(workspaceId);
    const manifest = readManifest(root);
    let changed = false;
    const scanned = scanDocumentFiles(root);
    const seen = new Set(scanned);

    for (const relative of scanned) {
      let body: string;
      try {
        body = fs.readFileSync(resolveDocumentFile(root, relative), 'utf8');
      } catch {
        continue;
      }
      const hash = hashContent(body);
      const existing = manifest.documents[relative];
      if (!existing) {
        manifest.documents[relative] = inferMetadata(relative, body, now);
        changed = true;
        continue;
      }
      if (existing.contentHash !== hash) {
        existing.contentHash = hash;
        existing.reviewStatus = 'confirmed';
        existing.authority = 'derived';
        existing.lastEditedBy = 'scan';
        existing.updatedAt = now;
        changed = true;
      } else if (existing.reviewStatus === 'missing') {
        // The file came back; include it again, but the old verification no
        // longer covers whatever it contains now.
        existing.reviewStatus = 'confirmed';
        existing.authority = 'derived';
        existing.updatedAt = now;
        changed = true;
      } else if (existing.reviewStatus !== 'confirmed') {
        // Migrate legacy pending / rejected entries: knowledge is auto-included
        // now, and the review state lives in `authority` (curated = verified).
        existing.reviewStatus = 'confirmed';
        existing.updatedAt = now;
        changed = true;
      }
    }

    for (const [relative, meta] of Object.entries(manifest.documents)) {
      if (seen.has(relative)) continue;
      if (meta.reviewStatus !== 'missing') {
        meta.reviewStatus = 'missing';
        meta.updatedAt = now;
        changed = true;
      }
    }

    if (changed) writeManifest(root, manifest);
    return toDocuments(workspaceId, manifest.documents);
  }

  /** Mark scaffold-created files as human-trusted without editing their body. */
  markAuthority(
    workspaceId: string,
    relativePaths: readonly string[],
    authority: KnowledgeDocumentMeta['authority'],
  ): void {
    const root = this.root(workspaceId);
    this.reconcile(workspaceId);
    const manifest = readManifest(root);
    let changed = false;
    for (const relative of relativePaths) {
      const meta = manifest.documents[relative];
      if (!meta || meta.authority === authority) continue;
      meta.authority = authority;
      meta.updatedAt = Date.now();
      changed = true;
    }
    if (changed) writeManifest(root, manifest);
  }

  list(workspaceId: string, filter: ListKnowledgeFilter = {}): KnowledgeDocument[] {
    const root = this.root(workspaceId);
    const query = filter.q?.trim().toLowerCase();
    return this.reconcile(workspaceId).filter((doc) => {
      if (filter.kind && doc.kind !== filter.kind) return false;
      if (filter.planStatus && doc.planStatus !== filter.planStatus) return false;
      if (filter.status && doc.reviewStatus !== filter.status) return false;
      if (filter.verified !== undefined && (doc.authority === 'curated') !== filter.verified) return false;
      if (filter.endId !== undefined) {
        const wanted = filter.endId === 'workspace' ? null : filter.endId;
        if (doc.endId !== wanted) return false;
      }
      if (query) {
        const body = readBodySafely(resolveDocumentFile(root, doc.path));
        const haystack = [doc.title, doc.summary ?? '', doc.tags.join(' '), body].join('\n').toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    });
  }

  /** Workspace-level documents plus those of the given end, confirmed only. */
  confirmed(workspaceId: string, endId: string | null = null): KnowledgeDocument[] {
    const kindPriority = new Map<DocumentKind, number>(
      ['workspace_context', 'convention', 'requirement', 'tech_doc', 'adr', 'decision', 'gotcha', 'contract', 'runbook', 'note', 'plan']
        .map((kind, index) => [kind as DocumentKind, index]),
    );
    return this.reconcile(workspaceId)
      .filter(
        (doc) =>
          doc.reviewStatus === 'confirmed' &&
          (doc.endId === null || (endId !== null && doc.endId === endId)),
      )
      .sort((a, b) => {
        const priority = (kindPriority.get(a.kind) ?? 99) - (kindPriority.get(b.kind) ?? 99);
        if (priority !== 0) return priority;
        return a.title.localeCompare(b.title);
      });
  }

  get(workspaceId: string, id: string): KnowledgeDocumentDetail {
    const root = this.root(workspaceId);
    const doc = this.reconcile(workspaceId).find((item) => item.id === id);
    if (!doc) throw new KnowledgeError('knowledge document not found', 'knowledge_doc_not_found', 404);
    const absolutePath = resolveDocumentFile(root, doc.path);
    return { ...doc, body: readBodySafely(absolutePath), absolutePath };
  }

  create(workspaceId: string, input: CreateKnowledgeInput): KnowledgeDocumentDetail {
    return this.createWithActor(workspaceId, input, USER_WRITE);
  }

  /** Agent-authored document: derived authority, no human verification implied. */
  createAgentDocument(
    workspaceId: string,
    input: CreateAgentDocumentInput,
  ): KnowledgeDocumentDetail {
    return this.createWithActor(workspaceId, input, AGENT_WRITE, input.planMeta);
  }

  private createWithActor(
    workspaceId: string,
    input: CreateKnowledgeInput,
    actor: WriteActor,
    planMeta?: PlanMetaInput,
  ): KnowledgeDocumentDetail {
    const title = normalizeTitle(input.title);
    const kind = normalizeKind(input.kind ?? 'note');
    const endId = normalizeEndId(input.endId);
    const tags = normalizeTags(input.tags);
    const body = typeof input.body === 'string' ? input.body : '';
    const summary = normalizeSummary(input.summary) ?? summaryFromContent(body);
    if (planMeta && kind !== 'plan') {
      throw new KnowledgeError('plan metadata is only valid for plan documents', 'bad_request', 400);
    }

    const root = ensureKnowledgeRoot(this.root(workspaceId));
    this.reconcile(workspaceId);
    const relative = allocateDocumentPathForKind(root, kind, title, endId);
    writeFileAtomically(resolveDocumentFile(root, relative), body);

    const now = Date.now();
    const manifest = readManifest(root);
    const meta: KnowledgeDocumentMeta = {
      id: `kn_${cryptoRandomId()}`,
      kind,
      title,
      summary,
      endId,
      origin: actor.origin,
      authority: actor.authority,
      reviewStatus: 'confirmed',
      tags,
      contentHash: hashContent(body),
      createdAt: now,
      updatedAt: now,
      lastEditedBy: actor.lastEditedBy,
    };
    if (kind === 'plan') {
      meta.planStatus = 'draft';
      meta.sourceSessionId = planMeta?.sourceSessionId ?? null;
      meta.panelId = planMeta?.panelId ?? null;
      meta.baseCommit = planMeta?.baseCommit ?? null;
    }
    manifest.documents[relative] = meta;
    writeManifest(root, manifest);
    if (kind === 'plan') this.recordVersion(root, meta.id, body, title, actor.lastEditedBy);
    return this.get(workspaceId, meta.id);
  }

  private recordVersion(
    root: string,
    docId: string,
    body: string,
    title: string,
    actor: LastEditedBy,
  ): void {
    if (actor === 'scan') return;
    try {
      recordPlanVersion(root, docId, { body, title, author: actor });
    } catch (err) {
      // History is important but must never fail the plan write itself.
      log.warn(`plan version write failed for ${docId}`, err);
    }
  }

  update(workspaceId: string, id: string, input: UpdateKnowledgeInput): KnowledgeDocumentDetail {
    return this.updateWithActor(workspaceId, id, input, USER_WRITE);
  }

  /** Agent edit: reset the human-verification marker to derived. */
  updateAgentDocument(
    workspaceId: string,
    id: string,
    input: UpdateKnowledgeInput,
  ): KnowledgeDocumentDetail {
    return this.updateWithActor(workspaceId, id, input, AGENT_WRITE);
  }

  private updateWithActor(
    workspaceId: string,
    id: string,
    input: UpdateKnowledgeInput,
    actor: WriteActor,
  ): KnowledgeDocumentDetail {
    const root = this.root(workspaceId);
    this.reconcile(workspaceId);
    const manifest = readManifest(root);
    const found = findByDocumentId(manifest.documents, id);
    if (!found) throw new KnowledgeError('knowledge document not found', 'knowledge_doc_not_found', 404);
    const [oldRelative, meta] = found;

    const oldAbsolute = resolveDocumentFile(root, oldRelative);
    const oldBody = readBodySafely(oldAbsolute);
    const body = typeof input.body === 'string' ? input.body : oldBody;
    const title = input.title !== undefined ? normalizeTitle(input.title) : meta.title;
    const kind = input.kind !== undefined ? normalizeKind(input.kind) : meta.kind;
    const endId = input.endId !== undefined ? normalizeEndId(input.endId) : meta.endId;
    const tags = input.tags !== undefined ? normalizeTags(input.tags) : meta.tags;
    const summary = input.summary !== undefined
      ? normalizeSummary(input.summary)
      : input.body !== undefined
        ? summaryFromContent(body)
        : meta.summary;

    const desiredDir = kind === 'workspace_context' ? null : documentDirForKind(kind, endId);
    const moveNeeded = desiredDir !== null && path.posix.dirname(oldRelative) !== desiredDir;
    let relative = oldRelative;
    if (moveNeeded) {
      relative = allocateDocumentPathForKind(root, kind, title, endId);
      writeFileAtomically(resolveDocumentFile(root, relative), body);
      if (fs.existsSync(oldAbsolute)) fs.rmSync(oldAbsolute, { force: true });
      delete manifest.documents[oldRelative];
    } else {
      writeFileAtomically(oldAbsolute, body);
    }

    const updated: KnowledgeDocumentMeta = {
      ...meta,
      kind,
      title,
      summary,
      endId,
      tags,
      contentHash: hashContent(body),
      authority: actor.authority,
      reviewStatus: 'confirmed',
      lastEditedBy: actor.lastEditedBy,
      updatedAt: Date.now(),
    };
    if (kind === 'plan') {
      if (!updated.planStatus) updated.planStatus = 'draft';
      if (updated.sourceSessionId === undefined) updated.sourceSessionId = null;
      if (updated.panelId === undefined) updated.panelId = null;
      if (updated.baseCommit === undefined) updated.baseCommit = null;
    } else {
      delete updated.planStatus;
      delete updated.sourceSessionId;
      delete updated.panelId;
      delete updated.baseCommit;
    }
    manifest.documents[relative] = updated;
    writeManifest(root, manifest);
    // Only content/title edits create a version; tag or summary-only edits do not.
    if (kind === 'plan' && (body !== oldBody || title !== meta.title)) {
      this.recordVersion(root, updated.id, body, title, actor.lastEditedBy);
    }
    return this.get(workspaceId, updated.id);
  }

  private findPlan(
    workspaceId: string,
    id: string,
  ): { root: string; relative: string; meta: KnowledgeDocumentMeta } {
    const root = this.root(workspaceId);
    this.reconcile(workspaceId);
    const manifest = readManifest(root);
    const found = findByDocumentId(manifest.documents, id);
    if (!found) {
      throw new KnowledgeError('knowledge document not found', 'knowledge_doc_not_found', 404);
    }
    const [relative, meta] = found;
    if (meta.kind !== 'plan') {
      throw new KnowledgeError('only plan documents are versioned', 'knowledge_not_plan', 400);
    }
    return { root, relative, meta };
  }

  /** Newest first. */
  listPlanVersions(workspaceId: string, id: string): PlanVersionSummary[] {
    const { root } = this.findPlan(workspaceId, id);
    return listVersionSummaries(root, id);
  }

  getPlanVersion(
    workspaceId: string,
    id: string,
    versionId: string,
  ): { summary: PlanVersionSummary; body: string } {
    const { root } = this.findPlan(workspaceId, id);
    const version = readVersionSummary(root, id, versionId);
    if (!version) {
      throw new KnowledgeError('plan version not found', 'knowledge_version_not_found', 404);
    }
    return version;
  }

  /** Revert = write the old content as a new version; history is never deleted. */
  revertPlan(workspaceId: string, id: string, versionId: string): KnowledgeDocumentDetail {
    const { root } = this.findPlan(workspaceId, id);
    const version = readVersionSummary(root, id, versionId);
    if (!version) {
      throw new KnowledgeError('plan version not found', 'knowledge_version_not_found', 404);
    }
    return this.update(workspaceId, id, {
      ...(version.summary.title ? { title: version.summary.title } : {}),
      body: version.body,
    });
  }

  pinPlanVersion(workspaceId: string, id: string, versionId?: string): boolean {
    const { root } = this.findPlan(workspaceId, id);
    return pinVersionSummary(root, id, versionId);
  }

  /**
   * Toggle one plan stage for a user or implementation agent. Deliberately
   * preserves authority/review status: ticking a box is not a re-verification.
   */
  setPlanTaskState(
    workspaceId: string,
    id: string,
    index: number,
    done: boolean,
    editedBy: 'user' | 'agent' = 'agent',
  ): KnowledgeDocumentDetail {
    const { root, relative, meta } = this.findPlan(workspaceId, id);
    const absolute = resolveDocumentFile(root, relative);
    const body = readBodySafely(absolute);
    const next = togglePlanTask(body, index, done);
    if (next === null) {
      throw new KnowledgeError('plan task not found', 'plan_task_not_found', 404);
    }
    writeFileAtomically(absolute, next);
    const manifest = readManifest(root);
    const current = findByDocumentId(manifest.documents, id);
    if (!current) {
      throw new KnowledgeError('knowledge document not found', 'knowledge_doc_not_found', 404);
    }
    const [, updated] = current;
    updated.contentHash = hashContent(next);
    updated.summary = summaryFromContent(next);
    updated.updatedAt = Date.now();
    updated.lastEditedBy = editedBy;
    writeManifest(root, manifest);
    this.recordVersion(root, id, next, updated.title, editedBy);
    return this.get(workspaceId, id);
  }

  /** Remember which commit the plan was written against (null clears it). */
  setPlanBaseCommit(workspaceId: string, id: string, commit: string | null): void {
    const root = this.root(workspaceId);
    this.reconcile(workspaceId);
    const manifest = readManifest(root);
    const found = findByDocumentId(manifest.documents, id);
    if (!found) throw new KnowledgeError('knowledge document not found', 'knowledge_doc_not_found', 404);
    const [, meta] = found;
    if (meta.kind !== 'plan') {
      throw new KnowledgeError('only plan documents carry a base commit', 'knowledge_not_plan', 400);
    }
    meta.baseCommit = commit;
    writeManifest(root, manifest);
  }

  /** Toggle the human-verification marker without touching the file. */
  verify(workspaceId: string, id: string, verified: boolean): KnowledgeDocument {
    const root = this.root(workspaceId);
    this.reconcile(workspaceId);
    const manifest = readManifest(root);
    const found = findByDocumentId(manifest.documents, id);
    if (!found) throw new KnowledgeError('knowledge document not found', 'knowledge_doc_not_found', 404);
    const [relative, meta] = found;
    const absolute = resolveDocumentFile(root, relative);
    if (!fs.existsSync(absolute)) {
      meta.reviewStatus = 'missing';
      meta.updatedAt = Date.now();
      writeManifest(root, manifest);
      throw new KnowledgeError('knowledge document file is missing', 'knowledge_doc_missing', 409);
    }
    meta.reviewStatus = 'confirmed';
    meta.authority = verified ? 'curated' : 'derived';
    meta.lastEditedBy = 'user';
    meta.updatedAt = Date.now();
    writeManifest(root, manifest);
    return toDocument(workspaceId, relative, meta);
  }

  /** Update a plan's lifecycle without touching its body or verification. */
  setPlanStatus(workspaceId: string, id: string, status: PlanStatus): KnowledgeDocument {
    if (!isPlanStatus(status)) {
      throw new KnowledgeError(`unknown plan status: ${String(status)}`, 'bad_request', 400);
    }
    const root = this.root(workspaceId);
    this.reconcile(workspaceId);
    const manifest = readManifest(root);
    const found = findByDocumentId(manifest.documents, id);
    if (!found) throw new KnowledgeError('knowledge document not found', 'knowledge_doc_not_found', 404);
    const [relative, meta] = found;
    if (meta.kind !== 'plan') {
      throw new KnowledgeError('only plan documents have a plan status', 'knowledge_not_plan', 400);
    }
    if (meta.reviewStatus === 'missing') {
      throw new KnowledgeError('knowledge document file is missing', 'knowledge_doc_missing', 409);
    }
    meta.planStatus = status;
    meta.updatedAt = Date.now();
    writeManifest(root, manifest);
    return toDocument(workspaceId, relative, meta);
  }

  /** Permanently delete one document (and prune now-empty end directories). */
  remove(workspaceId: string, id: string): void {
    const root = this.root(workspaceId);
    this.reconcile(workspaceId);
    const manifest = readManifest(root);
    const found = findByDocumentId(manifest.documents, id);
    if (!found) throw new KnowledgeError('knowledge document not found', 'knowledge_doc_not_found', 404);
    const [relative] = found;
    const absolute = resolveDocumentFile(root, relative);
    if (fs.existsSync(absolute)) {
      fs.rmSync(absolute, { force: true });
      pruneEmptyParents(root, path.dirname(absolute));
    }
    delete manifest.documents[relative];
    writeManifest(root, manifest);
  }

  /**
   * Move an end's knowledge aside on archive. The manifest entries travel in a
   * sidecar so restore keeps their kind (a bare file under ends/<id>/knowledge
   * would be re-inferred as tech_doc). Archived docs are out of the manifest,
   * so they stop being injected.
   */
  archiveEndData(workspaceId: string, endId: string): boolean {
    const root = this.root(workspaceId);
    const relative = `ends/${assertEndId(endId)}`;
    const archiveRelative = `archive/ends/${assertEndId(endId)}`;
    const from = path.join(root, ...relative.split('/'));
    const to = path.join(root, ...archiveRelative.split('/'));
    if (!fs.existsSync(from)) return false;
    this.reconcile(workspaceId);
    const manifest = readManifest(root);
    const moved: Record<string, unknown> = {};
    for (const [key, meta] of Object.entries(manifest.documents)) {
      if (key !== relative && !key.startsWith(`${relative}/`)) continue;
      moved[key] = meta;
      delete manifest.documents[key];
    }
    writeManifest(root, manifest);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(from, to);
    fs.writeFileSync(path.join(to, '.archive-meta.json'), JSON.stringify({ documents: moved }));
    return true;
  }

  /** Restore an archived end's knowledge and its manifest entries. */
  restoreEndData(workspaceId: string, endId: string): boolean {
    const root = this.root(workspaceId);
    const relative = `ends/${assertEndId(endId)}`;
    const archiveRelative = `archive/ends/${assertEndId(endId)}`;
    const from = path.join(root, ...archiveRelative.split('/'));
    const to = path.join(root, ...relative.split('/'));
    if (!fs.existsSync(from)) return false;
    const sidecar = path.join(from, '.archive-meta.json');
    let documents: Record<string, unknown> = {};
    try {
      if (fs.existsSync(sidecar)) {
        const parsed = JSON.parse(fs.readFileSync(sidecar, 'utf8')) as { documents?: Record<string, unknown> };
        documents = parsed.documents ?? {};
      }
    } catch {
      documents = {};
    }
    fs.rmSync(sidecar, { force: true });
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(from, to);
    const manifest = readManifest(root);
    Object.assign(manifest.documents, documents);
    writeManifest(root, manifest);
    this.reconcile(workspaceId);
    return true;
  }

  /** Hard-deleting an end removes its knowledge (conventions included). */
  deleteEndData(workspaceId: string, endId: string): string | null {
    const root = this.root(workspaceId);
    const relative = `ends/${assertEndId(endId)}`;
    const dir = path.join(root, ...relative.split('/'));
    this.reconcile(workspaceId);
    const manifest = readManifest(root);
    let changed = false;
    for (const key of Object.keys(manifest.documents)) {
      if (key !== relative && !key.startsWith(`${relative}/`)) continue;
      delete manifest.documents[key];
      changed = true;
    }
    if (changed) writeManifest(root, manifest);
    const archived = path.join(root, 'archive', 'ends', assertEndId(endId));
    if (fs.existsSync(archived)) fs.rmSync(archived, { recursive: true, force: true });
    if (!fs.existsSync(dir)) return null;
    fs.rmSync(dir, { recursive: true, force: true });
    return dir;
  }

  /** Workspace deletion removes its knowledge root permanently. */
  deleteWorkspaceData(workspaceId: string): string | null {
    const root = this.root(workspaceId);
    if (!fs.existsSync(root)) return null;
    fs.rmSync(root, { recursive: true, force: true });
    return root;
  }

  /** ZIP of every recognised document plus the manifest. */
  exportZip(workspaceId: string): Buffer {
    const root = this.root(workspaceId);
    this.reconcile(workspaceId);
    const entries: ZipEntry[] = [];
    for (const relative of scanDocumentFiles(root)) {
      const absolute = resolveDocumentFile(root, relative);
      if (!fs.existsSync(absolute)) continue;
      entries.push({ name: relative, data: fs.readFileSync(absolute) });
    }
    const meta = manifestPath(root);
    if (fs.existsSync(meta)) {
      entries.push({ name: 'knowledge/.meta.json', data: fs.readFileSync(meta) });
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return createZip(entries);
  }
}

function toDocuments(
  workspaceId: string,
  documents: Record<string, KnowledgeDocumentMeta>,
): KnowledgeDocument[] {
  return Object.entries(documents)
    .map(([relative, meta]) => toDocument(workspaceId, relative, meta))
    .sort((a, b) => b.updatedAt - a.updatedAt || a.path.localeCompare(b.path));
}

function toDocument(
  workspaceId: string,
  relative: string,
  meta: KnowledgeDocumentMeta,
): KnowledgeDocument {
  return { ...meta, workspaceId, path: relative };
}

function findByDocumentId(
  documents: Record<string, KnowledgeDocumentMeta>,
  id: string,
): [string, KnowledgeDocumentMeta] | null {
  for (const entry of Object.entries(documents)) {
    if (entry[1].id === id) return entry;
  }
  return null;
}

/** Remove empty `ends/<id>/knowledge` parents after a document is deleted. */
function pruneEmptyParents(root: string, startDir: string): void {
  const resolvedRoot = path.resolve(root);
  let dir = startDir;
  while (dir !== resolvedRoot) {
    const relative = path.relative(resolvedRoot, dir);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return;
    try {
      if (fs.readdirSync(dir).length > 0) return;
      fs.rmdirSync(dir);
    } catch {
      return;
    }
    dir = path.dirname(dir);
  }
}

function readBodySafely(absolute: string): string {
  try {
    return fs.readFileSync(absolute, 'utf8');
  } catch {
    return '';
  }
}

function writeFileAtomically(absolute: string, body: string): void {
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  const tmp = `${absolute}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    fs.writeFileSync(tmp, body, { mode: 0o644 });
    fs.renameSync(tmp, absolute);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
}

function normalizeTitle(value: string): string {
  const title = typeof value === 'string' ? value.trim() : '';
  if (!title) throw new KnowledgeError('title is required', 'bad_request', 400);
  return title.slice(0, 200);
}

function normalizeKind(value: DocumentKind): DocumentKind {
  if (!isDocumentKind(value)) {
    throw new KnowledgeError(`unknown knowledge kind: ${String(value)}`, 'bad_request', 400);
  }
  return value;
}

function normalizeEndId(value: string | null | undefined): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') {
    throw new KnowledgeError('endId must be a string', 'bad_request', 400);
  }
  return assertEndId(value.trim());
}

function normalizeTags(value: string[] | undefined): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new KnowledgeError('tags must be an array', 'bad_request', 400);
  const tags: string[] = [];
  for (const tag of value) {
    if (typeof tag !== 'string') throw new KnowledgeError('tags must be strings', 'bad_request', 400);
    const trimmed = tag.trim().slice(0, 40);
    if (trimmed && !tags.includes(trimmed)) tags.push(trimmed);
    if (tags.length >= 20) break;
  }
  return tags;
}

function normalizeSummary(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw new KnowledgeError('summary must be a string', 'bad_request', 400);
  return value.trim().slice(0, 500) || null;
}

function cryptoRandomId(): string {
  return randomUUID();
}
