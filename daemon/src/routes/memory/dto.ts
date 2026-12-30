import type { AppContext } from '../../app/context.js';
import type { WorkspaceRow } from '../../db/db.js';
import type { ResolvedMemoryScope } from '../../memory/scope.js';
import { effectiveMemorySettings } from '../../memory/settings.js';
import type { MemoryEpisode, MemoryItem, MemoryScope } from '../../memory/types.js';
import type {
  MemoryEpisodeDto,
  MemoryItemDto,
  MemoryScopeDto,
  WorkspaceMemoryDto,
} from '../../types/api.js';

export function scopeDto(resolved: ResolvedMemoryScope): MemoryScopeDto {
  return resolved.kind === 'user' ? 'user' : `workspace:${resolved.workspaceId!}`;
}

export interface MemoryDtoLookupCache {
  workspaceLabels: Map<string, string>;
  agentNames: Map<string, string | null>;
}

/**
 * Preload workspace labels and Bot names once per list request so DTO
 * serialization does not issue per-row `getWorkspace` / `getAgent` queries.
 */
export function createMemoryDtoCache(
  ctx: AppContext,
  workspaceIds?: Iterable<string>,
): MemoryDtoLookupCache {
  const workspaceLabels = new Map<string, string>();
  const agentNames = new Map<string, string | null>();
  for (const ws of ctx.db.workspaces.listWorkspaces()) {
    workspaceLabels.set(ws.id, ws.family === 'life' ? '个人空间' : ws.name);
  }
  const targetWorkspaceIds = workspaceIds
    ? new Set(workspaceIds)
    : new Set(workspaceLabels.keys());
  for (const wsId of targetWorkspaceIds) {
    for (const agent of ctx.db.agents.listAgents(wsId)) {
      agentNames.set(agent.id, agent.name);
    }
  }
  return { workspaceLabels, agentNames };
}

export function scopeLabelFor(
  ctx: AppContext,
  scope: MemoryScope,
  cache?: MemoryDtoLookupCache,
): string {
  if (scope === 'user') return '全局';
  if (!scope.startsWith('workspace:')) return scope;
  const workspaceId = scope.slice('workspace:'.length);
  if (cache?.workspaceLabels.has(workspaceId)) {
    return cache.workspaceLabels.get(workspaceId)!;
  }
  const workspace = ctx.db.workspaces.getWorkspace(workspaceId);
  const label = !workspace ? workspaceId : workspace.family === 'life' ? '个人空间' : workspace.name;
  cache?.workspaceLabels.set(workspaceId, label);
  return label;
}

export function toMemoryItemDto(
  ctx: AppContext,
  item: MemoryItem,
  cache?: MemoryDtoLookupCache,
): MemoryItemDto {
  let agentName: string | null = null;
  if (item.agentId) {
    if (cache?.agentNames.has(item.agentId)) {
      agentName = cache.agentNames.get(item.agentId) ?? null;
    } else {
      agentName = ctx.db.agents.getAgent(item.agentId)?.name ?? null;
      cache?.agentNames.set(item.agentId, agentName);
    }
  }
  return {
    id: item.id,
    scope: item.scope,
    scopeLabel: scopeLabelFor(ctx, item.scope, cache),
    endId: item.endId,
    agentId: item.agentId,
    agentName,
    category: item.category,
    topicKey: item.topicKey,
    content: item.content,
    keywords: item.keywords,
    authority: item.authority,
    ...(item.scope === 'user' ? { shareClass: item.shareClass } : {}),
    ...(item.promotedFrom ? { promotedFrom: item.promotedFrom } : {}),
    confidence: item.confidence,
    importance: item.importance,
    sensitivity: item.sensitivity,
    status: item.status,
    hitCount: item.hitCount,
    lastUsedAt: item.lastUsedAt,
    evidence: ctx.memory!.items.itemEvidence(item.id),
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

export function toMemoryEpisodeDto(ctx: AppContext, episode: MemoryEpisode): MemoryEpisodeDto {
  return {
    id: episode.id,
    scope: episode.scope,
    scopeLabel: scopeLabelFor(ctx, episode.scope),
    endId: episode.endId,
    sessionId: episode.sessionId,
    lastRunId: episode.lastRunId,
    title: episode.title,
    summary: episode.summary,
    outcomes: episode.outcomes,
    handoff: episode.handoff,
    filesRead: episode.filesRead,
    filesModified: episode.filesModified,
    createdAt: episode.createdAt,
    updatedAt: episode.updatedAt,
  };
}

export function workspaceMemoryDto(ctx: AppContext, workspace: WorkspaceRow): WorkspaceMemoryDto {
  const effective = effectiveMemorySettings(
    workspace,
    ctx.db.workspaces.getMemorySettings(workspace.id),
  );
  return {
    workspaceId: workspace.id,
    enabled: effective.enabled,
    injectionEnabled: effective.injectionEnabled,
    profileMode: effective.profileMode,
    ...(effective.lifeReadable === undefined ? {} : { lifeReadable: effective.lifeReadable }),
    providerOverride: effective.providerOverride,
  };
}

export function compact(text: string, max: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  const chars = Array.from(normalized);
  return chars.length <= max ? normalized : `${chars.slice(0, max - 1).join('')}…`;
}
