import type { Express } from 'express';
import type { AppContext } from '../../app/context.js';
import { filterCaptureText } from '../../memory/capture-filter.js';
import { hashContent } from '../../memory/store/index.js';
import { isMemoryEnabled } from '../../memory/settings.js';
import type {
  MemoryCategory,
  MemorySessionMode,
  MemoryShareClass,
} from '../../memory/types.js';
import { resolveMemoryOwnerAgentId } from '../../memory/types.js';
import type {
  MemoryItemResponse,
  MemoryItemsResponse,
} from '../../types/api.js';
import { createMemoryDtoCache, toMemoryItemDto } from './dto.js';
import {
  isItemStatus,
  isMemoryCategory,
  isMemorySessionMode,
  memoryItemsFor,
  requireReadableItem,
  requireWritableItem,
  resolveScope,
} from './scope.js';

function parseKeywords(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean);
}

/** L2 memory items CRUD, promotion, message remember, and session memory mode. */
export function registerMemoryItemRoutes(app: Express, ctx: AppContext): void {
  app.get('/api/memory/items', (req, res) => {
    const target = resolveScope(ctx, req, res, { allowDisabled: true });
    if (!target) return;
    const statusRaw = req.query['status'] ?? 'active';
    if (!isItemStatus(statusRaw)) {
      res.status(400).json({ error: 'invalid memory item status', code: 'bad_request' });
      return;
    }
    const agentFilter = typeof req.query['agentId'] === 'string' ? req.query['agentId'].trim() : '';
    const filtered = memoryItemsFor(ctx, target, statusRaw).filter((item) => {
      if (!agentFilter) return true;
      if (agentFilter === 'workspace') return item.scope !== 'user' && item.agentId === null;
      if (agentFilter === 'user') return item.scope === 'user';
      return item.agentId === agentFilter;
    });
    const workspaceIds = target.policy.scopes
      .map((s) => (s.scope.startsWith('workspace:') ? s.scope.slice('workspace:'.length) : null))
      .filter((id): id is string => id !== null);
    const cache = createMemoryDtoCache(ctx, workspaceIds);
    const items = filtered.map((item) => toMemoryItemDto(ctx, item, cache));
    res.json({ items } satisfies MemoryItemsResponse);
  });

  app.get('/api/memory/items/:id', (req, res) => {
    const target = resolveScope(ctx, req, res, { allowDisabled: true });
    if (!target) return;
    const item = requireReadableItem(ctx, req, res, target);
    if (!item) return;
    res.json({ item: toMemoryItemDto(ctx, item) } satisfies MemoryItemResponse);
  });

  app.post('/api/memory/items', (req, res) => {
    const target = resolveScope(ctx, req, res);
    if (!target) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawContent = typeof body['content'] === 'string' ? body['content'] : '';
    const content = filterCaptureText(rawContent).trim();
    if (content === '') {
      res.status(400).json({ error: 'content is required', code: 'bad_request' });
      return;
    }
    const defaultCategory: MemoryCategory =
      target.workspace?.family === 'dev' ? 'convention' : 'preference';
    const category =
      body['category'] === undefined
        ? defaultCategory
        : isMemoryCategory(body['category'])
          ? body['category']
          : null;
    if (!category) {
      res.status(400).json({ error: 'invalid memory category', code: 'bad_request' });
      return;
    }
    const sensitivity =
      body['sensitivity'] === undefined
        ? 'normal'
        : body['sensitivity'] === 'normal' || body['sensitivity'] === 'private'
          ? body['sensitivity']
          : null;
    if (!sensitivity) {
      res.status(400).json({ error: 'invalid sensitivity', code: 'bad_request' });
      return;
    }
    const topicKey = typeof body['topicKey'] === 'string' ? body['topicKey'].trim() : undefined;
    const keywords = parseKeywords(body['keywords']);
    let agentId: string | null = null;
    if (body['agentId'] !== undefined && body['agentId'] !== null && body['agentId'] !== '') {
      if (typeof body['agentId'] !== 'string' || target.scope === 'user' || !target.workspace) {
        res.status(400).json({ error: 'invalid agentId for this memory scope', code: 'bad_request' });
        return;
      }
      const agent = ctx.db.agents.getAgent(body['agentId'].trim());
      const resolvedOwner =
        agent && agent.workspace_id === target.workspace.id ? resolveMemoryOwnerAgentId(agent) : null;
      if (!resolvedOwner) {
        res.status(400).json({ error: 'bot not found in workspace', code: 'bad_request' });
        return;
      }
      agentId = resolvedOwner;
    }

    const created = ctx.memory!.items.upsertItem({
      scope: target.scope,
      endId: null,
      agentId,
      category,
      topicKey,
      content,
      keywords,
      authority: 'user_confirmed',
      shareClass: target.scope === 'user' ? 'portable' : null,
      confidence: 1.0,
      importance: 0.9,
      sensitivity,
    });
    if (!created) {
      res.status(400).json({ error: 'could not create memory item', code: 'bad_request' });
      return;
    }
    res.status(201).json({ item: toMemoryItemDto(ctx, created) } satisfies MemoryItemResponse);
  });

  app.patch('/api/memory/items/:id', (req, res) => {
    const target = resolveScope(ctx, req, res);
    if (!target) return;
    const existing = requireWritableItem(ctx, req, res, target);
    if (!existing) return;

    const body = (req.body ?? {}) as Record<string, unknown>;
    const patch: {
      category?: MemoryCategory;
      topicKey?: string;
      content?: string;
      keywords?: string[];
      sensitivity?: 'normal' | 'private';
    } = {};

    if (body['content'] !== undefined) {
      if (typeof body['content'] !== 'string' || filterCaptureText(body['content']).trim() === '') {
        res.status(400).json({ error: 'content must be a non-empty string', code: 'bad_request' });
        return;
      }
      patch.content = filterCaptureText(body['content']).trim();
    }
    if (body['category'] !== undefined) {
      if (!isMemoryCategory(body['category'])) {
        res.status(400).json({ error: 'invalid memory category', code: 'bad_request' });
        return;
      }
      patch.category = body['category'];
    }
    if (body['topicKey'] !== undefined) {
      if (typeof body['topicKey'] !== 'string') {
        res.status(400).json({ error: 'topicKey must be a string', code: 'bad_request' });
        return;
      }
      patch.topicKey = body['topicKey'].trim();
    }
    if (body['keywords'] !== undefined) {
      const keywords = parseKeywords(body['keywords']);
      if (!keywords) {
        res.status(400).json({ error: 'keywords must be an array of strings', code: 'bad_request' });
        return;
      }
      patch.keywords = keywords;
    }
    if (body['sensitivity'] !== undefined) {
      if (body['sensitivity'] !== 'normal' && body['sensitivity'] !== 'private') {
        res.status(400).json({ error: 'invalid sensitivity', code: 'bad_request' });
        return;
      }
      patch.sensitivity = body['sensitivity'];
    }

    if (Object.keys(patch).length === 0) {
      res.status(400).json({ error: 'at least one field is required', code: 'bad_request' });
      return;
    }

    const updated = ctx.memory!.items.updateItem(existing.id, patch, { confirm: true });
    res.json({ item: toMemoryItemDto(ctx, updated ?? existing) } satisfies MemoryItemResponse);
  });

  app.delete('/api/memory/items/:id', (req, res) => {
    const target = resolveScope(ctx, req, res, { allowDisabled: true });
    if (!target) return;
    const item = requireWritableItem(ctx, req, res, target);
    if (!item) return;
    ctx.memory!.items.forgetItem(item.id, 'operator_forget');
    res.json({ ok: true, id: item.id });
  });

  app.post('/api/memory/items/:id/promote', (req, res) => {
    const target = resolveScope(ctx, req, res);
    if (!target) return;
    if (target.scope === 'user') {
      res.status(400).json({ error: 'item is already in user scope', code: 'already_user_scope' });
      return;
    }
    const item = requireWritableItem(ctx, req, res, target);
    if (!item) return;
    const shareClass = (req.body?.['shareClass'] ?? 'portable') as MemoryShareClass;
    if (shareClass !== 'portable' && shareClass !== 'personal' && shareClass !== 'life_only') {
      res.status(400).json({ error: 'invalid shareClass', code: 'bad_request' });
      return;
    }
    const promoted = ctx.memory!.items.promoteItem(item.id, shareClass);
    if (!promoted) {
      res.status(400).json({ error: 'item cannot be promoted', code: 'promote_rejected' });
      return;
    }
    res.json({ ok: true, item: toMemoryItemDto(ctx, promoted) });
  });

  app.post('/api/memory/remember', (req, res) => {
    const sessionId = typeof req.body?.['sessionId'] === 'string' ? req.body['sessionId'] : null;
    const messageId = Number(req.body?.['messageId']);
    if (!sessionId || !Number.isInteger(messageId)) {
      res.status(400).json({ error: 'sessionId and messageId are required', code: 'bad_request' });
      return;
    }
    const session = ctx.db.sessions.getSession(sessionId);
    if (!session?.workspace_id) {
      res.status(404).json({ error: 'session not found', code: 'session_not_found' });
      return;
    }
    const workspace = ctx.db.workspaces.getWorkspace(session.workspace_id);
    if (!workspace || !isMemoryEnabled(workspace, ctx.db.workspaces.getMemorySettings(workspace.id))) {
      res.status(400).json({ error: 'memory is not enabled for this workspace', code: 'memory_not_enabled' });
      return;
    }
    if (session.memory_mode === 'off') {
      res.status(400).json({ error: 'memory is disabled for this session', code: 'memory_disabled' });
      return;
    }
    const message = ctx.db.messages.listMessages(session.id).find((row) => row.id === messageId);
    if (!message) {
      res.status(404).json({ error: 'message not found', code: 'message_not_found' });
      return;
    }
    const content = filterCaptureText(message.content).trim();
    if (content === '') {
      res.status(400).json({ error: 'message has no capturable content', code: 'empty_content' });
      return;
    }
    const endId = null;
    const scoped = `workspace:${workspace.id}` as const;
    if (ctx.memory!.sources.hasTombstone(scoped, endId, hashContent(content))) {
      res.status(409).json({
        error: 'this content was forgotten and cannot be re-remembered',
        code: 'forgotten_content',
      });
      return;
    }
    const directAgent = session.direct_agent_id
      ? ctx.db.agents.getAgent(session.direct_agent_id)
      : undefined;
    const rememberAgentId = resolveMemoryOwnerAgentId(directAgent);
    const result = ctx.memory!.sources.insertSource({
      scope: scoped,
      workspaceId: workspace.id,
      endId,
      kind: 'manual',
      sourceTable: 'note',
      sessionId: session.id,
      messageId: null,
      occurredAt: message.created_at,
      content,
      status: 'extracted',
      meta: {
        rememberedFromMessageId: message.id,
        ...(rememberAgentId ? { agentId: rememberAgentId } : {}),
      },
    });
    const item = ctx.memory!.items.upsertItem(
      {
        scope: scoped,
        endId,
        agentId: rememberAgentId,
        category: workspace.family === 'dev' ? 'convention' : 'context',
        content: content.slice(0, 240),
        authority: 'user_confirmed',
        confidence: 1.0,
        importance: 0.85,
      },
      [{ sourceId: result.source.id, quote: content.slice(0, 240) }],
    );
    res.json({
      ok: true,
      sourceId: result.source.id,
      ...(item ? { item: toMemoryItemDto(ctx, item) } : {}),
    });
  });

  app.patch('/api/memory/session', (req, res) => {
    const sessionId = typeof req.body?.['sessionId'] === 'string' ? req.body['sessionId'] : null;
    const mode = req.body?.['mode'];
    if (!sessionId || !isMemorySessionMode(mode)) {
      res.status(400).json({ error: 'sessionId and a valid mode are required', code: 'bad_request' });
      return;
    }
    const session = ctx.db.sessions.getSession(sessionId);
    if (!session) {
      res.status(404).json({ error: 'session not found', code: 'session_not_found' });
      return;
    }
    const workspace = session.workspace_id ? ctx.db.workspaces.getWorkspace(session.workspace_id) : undefined;
    if (!workspace) {
      res.status(404).json({ error: 'workspace not found', code: 'workspace_not_found' });
      return;
    }
    if (session.kind !== 'chat') {
      res.status(400).json({ error: 'only chat sessions have memory', code: 'session_not_chat' });
      return;
    }
    const previousMode = session.memory_mode;
    ctx.db.sessions.setSessionMemoryMode(session.id, mode as MemorySessionMode);
    if (previousMode !== mode) {
      ctx.memory?.items.clearSessionSnapshot(session.id);
    }
    if (previousMode === 'off' && mode !== 'off') {
      ctx.db.sessions.setSessionMemoryCaptureAfterMessageId(
        session.id,
        ctx.db.sessions.maxMessageId(session.id),
      );
    }
    res.json({ sessionId: session.id, mode });
  });
}
