import type { AppContext } from '../../app/context.js';
import type { WorkspaceRow } from '../../db/db.js';
import { type EntityWithCounts, type MemoryDisputePair, type MemoryEntityLinkPair } from '../../memory/store/index.js';
import { type ResolvedMemoryScope } from '../../memory/scope.js';
import { effectiveMemorySettings } from '../../memory/settings.js';
import type { MemoryClaim, MemoryEntity, MemoryScope } from '../../memory/types.js';
import type {
  MemoryBriefDto,
  MemoryClaimDto,
  MemoryDisputeDto,
  MemoryEntityDto,
  MemoryEntityLinkDto,
  MemoryEvidenceRelationDto,
  WorkspaceMemoryDto,
} from '../../types/api.js';

export function scopeDto(scope: ResolvedMemoryScope): MemoryScope {
  return scope.kind === 'user' ? 'user' : `workspace:${scope.workspaceId}`;
}

export function toEntityDto(entity: EntityWithCounts): MemoryEntityDto {
  return {
    id: entity.id,
    scope: entity.scope as MemoryEntityDto['scope'],
    kind: entity.kind,
    canonicalName: entity.canonicalName,
    aliases: entity.aliases,
    importance: entity.importance,
    sensitivity: entity.sensitivity,
    status: entity.status,
    mergedInto: entity.mergedInto,
    mergedIntoName: entity.mergedIntoName,
    claimCount: entity.claimCount,
    linkCount: entity.linkCount,
    createdAt: entity.createdAt,
    updatedAt: entity.updatedAt,
  };
}

export function entityDtoFromList(
  ctx: AppContext,
  scope: MemoryScope,
  id: string,
  status: 'active' | 'merged' = 'active',
): MemoryEntityDto | undefined {
  const entity = ctx.memory!.entities.listEntitiesWithCounts(scope, status).find((item) => item.id === id);
  return entity ? toEntityDto(entity) : undefined;
}

export function toLinkDto(link: MemoryEntityLinkPair): MemoryEntityLinkDto {
  const endpoint = (entity: MemoryEntity) => ({
    id: entity.id,
    scope: entity.scope as MemoryEntityLinkDto['a']['scope'],
    kind: entity.kind,
    canonicalName: entity.canonicalName,
  });
  return {
    id: link.id,
    a: endpoint(link.a),
    b: endpoint(link.b),
    relation: link.relation,
    createdBy: link.createdBy,
    createdAt: link.createdAt,
  };
}

export function toDisputeDto(pair: MemoryDisputePair): MemoryDisputeDto {
  const slim = (claim: MemoryClaim) => ({
    id: claim.id,
    summary: claim.summary,
    objectText: claim.objectText,
    authority: claim.authority,
    updatedAt: claim.updatedAt,
  });
  return {
    id: pair.id,
    scope: pair.scope as MemoryDisputeDto['scope'],
    predicate: pair.predicate,
    newClaim: slim(pair.newClaim),
    oldClaim: slim(pair.oldClaim),
  };
}

export function claimScopeLabel(ctx: AppContext, scope: MemoryScope): string {
  if (scope === 'user') return '全局';
  const workspaceId = scope.startsWith('workspace:') ? scope.slice('workspace:'.length) : null;
  const workspace = workspaceId ? ctx.db.workspaces.getWorkspace(workspaceId) : undefined;
  if (!workspace) return scope;
  return workspace.family === 'life' ? '个人空间' : workspace.name;
}

export function toClaimDto(claim: MemoryClaim, ctx: AppContext): MemoryClaimDto {
  return {
    id: claim.id,
    scope: claim.scope,
    scopeLabel: claimScopeLabel(ctx, claim.scope),
    endId: claim.endId,
    predicate: claim.predicate,
    objectText: claim.objectText,
    kind: claim.kind,
    summary: claim.summary,
    authority: claim.authority,
    shareClass: claim.shareClass,
    promotedFrom: claim.promotedFrom,
    validFrom: claim.validFrom,
    validTo: claim.validTo,
    timePrecision: claim.timePrecision,
    confidence: claim.confidence,
    importance: claim.importance,
    sensitivity: claim.sensitivity,
    status: claim.status,
    evidence: ctx.memory!.claims.claimEvidence(claim.id).map((item) => ({
      sourceId: item.sourceId,
      quote: item.quote,
      relation: item.relation as MemoryEvidenceRelationDto,
    })),
    updatedAt: claim.updatedAt,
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
    ...(effective.profileMode === undefined ? {} : { profileMode: effective.profileMode }),
    ...(effective.lifeReadable === undefined ? {} : { lifeReadable: effective.lifeReadable }),
    providerOverride: effective.providerOverride,
  };
}

export function compact(text: string, max: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  const chars = Array.from(normalized);
  return chars.length <= max ? normalized : `${chars.slice(0, max - 1).join('')}…`;
}

export function emptyBrief(scope: MemoryScope): MemoryBriefDto {
  return { scope, markdown: '', charCount: 0, usedClaimIds: [], truncated: false, builtAt: Date.now() };
}
