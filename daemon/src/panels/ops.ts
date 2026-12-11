import { randomUUID } from 'node:crypto';
import type { Db } from '../db/db.js';
import type { PanelOpDto } from '../types/api.js';

export const MAX_PENDING_OPS = 20;
export const MAX_NOTE_CHARS = 2_000;

export type PanelOp = PanelOpDto;

export function newOpId(): string {
  return `op_${randomUUID()}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanAgentId(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function sanitize(value: unknown, index: number): PanelOp | null {
  // Pre-ops meetings stored plain strings; treat them as untargeted notes.
  if (typeof value === 'string') {
    const text = value.trim();
    return text
      ? { id: `legacy_${index}`, kind: 'note', text: text.slice(0, MAX_NOTE_CHARS), agentId: null, createdAt: 0 }
      : null;
  }
  if (!isRecord(value)) return null;
  const id = typeof value.id === 'string' && value.id ? value.id : newOpId();
  const createdAt =
    typeof value.createdAt === 'number' && Number.isFinite(value.createdAt) ? value.createdAt : 0;
  switch (value.kind) {
    case 'note': {
      const text = typeof value.text === 'string' ? value.text.trim() : '';
      if (!text) return null;
      return {
        id,
        kind: 'note',
        text: text.slice(0, MAX_NOTE_CHARS),
        agentId: cleanAgentId(value.agentId),
        createdAt,
      };
    }
    case 'rerun': {
      const agentId = cleanAgentId(value.agentId);
      return agentId ? { id, kind: 'rerun', agentId, createdAt } : null;
    }
    case 'converge':
      return { id, kind: 'converge', createdAt };
    case 'extend':
      return { id, kind: 'extend', createdAt };
    default:
      return null;
  }
}

export function parseOps(raw: string | null | undefined): PanelOp[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed
    .map((item, index) => sanitize(item, index))
    .filter((op): op is PanelOp => op !== null)
    .slice(-MAX_PENDING_OPS);
}

export function readOps(db: Db, panelId: string): PanelOp[] {
  return parseOps(db.turns.getPanel(panelId)?.pending_notes);
}

function writeOps(db: Db, panelId: string, ops: PanelOp[]): void {
  db.turns.updatePanel(panelId, { pendingNotes: JSON.stringify(ops.slice(-MAX_PENDING_OPS)) });
}

export function addOp(db: Db, panelId: string, op: PanelOp): PanelOp {
  const ops = readOps(db, panelId);
  ops.push(op);
  writeOps(db, panelId, ops);
  return op;
}

/** Edit a queued note. Other op kinds are immutable. */
export function patchNote(
  db: Db,
  panelId: string,
  opId: string,
  patch: { text?: string; agentId?: string | null },
): PanelOp | null {
  const ops = readOps(db, panelId);
  const index = ops.findIndex((op) => op.id === opId);
  if (index === -1) return null;
  const current = ops[index]!;
  if (current.kind !== 'note') return null;
  const text = patch.text !== undefined ? patch.text.trim().slice(0, MAX_NOTE_CHARS) : current.text;
  if (!text) return null;
  const next: PanelOp = {
    ...current,
    text,
    agentId:
      patch.agentId !== undefined ? cleanAgentId(patch.agentId) : current.agentId,
  };
  ops[index] = next;
  writeOps(db, panelId, ops);
  return next;
}

export function removeOp(db: Db, panelId: string, opId: string): boolean {
  const ops = readOps(db, panelId);
  const next = ops.filter((op) => op.id !== opId);
  if (next.length === ops.length) return false;
  writeOps(db, panelId, next);
  return true;
}

/** Notes that should enter the current debate round for these advisors. */
export function consumeNotesForAdvisees(
  db: Db,
  panelId: string,
  advisorIds: ReadonlySet<string>,
): Extract<PanelOp, { kind: 'note' }>[] {
  const ops = readOps(db, panelId);
  const taken: Extract<PanelOp, { kind: 'note' }>[] = [];
  const kept: PanelOp[] = [];
  for (const op of ops) {
    if (op.kind === 'note' && (op.agentId === null || advisorIds.has(op.agentId))) {
      taken.push(op);
    } else {
      kept.push(op);
    }
  }
  if (taken.length > 0) writeOps(db, panelId, kept);
  return taken;
}

/** Everything still queued right before synthesis. */
export function consumeRemainingNotes(db: Db, panelId: string): Extract<PanelOp, { kind: 'note' }>[] {
  const ops = readOps(db, panelId);
  const taken = ops.filter((op): op is Extract<PanelOp, { kind: 'note' }> => op.kind === 'note');
  if (taken.length > 0) writeOps(db, panelId, ops.filter((op) => op.kind !== 'note'));
  return taken;
}

export function consumeControl(
  db: Db,
  panelId: string,
): { converge: boolean; extendCount: number } {
  const ops = readOps(db, panelId);
  const converge = ops.some((op) => op.kind === 'converge');
  const extendCount = ops.filter((op) => op.kind === 'extend').length;
  if (!converge && extendCount === 0) return { converge, extendCount };
  writeOps(
    db,
    panelId,
    ops.filter((op) => op.kind !== 'converge' && op.kind !== 'extend'),
  );
  return { converge, extendCount };
}

/** Advisor ids queued for a final retry before synthesis (deduped, order kept). */
export function consumeReruns(db: Db, panelId: string): string[] {
  const ops = readOps(db, panelId);
  const ids: string[] = [];
  for (const op of ops) {
    if (op.kind === 'rerun' && !ids.includes(op.agentId)) ids.push(op.agentId);
  }
  if (ids.length > 0) writeOps(db, panelId, ops.filter((op) => op.kind !== 'rerun'));
  return ids;
}
