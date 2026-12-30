import type { Express } from 'express';
import type { AppContext } from '../../app/context.js';
import { filterCaptureText } from '../../memory/capture-filter.js';
import { itemAllowed, scopeAllowsSensitivity } from '../../memory/read-policy.js';
import { normalizeTopicKey } from '../../memory/store/index.js';
import {
  resolveMemoryOwnerAgentId,
  type MemoryCategory,
  type MemoryScope,
} from '../../memory/types.js';
import type {
  MemoryEpisodeDto,
  MemoryEpisodesResponse,
  MemorySearchResponse,
  MemorySourceDto,
} from '../../types/api.js';
import { isMemoryCategory, MemoryTarget, resolveInternalTarget } from './scope.js';
import { compact, toMemoryEpisodeDto, toMemoryItemDto } from './dto.js';

function internalSearchHits(
  ctx: AppContext,
  target: MemoryTarget,
  query: string,
  limit: number,
  files: string[],
  category?: MemoryCategory,
): MemorySearchResponse {
  const hits = ctx.memory!.search.searchMemory({
    scopes: target.policy.scopes.map((item) => item.scope),
    query,
    limit: Math.max(limit * 4, limit),
    ...(category ? { category } : {}),
  });
  const out: MemorySearchResponse = { hits: [] };
  const fileMatches = (paths: string[]): boolean =>
    files.length === 0 ||
    files.some((needle) =>
      paths.some((pathValue) => pathValue.toLowerCase().includes(needle.toLowerCase())),
    );

  for (const hit of hits) {
    if (out.hits.length >= limit) break;
    if (files.length > 0 && hit.kind !== 'episode') continue;
    if (hit.kind === 'item') {
      const item = ctx.memory!.items.getItem(hit.refId);
      if (!item || !itemAllowed(item, target.policy)) continue;
      out.hits.push({
        kind: 'item',
        id: item.id,
        scope: item.scope,
        endId: item.endId,
        category: item.category,
        title: item.content,
        snippet: compact(
          item.keywords.length > 0
            ? `${item.content}（关键词：${item.keywords.join('、')}）`
            : item.content,
          240,
        ),
        score: hit.score,
      });
    } else if (hit.kind === 'episode') {
      const episode = ctx.memory!.episodes.getEpisode(hit.refId);
      const paths = episode ? [...episode.filesRead, ...episode.filesModified] : [];
      if (
        !episode ||
        !scopeAllowsSensitivity(target.policy, episode.scope, episode.sensitivity) ||
        !fileMatches(paths)
      ) {
        continue;
      }
      const detail =
        episode.handoff.trim() !== ''
          ? `${episode.summary} · 未完衔接：${episode.handoff}`
          : episode.summary || episode.outcomes.join('；');
      out.hits.push({
        kind: 'episode',
        id: episode.id,
        scope: episode.scope,
        endId: episode.endId,
        title: episode.title,
        snippet: compact(detail || episode.title, 240),
        score: hit.score,
        files: paths,
      });
    } else if (hit.kind === 'document') {
      const document = ctx.memory!.documents.getDocument(hit.refId);
      if (
        !document ||
        document.reviewStatus === 'missing' ||
        !scopeAllowsSensitivity(target.policy, document.scope, document.sensitivity)
      ) {
        continue;
      }
      out.hits.push({
        kind: 'document',
        id: document.id,
        scope: document.scope,
        endId: document.endId,
        title: document.title,
        snippet: compact(document.summary || hit.text, 240),
        score: hit.score,
        path: document.path,
      });
    }
  }
  return out;
}

/** Internal endpoints for the `paboot_memory` MCP server (server token). */
export function registerInternalMemoryRoutes(app: Express, ctx: AppContext): void {
  app.get('/api/internal/memory/search', (req, res) => {
    const target = resolveInternalTarget(ctx, req, res);
    if (!target) return;
    const query = typeof req.query['q'] === 'string' ? req.query['q'].trim() : '';
    if (!query) {
      res.status(400).json({ error: 'q is required', code: 'bad_request' });
      return;
    }
    const categoryRaw = req.query['category'];
    const category = isMemoryCategory(categoryRaw) ? categoryRaw : undefined;
    const limit = Number(req.query['limit'] ?? 20);
    const files =
      typeof req.query['files'] === 'string'
        ? req.query['files']
            .split(',')
            .map((item) => item.trim())
            .filter(Boolean)
        : [];
    res.json(
      internalSearchHits(
        ctx,
        target,
        query,
        Number.isInteger(limit) ? Math.min(Math.max(limit, 1), 100) : 20,
        files,
        category,
      ),
    );
  });

  app.get('/api/internal/memory/episodes', (req, res) => {
    const target = resolveInternalTarget(ctx, req, res);
    if (!target) return;
    const requested = Number(req.query['limit'] ?? 25);
    const limit = Number.isInteger(requested) ? Math.min(Math.max(requested, 1), 100) : 25;
    const episodes: MemoryEpisodeDto[] = [];
    for (const readScope of target.policy.scopes) {
      for (const episode of ctx.memory!.episodes.listEpisodes(readScope.scope, limit)) {
        if (!scopeAllowsSensitivity(target.policy, episode.scope, episode.sensitivity)) continue;
        episodes.push(toMemoryEpisodeDto(ctx, episode));
      }
    }
    episodes.sort((a, b) => b.updatedAt - a.updatedAt);
    res.json({ episodes: episodes.slice(0, limit) } satisfies MemoryEpisodesResponse);
  });

  app.get('/api/internal/memory/sources/:id', (req, res) => {
    const target = resolveInternalTarget(ctx, req, res);
    if (!target) return;
    const source = ctx.memory!.sources.getSource(req.params['id']!);
    if (
      !source ||
      source.status === 'excluded' ||
      !scopeAllowsSensitivity(target.policy, source.scope, source.sensitivity)
    ) {
      res.status(404).json({ error: 'source not found', code: 'source_not_found' });
      return;
    }
    res.json({
      source: {
        id: source.id,
        scope: source.scope,
        endId: source.endId,
        kind: source.kind,
        sessionId: source.sessionId,
        runId: source.runId,
        occurredAt: source.occurredAt,
        content: source.content,
        sensitivity: source.sensitivity,
        status: source.status,
      } satisfies MemorySourceDto,
    });
  });

  app.post('/api/internal/memory/save', (req, res) => {
    const target = resolveInternalTarget(ctx, req, res, { mutation: true });
    if (!target || !target.workspace) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const raw = typeof body['content'] === 'string' ? body['content'] : '';
    const content = filterCaptureText(raw).trim();
    if (content === '') {
      res.status(400).json({ error: 'content has no capturable text', code: 'empty_content' });
      return;
    }
    if (content.length > 600) {
      res.status(400).json({ error: 'content exceeds 600 characters', code: 'content_too_long' });
      return;
    }

    const sessionId = target.resolved.sessionId!;
    const session = ctx.db.sessions.getSession(sessionId);
    if (!session) {
      res.status(404).json({ error: 'session not found', code: 'session_not_found' });
      return;
    }

    const requestedScope = body['scope'];
    let writeScope: MemoryScope = target.scope;
    if (requestedScope === 'user_portable') {
      if (target.workspace.family !== 'life' && !target.policy.includesUser) {
        res.status(403).json({
          error: 'global portable profile is disabled for this workspace',
          code: 'portable_scope_disabled',
        });
        return;
      }
      writeScope = 'user';
    }

    const defaultCategory: MemoryCategory =
      writeScope === 'user' || target.workspace.family === 'life' ? 'preference' : 'convention';
    const category = isMemoryCategory(body['category']) ? body['category'] : defaultCategory;
    const topicKeyRaw = typeof body['topicKey'] === 'string' ? body['topicKey'].trim() : undefined;
    const topicKey = normalizeTopicKey(topicKeyRaw, content);
    const keywords = Array.isArray(body['keywords'])
      ? body['keywords']
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.trim())
          .filter(Boolean)
      : [];

    const sensitivity =
      writeScope === 'user'
        ? 'normal'
        : body['sensitivity'] === 'private'
          ? 'private'
          : 'normal';

    const endId = null;
    const runAgent = target.run?.agent_id
      ? ctx.db.agents.getAgent(target.run.agent_id)
      : session.direct_agent_id
        ? ctx.db.agents.getAgent(session.direct_agent_id)
        : undefined;
    const saveAgentId = writeScope === 'user' ? null : resolveMemoryOwnerAgentId(runAgent);
    const sourceResult = ctx.memory!.sources.insertSource({
      scope: writeScope,
      workspaceId: writeScope === 'user' ? null : target.workspace.id,
      endId,
      kind: 'manual',
      sourceTable: 'note',
      sessionId,
      runId: target.run?.id ?? null,
      messageId: null,
      occurredAt: Date.now(),
      content,
      sensitivity,
      status: 'extracted',
      meta: {
        origin: 'mcp_memory_save',
        ...(saveAgentId ? { agentId: saveAgentId } : {}),
      },
    });

    // Explicit `memory_save` overrides any earlier topic tombstone and updates
    // prior `user_confirmed` items on the same topic when requested in chat.
    ctx.memory!.sources.removeTopicTombstone(writeScope, topicKey);

    const item = ctx.memory!.items.upsertItem(
      {
        scope: writeScope,
        endId,
        agentId: saveAgentId,
        category,
        topicKey,
        content,
        keywords,
        authority: 'user_confirmed',
        shareClass: writeScope === 'user' ? 'portable' : null,
        confidence: 1.0,
        importance: 0.85,
        sensitivity,
      },
      [{ sourceId: sourceResult.source.id, quote: content }],
    );
    if (!item) {
      res.status(400).json({ error: 'could not save memory item', code: 'save_failed' });
      return;
    }
    res.json({ ok: true, item: toMemoryItemDto(ctx, item) });
  });

  app.post('/api/internal/memory/forget', (req, res) => {
    const target = resolveInternalTarget(ctx, req, res, { mutation: true });
    if (!target) return;
    const rawId = typeof req.body?.['itemId'] === 'string' ? req.body['itemId'].trim() : '';
    const reason =
      typeof req.body?.['reason'] === 'string' && req.body['reason'].trim()
        ? req.body['reason'].trim()
        : 'mcp_forget';
    if (!rawId) {
      res.status(400).json({ error: 'itemId is required', code: 'bad_request' });
      return;
    }

    // Support both full UUID and the short `#mem_xxxx` prefix rendered in prompts.
    const normalizedPrefix = rawId.replace(/^#?mem_/, '').replace(/-/g, '').toLowerCase();
    let item = ctx.memory!.items.getItem(rawId);
    if (!item && normalizedPrefix.length >= 4) {
      const candidates = ctx.memory!.items
        .listItems(target.scope, 'active')
        .filter((candidate) =>
          candidate.id.replace(/-/g, '').toLowerCase().startsWith(normalizedPrefix),
        );
      if (candidates.length === 1) item = candidates[0];
    }

    if (!item || item.scope !== target.scope || item.status !== 'active') {
      res.status(404).json({ error: 'memory item not found in current workspace', code: 'item_not_found' });
      return;
    }
    ctx.memory!.items.forgetItem(item.id, reason);
    res.json({ ok: true, id: item.id });
  });
}
