import type { DatabaseSync } from 'node:sqlite';
import type { AttachmentRow, CreateAttachmentInput } from '../../types/attachments.js';
import type { Db } from '../db.js';
import { DbRepo } from './base.js';

export class AttachmentRepo extends DbRepo {
  constructor(
    readonly root: Db,
    db: DatabaseSync,
  ) {
    super(db);
  }

  // ---- attachments ----

  createAttachment(input: CreateAttachmentInput): AttachmentRow {
    this.db
      .prepare(
        `INSERT INTO attachments
           (id, media_type, bytes, width, height, sha256, storage_path,
            session_id, workspace_id, run_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.mediaType,
        input.bytes,
        input.width,
        input.height,
        input.sha256,
        input.storagePath,
        input.sessionId ?? null,
        input.workspaceId ?? null,
        input.runId ?? null,
        Date.now(),
      );
    return this.getAttachment(input.id) as AttachmentRow;
  }

  getAttachment(id: string): AttachmentRow | undefined {
    return this.db
      .prepare(
        `SELECT id, media_type AS mediaType, bytes, width, height, sha256,
                storage_path AS storagePath, session_id AS sessionId,
                workspace_id AS workspaceId, run_id AS runId, created_at AS createdAt
         FROM attachments WHERE id = ?`,
      )
      .get(id) as unknown as AttachmentRow | undefined;
  }

  bindAttachment(id: string, input: {
    sessionId?: string | null;
    workspaceId?: string | null;
    runId?: string | null;
  }): AttachmentRow | undefined {
    const current = this.getAttachment(id);
    if (!current) return undefined;
    this.db
      .prepare(
        `UPDATE attachments SET session_id = ?, workspace_id = ?, run_id = ?
         WHERE id = ?`,
      )
      .run(
        input.sessionId !== undefined ? input.sessionId : current.sessionId,
        input.workspaceId !== undefined ? input.workspaceId : current.workspaceId,
        input.runId !== undefined ? input.runId : current.runId,
        id,
      );
    return this.getAttachment(id);
  }

  deleteAttachment(id: string): void {
    this.db.prepare(`DELETE FROM attachments WHERE id = ?`).run(id);
  }

  listAttachmentsForSession(sessionId: string): AttachmentRow[] {
    return this.db
      .prepare(
        `SELECT id, media_type AS mediaType, bytes, width, height, sha256,
                storage_path AS storagePath, session_id AS sessionId,
                workspace_id AS workspaceId, run_id AS runId, created_at AS createdAt
         FROM attachments WHERE session_id = ? ORDER BY created_at ASC`,
      )
      .all(sessionId) as unknown as AttachmentRow[];
  }

  listAttachmentsForSessionBefore(sessionId: string, cutoffMs: number): AttachmentRow[] {
    return this.db
      .prepare(
        `SELECT id, media_type AS mediaType, bytes, width, height, sha256,
                storage_path AS storagePath, session_id AS sessionId,
                workspace_id AS workspaceId, run_id AS runId, created_at AS createdAt
         FROM attachments WHERE session_id = ? AND created_at < ? ORDER BY created_at ASC`,
      )
      .all(sessionId, cutoffMs) as unknown as AttachmentRow[];
  }

  listAttachmentsForWorkspace(workspaceId: string): AttachmentRow[] {
    return this.db
      .prepare(
        `SELECT id, media_type AS mediaType, bytes, width, height, sha256,
                storage_path AS storagePath, session_id AS sessionId,
                workspace_id AS workspaceId, run_id AS runId, created_at AS createdAt
         FROM attachments WHERE workspace_id = ? ORDER BY created_at ASC`,
      )
      .all(workspaceId) as unknown as AttachmentRow[];
  }
}
