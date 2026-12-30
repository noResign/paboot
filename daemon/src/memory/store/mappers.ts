import { createHash } from 'node:crypto';
import type {
  MemoryDocument,
  MemoryEpisode,
  MemoryItem,
  MemoryScope,
  MemorySessionSnapshot,
} from '../types.js';
import { type MemorySearchHit, type MemorySearchKind } from './shared.js';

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

export interface RawItem extends Omit<MemoryItem, 'keywords'> {
  keywordsJson: string;
}

export function mapItem(row: RawItem): MemoryItem {
  return {
    id: row.id,
    scope: row.scope,
    endId: row.endId,
    agentId: row.agentId ?? null,
    category: row.category,
    topicKey: row.topicKey,
    content: row.content,
    keywords: parseStringArray(row.keywordsJson),
    authority: row.authority,
    shareClass: row.shareClass,
    promotedFrom: row.promotedFrom,
    confidence: Number(row.confidence),
    importance: Number(row.importance),
    sensitivity: row.sensitivity,
    status: row.status,
    hitCount: Number(row.hitCount ?? 0),
    lastUsedAt: row.lastUsedAt === null ? null : Number(row.lastUsedAt),
    createdAt: Number(row.createdAt),
    updatedAt: Number(row.updatedAt),
  };
}

export interface RawEpisode extends Omit<MemoryEpisode, 'outcomes' | 'filesRead' | 'filesModified'> {
  outcomesJson: string;
  filesReadJson: string;
  filesModifiedJson: string;
}

export function mapEpisode(row: RawEpisode): MemoryEpisode {
  return {
    id: row.id,
    scope: row.scope,
    endId: row.endId,
    sessionId: row.sessionId,
    lastRunId: row.lastRunId,
    title: row.title,
    summary: row.summary,
    outcomes: parseStringArray(row.outcomesJson),
    handoff: row.handoff,
    filesRead: parseStringArray(row.filesReadJson),
    filesModified: parseStringArray(row.filesModifiedJson),
    sensitivity: row.sensitivity,
    createdAt: Number(row.createdAt),
    updatedAt: Number(row.updatedAt),
  };
}

export interface RawSessionSnapshot {
  sessionId: string;
  agentId: string;
  scope: MemoryScope;
  markdown: string;
  itemIdsJson: string;
  truncated: number;
  createdAt: number;
}

export function mapSessionSnapshot(row: RawSessionSnapshot): MemorySessionSnapshot {
  return {
    sessionId: row.sessionId,
    agentId: row.agentId ?? '',
    scope: row.scope,
    markdown: row.markdown,
    itemIds: parseStringArray(row.itemIdsJson),
    truncated: Number(row.truncated) === 1,
    createdAt: Number(row.createdAt),
  };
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

export function parseStringArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export function normalizeKeywords(keywords: readonly string[] | undefined): string[] {
  if (!keywords) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of keywords) {
    const cleaned = raw.normalize('NFKC').trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned.slice(0, 60));
    if (out.length >= 16) break;
  }
  return out;
}

/**
 * Deterministic topic key within `(scope, category)`. Explicit keys from the
 * model or user are slugified; missing keys derive a compact stable key from
 * normalized content so identical statements upsert cleanly.
 */
export function normalizeTopicKey(rawTopicKey: string | null | undefined, fallbackContent: string): string {
  const candidate = (rawTopicKey ?? '').normalize('NFKC').trim().toLowerCase();
  if (candidate !== '') {
    const slug = candidate
      .replace(/[\s/\\:|]+/g, '-')
      .replace(/[^a-z0-9\u3400-\u9fff._-]+/g, '')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 64);
    if (slug !== '') return slug;
  }
  const normalized = fallbackContent.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
  const digest = createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 12);
  const readable = normalized.replace(/[^a-z0-9\u3400-\u9fff]+/g, '').slice(0, 18);
  return readable ? `${readable}-${digest}` : `topic-${digest}`;
}

/** CRLF/NFKC normalization keeps the dedup key stable across editors. */
export function hashContent(content: string): string {
  return `sha256:${createHash('sha256').update(content.replace(/\r\n/g, '\n').trim(), 'utf8').digest('hex')}`;
}
