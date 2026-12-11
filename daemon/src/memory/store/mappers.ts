import { createHash } from 'node:crypto';
import type {
  EntityKind,
  MemoryClaim,
  MemoryDocument,
  MemoryEntity,
  MemoryObservation,
  MemoryScope,
  MemorySessionSummary,
  UpsertObservationInput,
} from '../types.js';
import { type MemorySearchKind, type MemorySearchHit } from './shared.js';

export interface RawSearchRow {
  scope: MemoryScope;
  endId: string | null;
  kind: MemorySearchKind;
  refId: string;
  authority: string | null;
  documentId: string | null;
  chunkNo: number | null;
  text: string;
  score?: number;
  rank?: number;
}

export function dedupeHits(rows: readonly RawSearchRow[]): MemorySearchHit[] {
  const seen = new Set<string>();
  const hits: MemorySearchHit[] = [];
  for (const row of rows) {
    const key = `${row.kind}:${row.refId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    hits.push({
      kind: row.kind,
      refId: row.refId,
      scope: row.scope,
      endId: row.endId,
      authority: row.authority,
      text: row.text,
      score: Number(row.score ?? 0),
      documentId: row.documentId,
      chunkNo: row.chunkNo,
    });
  }
  return hits;
}

export function codepointLength(value: string): number {
  return Array.from(value).length;
}

export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

export function countOccurrences(haystack: string, needle: string): number {
  if (needle === '') return 0;
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index >= 0) {
    count += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

export interface RawObservation extends Omit<MemoryObservation, 'facts' | 'concepts' | 'filesRead' | 'filesModified' | 'evidence'> {
  factsJson: string;
  conceptsJson: string;
  filesReadJson: string;
  filesModifiedJson: string;
  evidenceJson: string;
}

export function mapObservation(row: RawObservation): MemoryObservation {
  return {
    ...row,
    facts: parseStringArray(row.factsJson),
    concepts: parseStringArray(row.conceptsJson),
    filesRead: parseStringArray(row.filesReadJson),
    filesModified: parseStringArray(row.filesModifiedJson),
    evidence: parseEvidenceArray(row.evidenceJson),
  };
}

export function parseEvidenceArray(value: string): { runId: string; seq: number }[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is { runId: string; seq: number } =>
        item !== null &&
        typeof item === 'object' &&
        typeof (item as { runId?: unknown }).runId === 'string' &&
        typeof (item as { seq?: unknown }).seq === 'number',
    );
  } catch {
    return [];
  }
}

export interface RawSummary extends Omit<MemorySessionSummary, 'filesRead' | 'filesEdited'> {
  filesReadJson: string;
  filesEditedJson: string;
}

export function mapSummary(row: RawSummary): MemorySessionSummary {
  return {
    ...row,
    filesRead: parseStringArray(row.filesReadJson),
    filesEdited: parseStringArray(row.filesEditedJson),
  };
}

export function observationHash(input: UpsertObservationInput): string {
  return hashContent(
    JSON.stringify({
      type: input.type,
      title: input.title,
      subtitle: input.subtitle ?? null,
      facts: input.facts ?? [],
      narrative: input.narrative ?? null,
      filesRead: input.filesRead ?? [],
      filesModified: input.filesModified ?? [],
    }),
  );
}

export interface RawEntity extends Omit<MemoryEntity, 'aliases'> {
  aliasesJson: string;
}

export function mapEntity(row: RawEntity): MemoryEntity {
  return { ...row, aliases: parseStringArray(row.aliasesJson) };
}

export function normalizeEntityName(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
}

export function entityRelation(kind: EntityKind): string {
  switch (kind) {
    case 'person':
      return 'same_person';
    case 'place':
      return 'same_place';
    case 'org':
      return 'same_org';
    case 'pet':
      return 'same_pet';
    case 'project':
      return 'same_project';
    case 'thing':
      return 'same_thing';
  }
}

export interface RawDocument extends Omit<MemoryDocument, 'tags'> {
  tagsJson: string;
}

export function mapDocument(row: RawDocument): MemoryDocument {
  return {
    ...row,
    tags: parseStringArray(row.tagsJson),
  };
}

/**
 * Chunk by headings and paragraphs, then hard-split any oversized block.
 * 2000 characters is roughly the 500-token cap from the design notes.
 */
export function chunkDocument(body: string, title: string, summary: string, maxChars = 2000): string[] {
  const text = body.replace(/\r\n/g, '\n').trim();
  if (text === '') {
    const fallback = `${title}\n${summary}`.trim();
    return [fallback === '' ? title : fallback];
  }
  const blocks: string[] = [];
  let current = '';
  for (const line of text.split('\n')) {
    const heading = /^#{1,6}\s/.test(line);
    if (heading && current.trim() !== '') {
      blocks.push(current.trim());
      current = '';
    }
    current += `${line}\n`;
    if (current.length >= maxChars) {
      blocks.push(current.trim());
      current = '';
    }
  }
  if (current.trim() !== '') blocks.push(current.trim());

  const chunks: string[] = [];
  for (const block of blocks) {
    for (let start = 0; start < block.length; start += maxChars) {
      chunks.push(block.slice(start, start + maxChars));
    }
  }
  return chunks.length === 0 ? [title] : chunks;
}

export interface RawClaim extends Omit<MemoryClaim, 'reinforcementDates'> {
  reinforcementDates: string;
}

export function mapClaim(row: RawClaim): MemoryClaim {
  return {
    ...row,
    reinforcementDates: parseStringArray(row.reinforcementDates),
  };
}

export function parseStringArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export function normalizeObject(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
}

/** Latin words + CJK bigrams; used only for Tier-1 candidate scoring. */
export function tokenizeForDedup(value: string): Set<string> {
  const text = value.normalize('NFKC').toLowerCase();
  const tokens = new Set<string>();
  for (const match of text.matchAll(/[a-z0-9][a-z0-9._-]{1,}/g)) tokens.add(match[0]);
  for (const sequence of text.match(/[㐀-鿿]+/g) ?? []) {
    const chars = Array.from(sequence);
    if (chars.length === 1) tokens.add(chars[0]!);
    for (let index = 0; index + 2 <= chars.length; index += 1) {
      tokens.add(chars.slice(index, index + 2).join(''));
    }
  }
  return tokens;
}

/** CRLF/NFKC normalization keeps the dedup key stable across editors. */
export function hashContent(content: string): string {
  return `sha256:${createHash('sha256').update(content.replace(/\r\n/g, '\n').trim(), 'utf8').digest('hex')}`;
}
