import type { Express } from 'express';
import type { AppContext } from '../../app/context.js';
import { buildMemoryBrief } from '../../memory/brief.js';
import { configuredMemoryModel, normalizeMemoryModelSelection } from '../../memory/model.js';
import { claimAllowed, scopeAllowsSensitivity } from '../../memory/read-policy.js';
import { effectiveMemorySettings } from '../../memory/settings.js';
import { log } from '../../platform/log.js';
import type {
  MemoryBriefDto,
  MemorySearchResponse,
  MemorySourceDto,
  MemoryStatusDto,
  MemoryTimelineItemDto,
  MemoryTimelineResponse,
} from '../../types/api.js';
import { resolveScope, numberState } from './scope.js';
import { compact, emptyBrief } from './dto.js';

/** Read side: brief, search, timeline, source lookup and status. */
export function registerMemorySearchRoutes(app: Express, ctx: AppContext): void {
  app.get('/api/memory/brief', (req, res) => {
    const target = resolveScope(ctx, req, res, { allowDisabled: true });
    if (!target) return;
    const brief = buildMemoryBrief(ctx.memory!, target.policy, {
      scope: target.scope,
      // Work sessions never inject private claims; life briefs may include them.
      includePrivate: target.workspace?.family !== 'dev',
    });
    if (!brief) {
      res.json(emptyBrief(target.scope));
      return;
    }
    const dto: MemoryBriefDto = {
      scope: brief.scope,
      markdown: brief.markdown,
      charCount: brief.charCount,
      usedClaimIds: brief.usedClaimIds,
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
    });

    const dto: MemorySearchResponse = { hits: [] };
    for (const hit of hits) {
      // Only observations / summaries carry file metadata; a files filter is
      // therefore a hard restriction, not an extra ranking signal.
      if (files.length > 0 && hit.kind !== 'observation' && hit.kind !== 'summary') continue;
      if (hit.kind === 'claim') {
        const claim = ctx.memory!.claims.getClaim(hit.refId);
        if (!claim || claim.status !== 'active' || !claimAllowed(claim, target.policy)) continue;
        dto.hits.push({
          kind: 'claim',
          id: claim.id,
          scope: claim.scope,
          endId: claim.endId,
          title: claim.summary,
          snippet: compact(claim.summary, 240),
          score: hit.score,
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
      } else if (hit.kind === 'observation') {
        const observation = ctx.memory!.observations.getObservation(hit.refId);
        const paths = observation
          ? [...observation.filesRead, ...observation.filesModified]
          : [];
        if (
          !observation ||
          observation.status !== 'active' ||
          !scopeAllowsSensitivity(target.policy, observation.scope, observation.sensitivity) ||
          !fileMatches(paths)
        ) {
          continue;
        }
        dto.hits.push({
          kind: 'observation',
          id: observation.id,
          scope: observation.scope,
          endId: observation.endId,
          title: observation.title,
          snippet: compact(observation.subtitle ?? observation.narrative ?? observation.title, 240),
          score: hit.score,
          files: paths,
        });
      } else if (hit.kind === 'summary') {
        const summary = ctx.memory!.observations.getSessionSummary(hit.refId);
        const paths = summary ? [...summary.filesRead, ...summary.filesEdited] : [];
        if (
          !summary ||
          !scopeAllowsSensitivity(target.policy, summary.scope, summary.sensitivity) ||
          !fileMatches(paths)
        ) {
          continue;
        }
        dto.hits.push({
          kind: 'summary',
          id: summary.id,
          scope: summary.scope,
          endId: summary.endId,
          title: compact(summary.request || '会话摘要', 120),
          snippet: compact(summary.completed || summary.learned, 240),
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
      }
      if (dto.hits.length >= limit) break;
    }
    res.json(dto);
  });

  app.get('/api/memory/timeline', (req, res) => {
    const target = resolveScope(ctx, req, res, { allowDisabled: true });
    if (!target) return;
    const requestedLimit = Number(req.query['limit'] ?? 50);
    const limit = Number.isInteger(requestedLimit)
      ? Math.min(Math.max(requestedLimit, 1), 200)
      : 50;
    const items: MemoryTimelineItemDto[] = [];
    for (const readScope of target.policy.scopes) {
      for (const observation of ctx.memory!.observations.listObservations(readScope.scope, limit)) {
        if (!scopeAllowsSensitivity(target.policy, observation.scope, observation.sensitivity)) continue;
        items.push({
          kind: 'observation',
          id: observation.id,
          scope: observation.scope,
          endId: observation.endId,
          sessionId: observation.sessionId,
          title: observation.title,
          subtitle: observation.subtitle,
          at: observation.createdAt,
          files: [...observation.filesRead, ...observation.filesModified],
        });
      }
      for (const summary of ctx.memory!.observations.listSessionSummaries(readScope.scope, undefined, limit)) {
        if (!scopeAllowsSensitivity(target.policy, summary.scope, summary.sensitivity)) continue;
        items.push({
          kind: 'summary',
          id: summary.id,
          scope: summary.scope,
          endId: summary.endId,
          sessionId: summary.sessionId,
          title: compact(summary.request || '会话摘要', 120),
          subtitle: summary.completed === '' ? null : compact(summary.completed, 160),
          at: summary.createdAt,
          files: [...summary.filesRead, ...summary.filesEdited],
        });
      }
    }
    items.sort((a, b) => b.at - a.at);
    const dto: MemoryTimelineResponse = { items: items.slice(0, limit) };
    res.json(dto);
  });

  app.get('/api/memory/sources/:id', (req, res) => {
    const target = resolveScope(ctx, req, res, { allowDisabled: true });
    if (!target) return;
    const source = ctx.memory!.sources.getSource(req.params['id']!);
    if (
      !source ||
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
          modelAvailable = normalizeMemoryModelSelection(
            extractionModel,
            await ctx.providers.list(),
          ) !== null;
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
