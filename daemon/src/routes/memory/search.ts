import type { Express } from 'express';
import type { AppContext } from '../../app/context.js';
import { buildMemoryBrief } from '../../memory/brief.js';
import { resolveMemoryOwnerAgentId } from '../../memory/types.js';
import { configuredMemoryModel, normalizeMemoryModelSelection } from '../../memory/model.js';
import { itemAllowed, scopeAllowsSensitivity } from '../../memory/read-policy.js';
import { effectiveMemorySettings } from '../../memory/settings.js';
import { log } from '../../platform/log.js';
import type {
  MemoryBriefDto,
  MemoryEpisodeDto,
  MemoryEpisodesResponse,
  MemoryScopeDto,
  MemorySearchResponse,
  MemorySourceDto,
  MemoryStatusDto,
} from '../../types/api.js';
import { isMemoryCategory, numberState, resolveScope } from './scope.js';
import { compact, toMemoryEpisodeDto } from './dto.js';

function emptyBrief(scope: MemoryScopeDto): MemoryBriefDto {
  return {
    scope,
    markdown: '',
    charCount: 0,
    usedItemIds: [],
    truncated: false,
    builtAt: Date.now(),
  };
}

/** Read side: L1 brief preview, search, L3 episodes, L0 source lookup and status. */
export function registerMemorySearchRoutes(app: Express, ctx: AppContext): void {
  app.get('/api/memory/brief', (req, res) => {
    const target = resolveScope(ctx, req, res, { allowDisabled: true });
    if (!target) return;
    const rawAgentId = typeof req.query['agentId'] === 'string' ? req.query['agentId'].trim() : '';
    let briefAgentId: string | null = null;
    if (rawAgentId) {
      const agent = ctx.db.agents.getAgent(rawAgentId);
      briefAgentId =
        agent && (!target.workspace || agent.workspace_id === target.workspace.id)
          ? resolveMemoryOwnerAgentId(agent)
          : null;
    }
    const brief = buildMemoryBrief(ctx.memory!, target.policy, {
      scope: target.scope,
      includePrivate: target.workspace?.family !== 'dev',
      ...(briefAgentId ? { agentId: briefAgentId } : {}),
    });
    if (!brief) {
      res.json(emptyBrief(target.scope));
      return;
    }
    const dto: MemoryBriefDto = {
      scope: brief.scope,
      markdown: brief.markdown,
      charCount: brief.charCount,
      usedItemIds: brief.usedItemIds,
      truncated: brief.truncated,
      builtAt: Date.now(),
    };
    res.json(dto);
  });

  app.get('/api/memory/search', (req, res) => {
    const target = resolveScope(ctx, req, res, { allowDisabled: true });
    if (!target) return;
    const query = typeof req.query['q'] === 'string' ? req.query['q'].trim() : '';
    if (query === '') {
      res.status(400).json({ error: 'q is required', code: 'bad_request' });
      return;
    }
    const categoryRaw = req.query['category'];
    const category =
      categoryRaw === undefined
        ? undefined
        : isMemoryCategory(categoryRaw)
          ? categoryRaw
          : null;
    if (category === null) {
      res.status(400).json({ error: 'invalid category filter', code: 'bad_request' });
      return;
    }
    const requestedLimit = Number(req.query['limit'] ?? 20);
    const limit = Number.isInteger(requestedLimit)
      ? Math.min(Math.max(requestedLimit, 1), 100)
      : 20;
    const files =
      typeof req.query['files'] === 'string'
        ? req.query['files']
            .split(',')
            .map((item) => item.trim().toLowerCase())
            .filter(Boolean)
        : [];
    const fileMatches = (paths: readonly string[]): boolean =>
      files.length === 0 ||
      files.some((wanted) =>
        paths.some((candidate) => candidate.toLowerCase().includes(wanted)),
      );

    const hits = ctx.memory!.search.searchMemory({
      scopes: target.policy.scopes.map((item) => item.scope),
      query,
      limit: Math.max(limit * 5, limit),
      ...(category ? { category } : {}),
    });

    const dto: MemorySearchResponse = { hits: [] };
    for (const hit of hits) {
      if (files.length > 0 && hit.kind !== 'episode') continue;
      if (hit.kind === 'item') {
        const item = ctx.memory!.items.getItem(hit.refId);
        if (!item || !itemAllowed(item, target.policy)) continue;
        dto.hits.push({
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
        const snippetSource =
          episode.handoff.trim() !== ''
            ? `${episode.summary} · 未完衔接：${episode.handoff}`
            : episode.summary || episode.outcomes.join('；');
        dto.hits.push({
          kind: 'episode',
          id: episode.id,
          scope: episode.scope,
          endId: episode.endId,
          title: episode.title,
          snippet: compact(snippetSource || episode.title, 240),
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
        dto.hits.push({
          kind: 'document',
          id: document.id,
          scope: document.scope,
          endId: document.endId,
          title: document.title,
          snippet: compact(document.summary || hit.text, 240),
          score: hit.score,
          path: document.path,
        });
      } else if (hit.kind === 'source') {
        const source = ctx.memory!.sources.getSource(hit.refId);
        if (
          !source ||
          source.status === 'excluded' ||
          !scopeAllowsSensitivity(target.policy, source.scope, source.sensitivity)
        ) {
          continue;
        }
        dto.hits.push({
          kind: 'source',
          id: source.id,
          scope: source.scope,
          endId: source.endId,
          title: compact(source.content, 80),
          snippet: compact(source.content, 240),
          score: hit.score,
        });
      }
      if (dto.hits.length >= limit) break;
    }
    res.json(dto);
  });

  app.get('/api/memory/episodes', (req, res) => {
    const target = resolveScope(ctx, req, res, { allowDisabled: true });
    if (!target) return;
    const requestedLimit = Number(req.query['limit'] ?? 50);
    const limit = Number.isInteger(requestedLimit)
      ? Math.min(Math.max(requestedLimit, 1), 200)
      : 50;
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

  app.get('/api/memory/sources/:id', (req, res) => {
    const target = resolveScope(ctx, req, res, { allowDisabled: true });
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
    const dto: MemorySourceDto = {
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
    };
    res.json({ source: dto });
  });

  app.get('/api/memory/status', async (req, res) => {
    try {
      const target = resolveScope(ctx, req, res, { allowDisabled: true });
      if (!target) return;
      const extractionModel = configuredMemoryModel(
        (key) => ctx.db.misc.getSetting(key),
        ctx.config.memoryModel,
      );
      let modelAvailable = false;
      if (extractionModel && ctx.providers?.list) {
        try {
          modelAvailable =
            normalizeMemoryModelSelection(extractionModel, await ctx.providers.list()) !== null;
        } catch (err) {
          log.warn('memory status: provider catalog unavailable', err);
        }
      }
      const dto: MemoryStatusDto = {
        scope: target.scope,
        pendingSources: target.policy.scopes.reduce(
          (total, readScope) => total + ctx.memory!.sources.countSources('pending', readScope.scope),
          0,
        ),
        lastConsolidatedAt: numberState(ctx, 'last_consolidated_at'),
        lastSuccessAt: numberState(ctx, 'last_success_at'),
        consecutiveFailures: Number(ctx.memory!.getState('consecutive_failures') ?? 0),
        extractionModel,
        modelAvailable,
        enabled: target.workspace
          ? effectiveMemorySettings(
              target.workspace,
              ctx.db.workspaces.getMemorySettings(target.workspace.id),
            ).enabled
          : true,
      };
      res.json(dto);
    } catch (err) {
      log.warn('memory status failed', err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'failed to load memory status', code: 'internal_error' });
      }
    }
  });
}
