import type { Express } from 'express';
import type { AppContext } from '../../app/context.js';
import {
  DisputeOperationError,
  EntityOperationError,
  LinkOperationError,
  type MemoryEntityLinkPair,
} from '../../memory/store/index.js';
import type { MemoryEntity } from '../../memory/types.js';
import type {
  MemoryDisputesResponse,
  MemoryDisputeResolveResponse,
  MemoryEntitiesResponse,
  MemoryEntityLinkResponse,
  MemoryEntityLinksResponse,
  MemoryEntityResponse,
} from '../../types/api.js';
import { personalScopeSet, resolveScope } from './scope.js';
import { toEntityDto, entityDtoFromList, toLinkDto, toDisputeDto } from './dto.js';

/** Entity graph: entities, merge / unmerge, disputes and cross-scope entity links. */
export function registerMemoryEntityRoutes(app: Express, ctx: AppContext): void {
  app.get('/api/memory/entities', (req, res) => {
    const target = resolveScope(ctx, req, res, { allowDisabled: true });
    if (!target) return;
    const status = req.query['status'] ?? 'active';
    if (status !== 'active' && status !== 'merged') {
      res.status(400).json({ error: 'invalid entity status', code: 'bad_request' });
      return;
    }
    const entities = ctx.memory!
      .entities.listEntitiesWithCounts(target.scope, status)
      .map((entity) => toEntityDto(entity));
    const dto: MemoryEntitiesResponse = { entities };
    res.json(dto);
  });

  app.patch('/api/memory/entities/:id', (req, res) => {
    const target = resolveScope(ctx, req, res);
    if (!target) return;
    const mergeInto = req.body?.['mergeInto'];
    if (typeof mergeInto !== 'string' || mergeInto.trim() === '') {
      res.status(400).json({ error: 'mergeInto is required', code: 'bad_request' });
      return;
    }
    const source = ctx.memory!.entities.getEntity(req.params['id']!);
    const destination = ctx.memory!.entities.getEntity(mergeInto);
    if (
      !source ||
      !destination ||
      source.scope !== target.scope ||
      destination.scope !== target.scope ||
      source.sensitivity === 'secret' ||
      destination.sensitivity === 'secret'
    ) {
      res.status(404).json({ error: 'entity not found', code: 'entity_not_found' });
      return;
    }
    if (source.id === destination.id) {
      res.status(400).json({ error: 'cannot merge an entity into itself', code: 'entity_same' });
      return;
    }
    if (source.status !== 'active' || destination.status !== 'active') {
      res.status(409).json({ error: 'entity is not active', code: 'entity_merged' });
      return;
    }
    if (source.kind !== destination.kind) {
      res.status(409).json({ error: 'entities must share a kind', code: 'entity_kind_mismatch' });
      return;
    }
    const merged = ctx.memory!.entities.mergeEntities(source.id, destination.id, 'operator');
    if (!merged) {
      res.status(404).json({ error: 'entity not found', code: 'entity_not_found' });
      return;
    }
    ctx.db.misc.audit(
      'memory_entity_merge',
      JSON.stringify({ sourceId: source.id, targetId: destination.id, kind: source.kind }),
    );
    const entity = entityDtoFromList(ctx, target.scope, merged.id);
    if (!entity) {
      res.status(500).json({ error: 'entity merge state missing', code: 'entity_missing' });
      return;
    }
    const dto: MemoryEntityResponse = { ok: true, entity };
    res.json(dto);
  });

  app.post('/api/memory/entities/:id/unmerge', (req, res) => {
    const target = resolveScope(ctx, req, res);
    if (!target) return;
    const source = ctx.memory!.entities.getEntity(req.params['id']!);
    if (!source || source.scope !== target.scope || source.sensitivity === 'secret') {
      res.status(404).json({ error: 'entity not found', code: 'entity_not_found' });
      return;
    }
    const targetId = source.mergedInto;
    let restored: MemoryEntity;
    try {
      restored = ctx.memory!.entities.unmergeEntities(source.id, 'operator');
    } catch (err) {
      if (err instanceof EntityOperationError) {
        res.status(409).json({ error: 'entity cannot be unmerged', code: err.code });
        return;
      }
      throw err;
    }
    ctx.db.misc.audit(
      'memory_entity_unmerge',
      JSON.stringify({ sourceId: source.id, targetId, kind: source.kind }),
    );
    const entity = entityDtoFromList(ctx, target.scope, restored.id);
    if (!entity) {
      res.status(500).json({ error: 'entity state missing', code: 'entity_missing' });
      return;
    }
    const dto: MemoryEntityResponse = { ok: true, entity };
    res.json(dto);
  });

  app.get('/api/memory/disputes', (req, res) => {
    const target = resolveScope(ctx, req, res, { allowDisabled: true });
    if (!target) return;
    const disputes = ctx.memory!.entities.listDisputes(target.scope).map(toDisputeDto);
    const dto: MemoryDisputesResponse = { disputes };
    res.json(dto);
  });

  app.post('/api/memory/disputes/:newId/resolve', (req, res) => {
    const target = resolveScope(ctx, req, res);
    if (!target) return;
    const oldId = req.body?.['oldId'];
    const keep = req.body?.['keep'];
    if (typeof oldId !== 'string' || oldId === '' || (keep !== 'new' && keep !== 'old')) {
      res.status(400).json({ error: 'oldId and keep are required', code: 'bad_request' });
      return;
    }
    const newId = req.params['newId']!;
    const newClaim = ctx.memory!.claims.getClaim(newId);
    const oldClaim = ctx.memory!.claims.getClaim(oldId);
    if (
      !newClaim ||
      !oldClaim ||
      newClaim.scope !== target.scope ||
      oldClaim.scope !== target.scope ||
      newClaim.sensitivity === 'secret' ||
      oldClaim.sensitivity === 'secret'
    ) {
      res.status(404).json({ error: 'dispute not found', code: 'dispute_not_found' });
      return;
    }
    try {
      ctx.memory!.entities.resolveDispute(newId, oldId, keep, 'operator');
    } catch (err) {
      if (err instanceof DisputeOperationError) {
        res
          .status(err.code === 'dispute_resolved' ? 409 : 404)
          .json({ error: 'dispute cannot be resolved', code: err.code });
        return;
      }
      throw err;
    }
    ctx.db.misc.audit(
      'memory_dispute_resolve',
      JSON.stringify({ newId, oldId, keep }),
    );
    const dto: MemoryDisputeResolveResponse = { ok: true };
    res.json(dto);
  });

  app.get('/api/memory/entity-links', (req, res) => {
    const target = resolveScope(ctx, req, res, { allowDisabled: true });
    if (!target) return;
    const links = ctx.memory!.entities.listEntityLinks(target.scope).map(toLinkDto);
    const dto: MemoryEntityLinksResponse = { links };
    res.json(dto);
  });

  app.post('/api/memory/entity-links', (req, res) => {
    const target = resolveScope(ctx, req, res);
    if (!target) return;
    const a = req.body?.['a'];
    const b = req.body?.['b'];
    if (typeof a !== 'string' || typeof b !== 'string' || a === '' || b === '') {
      res.status(400).json({ error: 'a and b are required', code: 'bad_request' });
      return;
    }
    const left = ctx.memory!.entities.getEntity(a);
    const right = ctx.memory!.entities.getEntity(b);
    if (
      !left ||
      !right ||
      left.id === right.id ||
      left.scope === right.scope ||
      left.kind !== right.kind ||
      left.sensitivity === 'secret' ||
      right.sensitivity === 'secret'
    ) {
      res.status(404).json({ error: 'entities cannot be linked', code: 'link_not_allowed' });
      return;
    }
    const personal = personalScopeSet(ctx);
    if (!personal.has(left.scope) || !personal.has(right.scope)) {
      res.status(409).json({ error: 'only personal scopes can be linked', code: 'link_not_allowed' });
      return;
    }
    let link: MemoryEntityLinkPair;
    try {
      link = ctx.memory!.entities.createEntityLink(left.id, right.id, 'operator');
    } catch (err) {
      if (err instanceof LinkOperationError) {
        res.status(409).json({ error: 'entities cannot be linked', code: err.code });
        return;
      }
      throw err;
    }
    ctx.db.misc.audit(
      'memory_entity_link',
      JSON.stringify({ a: left.id, b: right.id, relation: link.relation }),
    );
    const dto: MemoryEntityLinkResponse = { ok: true, link: toLinkDto(link) };
    res.json(dto);
  });

  app.delete('/api/memory/entity-links', (req, res) => {
    const target = resolveScope(ctx, req, res);
    if (!target) return;
    const a = req.query['a'];
    const b = req.query['b'];
    if (typeof a !== 'string' || typeof b !== 'string' || a === '' || b === '') {
      res.status(400).json({ error: 'a and b are required', code: 'bad_request' });
      return;
    }
    const left = ctx.memory!.entities.getEntity(a);
    const right = ctx.memory!.entities.getEntity(b);
    if (
      !left ||
      !right ||
      (left.scope !== target.scope && right.scope !== target.scope)
    ) {
      res.status(404).json({ error: 'entity link not found', code: 'link_not_found' });
      return;
    }
    try {
      if (!ctx.memory!.entities.deleteEntityLink(left.id, right.id)) {
        res.status(404).json({ error: 'entity link not found', code: 'link_not_found' });
        return;
      }
    } catch (err) {
      if (err instanceof LinkOperationError) {
        res.status(409).json({ error: 'entity link cannot be removed', code: err.code });
        return;
      }
      throw err;
    }
    ctx.db.misc.audit('memory_entity_unlink', JSON.stringify({ a: left.id, b: right.id }));
    res.json({ ok: true });
  });
}
