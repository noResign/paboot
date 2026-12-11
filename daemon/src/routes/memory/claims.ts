import type { Express } from 'express';
import type { AppContext } from '../../app/context.js';
import type { MemoryDuplicateDto, MemoryDuplicatesResponse, MemoryClaimsResponse } from '../../types/api.js';
import { isClaimStatus, resolveScope, memoryClaimsFor, requireWritableClaim, requireReadableClaim } from './scope.js';
import { toClaimDto } from './dto.js';

/** Claim review: list / read / correct / forget / promote, duplicate review and feedback. */
export function registerMemoryClaimRoutes(app: Express, ctx: AppContext): void {
  app.get('/api/memory/claims', (req, res) => {
    const target = resolveScope(ctx, req, res, { allowDisabled: true });
    if (!target) return;
    const status = req.query['status'] ?? 'active';
    if (!isClaimStatus(status)) {
      res.status(400).json({ error: 'invalid claim status', code: 'bad_request' });
      return;
    }
    const claims = memoryClaimsFor(ctx, target, status);
    const dto: MemoryClaimsResponse = { claims: claims.map((claim) => toClaimDto(claim, ctx)) };
    res.json(dto);
  });

  app.get('/api/memory/claims/:id', (req, res) => {
    const target = resolveScope(ctx, req, res, { allowDisabled: true });
    if (!target) return;
    const claim = requireReadableClaim(ctx, req, res, target);
    if (!claim) return;
    res.json({ claim: toClaimDto(claim, ctx) });
  });

  app.patch('/api/memory/claims/:id', (req, res) => {
    const target = resolveScope(ctx, req, res);
    if (!target) return;
    const claim = requireWritableClaim(ctx, req, res, target);
    if (!claim) return;

    const summary = typeof req.body?.['summary'] === 'string' ? req.body['summary'].trim() : undefined;
    const objectText =
      typeof req.body?.['objectText'] === 'string' ? req.body['objectText'].trim() : undefined;
    if ((summary === undefined || summary === '') && (objectText === undefined || objectText === '')) {
      res.status(400).json({ error: 'summary or objectText is required', code: 'bad_request' });
      return;
    }
    const corrected = ctx.memory!.claims.correctClaim(claim.id, {
      ...(summary === undefined || summary === '' ? {} : { summary }),
      ...(objectText === undefined || objectText === '' ? {} : { objectText }),
    });
    if (!corrected) {
      res.status(404).json({ error: 'claim not found', code: 'claim_not_found' });
      return;
    }
    ctx.memory!.claims.addFeedback({
      targetType: 'claim',
      targetId: claim.id,
      action: 'corrected',
      sessionId: target.resolved.sessionId,
    });
    res.json({ claim: toClaimDto(corrected, ctx) });
  });

  app.delete('/api/memory/claims/:id', (req, res) => {
    const target = resolveScope(ctx, req, res, { allowDisabled: true });
    if (!target) return;
    const claim = requireWritableClaim(ctx, req, res, target);
    if (!claim) return;
    ctx.memory!.claims.forgetClaim(claim.id);
    res.json({ ok: true, id: claim.id });
  });

  app.post('/api/memory/claims/:id/promote', (req, res) => {
    const target = resolveScope(ctx, req, res);
    if (!target) return;
    if (target.workspace?.family !== 'life') {
      res.status(400).json({
        error: 'only life claims can be promoted to user memory',
        code: 'promotion_not_supported',
      });
      return;
    }
    const claim = requireWritableClaim(ctx, req, res, target);
    if (!claim) return;
    const shareClass = req.body?.['shareClass'] ?? 'portable';
    if (shareClass !== 'portable' && shareClass !== 'personal' && shareClass !== 'life_only') {
      res.status(400).json({ error: 'invalid shareClass', code: 'bad_request' });
      return;
    }
    const promoted = ctx.memory!.claims.promoteClaim(claim.id, shareClass);
    if (!promoted) {
      res.status(400).json({ error: 'claim cannot be promoted', code: 'promotion_not_supported' });
      return;
    }
    res.json({ claim: toClaimDto(promoted, ctx) });
  });

  app.get('/api/memory/duplicates', (req, res) => {
    const target = resolveScope(ctx, req, res, { allowDisabled: true });
    if (!target) return;
    const status = typeof req.query['status'] === 'string' ? req.query['status'] : 'pending';
    if (!['pending', 'merged', 'distinct', 'dismissed'].includes(status)) {
      res.status(400).json({ error: 'invalid duplicate status', code: 'bad_request' });
      return;
    }
    const duplicates: MemoryDuplicateDto[] = ctx.memory!
      .claims.listClaimDuplicates(target.scope, status)
      .filter((row) => row.scope === target.scope)
      .map((row) => ({
        id: row.id,
        scope: row.scope,
        claimId: row.claimId,
        duplicateOf: row.duplicateOf,
        claimSummary: ctx.memory!.claims.getClaim(row.claimId)?.summary ?? '',
        duplicateSummary: ctx.memory!.claims.getClaim(row.duplicateOf)?.summary ?? '',
        score: row.score,
        method: row.method,
        status: row.status,
      }));
    const dto: MemoryDuplicatesResponse = { duplicates };
    res.json(dto);
  });

  app.post('/api/memory/duplicates/:id', (req, res) => {
    const target = resolveScope(ctx, req, res);
    if (!target) return;
    const action = req.body?.['action'];
    if (action !== 'merge' && action !== 'distinct' && action !== 'dismiss') {
      res.status(400).json({ error: 'action must be merge, distinct or dismiss', code: 'bad_request' });
      return;
    }
    const candidate = ctx.memory!.claims.getClaimDuplicate(req.params['id']!);
    if (!candidate || candidate.scope !== target.scope) {
      res.status(404).json({ error: 'duplicate candidate not found', code: 'duplicate_not_found' });
      return;
    }
    if (action === 'merge') {
      const merged = ctx.memory!.claims.mergeClaimDuplicate(candidate.id, 'operator');
      if (!merged) {
        res.status(409).json({ error: 'candidate is not pending', code: 'duplicate_resolved' });
        return;
      }
      ctx.db.misc.audit(
        'memory_duplicate_review',
        JSON.stringify({ id: candidate.id, action, targetId: merged.id }),
      );
      res.json({ ok: true, claim: toClaimDto(merged, ctx) });
      return;
    }
    const updated = ctx.memory!.claims.setClaimDuplicateStatus(
      candidate.id,
      action === 'distinct' ? 'distinct' : 'dismissed',
    );
    if (!updated) {
      res.status(409).json({ error: 'candidate is not pending', code: 'duplicate_resolved' });
      return;
    }
    ctx.db.misc.audit(
      'memory_duplicate_review',
      JSON.stringify({ id: candidate.id, action }),
    );
    res.json({ ok: true, id: candidate.id, status: action === 'distinct' ? 'distinct' : 'dismissed' });
  });

  app.post('/api/memory/feedback', (req, res) => {
    const target = resolveScope(ctx, req, res);
    if (!target) return;
    const targetId = typeof req.body?.['targetId'] === 'string' ? req.body['targetId'] : null;
    const action = req.body?.['action'];
    if (!targetId || typeof action !== 'string') {
      res.status(400).json({ error: 'targetId and action are required', code: 'bad_request' });
      return;
    }
    const claim = ctx.memory!.claims.getClaim(targetId);
    if (!claim || claim.scope !== target.scope || claim.sensitivity === 'secret') {
      res.status(404).json({ error: 'claim not found', code: 'claim_not_found' });
      return;
    }
    // Feedback targets the caller's own claim; cross-read scopes stay read-only.
    ctx.memory!.claims.addFeedback({
      targetType: 'claim',
      targetId,
      action,
      note: typeof req.body?.['note'] === 'string' ? req.body['note'] : null,
      sessionId: target.resolved.sessionId,
    });
    res.json({ ok: true });
  });
}
