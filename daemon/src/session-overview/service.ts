import { randomBytes } from 'node:crypto';
import type { AppContext } from '../app/context.js';
import type { SessionOverviewItemRow } from '../db/db.js';
import type { SessionOverviewItemDto } from '../types/api.js';

export const MAX_OVERVIEW_CONTENT_CHARS = 160;
export const MAX_AI_OVERVIEW_ITEMS = 10;
export const MAX_USER_OVERVIEW_ITEMS = 20;
export const MAX_AI_OVERVIEW_OPS_PER_CALL = 20;

export const SESSION_OVERVIEW_TOOL_GUIDANCE = [
  '## 会话概览工具',
  '每个会话右上角都有一个「会话概览」面板，用于记录本会话的关键进展、重要决策或结论（简洁的提纲式短句列表，建议每条 20～40 字，最多 10 条）。',
  '当本会话达成阶段性进展、明确结论、重要变更或关键阻塞时，可顺手调用 `session_overview_update` 追加或合并条目（优先用 `merge` / `update` / `remove` 保持精简，不要记流水账，也不要修改或删除用户手写条目）；闲聊或单纯查代码无需更新；需要查看当前条目 ID 时调用 `session_overview_get`。',
].join('\n');

export class SessionOverviewError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'SessionOverviewError';
  }
}

export type AiOverviewOperation =
  | { op: 'add'; content: string }
  | { op: 'update'; id: string; content: string }
  | { op: 'merge'; ids: string[]; content: string }
  | { op: 'remove'; id: string };

export function toSessionOverviewItemDto(row: SessionOverviewItemRow): SessionOverviewItemDto {
  return {
    id: row.id,
    content: row.content,
    source: row.source === 'user' ? 'user' : 'ai',
    authorAgentId: row.author_agent_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function generateItemId(): string {
  return randomBytes(4).toString('hex');
}

function normalizeContent(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new SessionOverviewError(400, 'invalid_content', 'content must be a non-empty string');
  }
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    throw new SessionOverviewError(400, 'invalid_content', 'content cannot be empty');
  }
  if (normalized.length > MAX_OVERVIEW_CONTENT_CHARS) {
    throw new SessionOverviewError(
      400,
      'content_too_long',
      `content must be at most ${MAX_OVERVIEW_CONTENT_CHARS} characters (got ${normalized.length})`,
    );
  }
  return normalized;
}

function publishOverview(ctx: AppContext, sessionId: string): SessionOverviewItemDto[] {
  const items = listSessionOverview(ctx, sessionId);
  ctx.sessionNotifier.publish(sessionId, {
    type: 'overview_updated',
    sessionId,
    items,
  });
  return items;
}

export function listSessionOverview(ctx: AppContext, sessionId: string): SessionOverviewItemDto[] {
  return ctx.db.sessionOverview.listItems(sessionId).map(toSessionOverviewItemDto);
}

export function addUserOverviewItem(
  ctx: AppContext,
  sessionId: string,
  rawContent: unknown,
): { item: SessionOverviewItemDto; items: SessionOverviewItemDto[] } {
  const content = normalizeContent(rawContent);
  const created = ctx.db.transaction(() => {
    const existing = ctx.db.sessionOverview.listItems(sessionId);
    if (existing.length >= MAX_USER_OVERVIEW_ITEMS) {
      throw new SessionOverviewError(
        400,
        'overview_limit_reached',
        `会话概览最多保留 ${MAX_USER_OVERVIEW_ITEMS} 条，请先删除过时条目`,
      );
    }
    const now = Date.now();
    return ctx.db.sessionOverview.insertItem({
      id: generateItemId(),
      sessionId,
      content,
      source: 'user',
      authorAgentId: null,
      createdAt: now,
      updatedAt: now,
    });
  });
  const items = publishOverview(ctx, sessionId);
  return { item: toSessionOverviewItemDto(created), items };
}

export function updateUserOverviewItem(
  ctx: AppContext,
  sessionId: string,
  itemId: string,
  rawContent: unknown,
): { item: SessionOverviewItemDto; items: SessionOverviewItemDto[] } {
  const content = normalizeContent(rawContent);
  const updated = ctx.db.transaction(() => {
    const existing = ctx.db.sessionOverview.getItem(sessionId, itemId);
    if (!existing) {
      throw new SessionOverviewError(404, 'item_not_found', `overview item not found: ${itemId}`);
    }
    const now = Date.now();
    // Editing an item promotes it to `user` so future AI consolidations respect manual edits.
    ctx.db.sessionOverview.updateItem(sessionId, itemId, {
      content,
      source: 'user',
      updatedAt: now,
    });
    return ctx.db.sessionOverview.getItem(sessionId, itemId)!;
  });
  const items = publishOverview(ctx, sessionId);
  return { item: toSessionOverviewItemDto(updated), items };
}

export function deleteUserOverviewItem(
  ctx: AppContext,
  sessionId: string,
  itemId: string,
): { items: SessionOverviewItemDto[] } {
  const deleted = ctx.db.sessionOverview.deleteItem(sessionId, itemId);
  if (!deleted) {
    throw new SessionOverviewError(404, 'item_not_found', `overview item not found: ${itemId}`);
  }
  const items = publishOverview(ctx, sessionId);
  return { items };
}

export function parseAiOverviewOperations(raw: unknown): AiOverviewOperation[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new SessionOverviewError(
      400,
      'invalid_operations',
      'operations must be a non-empty array',
    );
  }
  if (raw.length > MAX_AI_OVERVIEW_OPS_PER_CALL) {
    throw new SessionOverviewError(
      400,
      'too_many_operations',
      `at most ${MAX_AI_OVERVIEW_OPS_PER_CALL} operations per call`,
    );
  }
  const out: AiOverviewOperation[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') {
      throw new SessionOverviewError(400, 'invalid_operations', 'each operation must be an object');
    }
    const rec = entry as Record<string, unknown>;
    const op = rec['op'];
    if (op === 'add') {
      out.push({ op: 'add', content: normalizeContent(rec['content']) });
    } else if (op === 'update') {
      const id = typeof rec['id'] === 'string' ? rec['id'].trim() : '';
      if (!id) throw new SessionOverviewError(400, 'invalid_operations', 'update requires id');
      out.push({ op: 'update', id, content: normalizeContent(rec['content']) });
    } else if (op === 'merge') {
      const ids = Array.isArray(rec['ids'])
        ? [...new Set(rec['ids'].filter((v): v is string => typeof v === 'string').map((v) => v.trim()).filter(Boolean))]
        : [];
      if (ids.length < 2) {
        throw new SessionOverviewError(
          400,
          'invalid_operations',
          'merge requires at least 2 unique ids',
        );
      }
      out.push({ op: 'merge', ids, content: normalizeContent(rec['content']) });
    } else if (op === 'remove') {
      const id = typeof rec['id'] === 'string' ? rec['id'].trim() : '';
      if (!id) throw new SessionOverviewError(400, 'invalid_operations', 'remove requires id');
      out.push({ op: 'remove', id });
    } else {
      throw new SessionOverviewError(
        400,
        'invalid_operations',
        `unsupported operation: ${String(op)}`,
      );
    }
  }
  return out;
}

export function applyAiOverviewOperations(
  ctx: AppContext,
  sessionId: string,
  operations: readonly AiOverviewOperation[],
  authorAgentId: string | null,
): { applied: number; items: SessionOverviewItemDto[] } {
  if (operations.length === 0) {
    return { applied: 0, items: listSessionOverview(ctx, sessionId) };
  }

  ctx.db.transaction(() => {
    const beforeCount = ctx.db.sessionOverview.listItems(sessionId).length;
    const now = Date.now();
    let offset = 0;

    for (const op of operations) {
      if (op.op === 'add') {
        const ts = now + offset++;
        ctx.db.sessionOverview.insertItem({
          id: generateItemId(),
          sessionId,
          content: op.content,
          source: 'ai',
          authorAgentId,
          createdAt: ts,
          updatedAt: ts,
        });
      } else if (op.op === 'update') {
        const existing = ctx.db.sessionOverview.getItem(sessionId, op.id);
        if (!existing) {
          throw new SessionOverviewError(404, 'item_not_found', `overview item not found: ${op.id}`);
        }
        if (existing.source === 'user') {
          throw new SessionOverviewError(
            403,
            'user_item_protected',
            `cannot modify user-authored overview item: ${op.id}`,
          );
        }
        ctx.db.sessionOverview.updateItem(sessionId, op.id, {
          content: op.content,
          updatedAt: now + offset++,
        });
      } else if (op.op === 'merge') {
        const rows: SessionOverviewItemRow[] = [];
        for (const id of op.ids) {
          const existing = ctx.db.sessionOverview.getItem(sessionId, id);
          if (!existing) {
            throw new SessionOverviewError(404, 'item_not_found', `overview item not found: ${id}`);
          }
          if (existing.source === 'user') {
            throw new SessionOverviewError(
              403,
              'user_item_protected',
              `cannot merge user-authored overview item: ${id}`,
            );
          }
          rows.push(existing);
        }
        const earliestCreatedAt = Math.min(...rows.map((row) => row.created_at));
        for (const row of rows) {
          ctx.db.sessionOverview.deleteItem(sessionId, row.id);
        }
        ctx.db.sessionOverview.insertItem({
          id: generateItemId(),
          sessionId,
          content: op.content,
          source: 'ai',
          authorAgentId,
          createdAt: earliestCreatedAt,
          updatedAt: now + offset++,
        });
      } else if (op.op === 'remove') {
        const existing = ctx.db.sessionOverview.getItem(sessionId, op.id);
        if (!existing) {
          throw new SessionOverviewError(404, 'item_not_found', `overview item not found: ${op.id}`);
        }
        if (existing.source === 'user') {
          throw new SessionOverviewError(
            403,
            'user_item_protected',
            `cannot remove user-authored overview item: ${op.id}`,
          );
        }
        ctx.db.sessionOverview.deleteItem(sessionId, op.id);
      }
    }

    const afterCount = ctx.db.sessionOverview.listItems(sessionId).length;
    const hasAdd = operations.some((op) => op.op === 'add');
    if (afterCount > MAX_AI_OVERVIEW_ITEMS && (hasAdd || afterCount > beforeCount)) {
      throw new SessionOverviewError(
        400,
        'overview_limit_reached',
        `overview has ${afterCount} items (AI limit is ${MAX_AI_OVERVIEW_ITEMS}); merge or remove older AI items first`,
      );
    }
  });

  const items = publishOverview(ctx, sessionId);
  return { applied: operations.length, items };
}

export function buildOrganizeOverviewPrompt(items: readonly SessionOverviewItemDto[]): string {
  const existingBlock =
    items.length === 0
      ? '（当前概览为空）'
      : items
          .map(
            (item) =>
              `- [${item.id}] (${item.source === 'user' ? '用户手写，禁止修改或删除' : 'AI'}) ${item.content}`,
          )
          .join('\n');

  return [
    '请结合本会话迄今为止的对话内容，整理右上角的「会话概览」面板，使其简洁明了、一眼看懂本会话在做什么与关键结论。',
    '',
    '当前概览条目：',
    existingBlock,
    '',
    '整理要求：',
    `1. 调用 \`session_overview_update\` 完成整理：合并重复或碎片化的旧 AI 条目（\`merge\`），删除过时条目（\`remove\`），补齐遗漏的关键进展/决策/待收尾项（\`add\` / \`update\`）。`,
    `2. 每条写成 20～40 字的提纲式短句（硬上限 ${MAX_OVERVIEW_CONTENT_CHARS} 字），一眼扫完，整体尽量控制在 3～8 条以内（AI 上限 ${MAX_AI_OVERVIEW_ITEMS} 条）。`,
    '3. 严禁修改、合并或删除标记为「用户手写」的条目；若与用户手写条目重复，可精简 AI 条目。',
    '4. 完成后只回复一句简短确认（例如「已整理会话概览，共 N 条」），不要展开复述全文。',
  ].join('\n');
}
