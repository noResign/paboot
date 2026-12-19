import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import type { AppContext } from '../app/context.js';
import type { QuickPromptRow } from '../db/db.js';
import type {
  QuickPromptDto,
  QuickPromptResponse,
  QuickPromptScopeType,
  QuickPromptsResponse,
} from '../types/api.js';

const MAX_PROMPTS_PER_SCOPE = 20;
const MAX_LABEL_CHARS = 40;
const MAX_CONTENT_CHARS = 4_000;

function isScopeType(value: unknown): value is QuickPromptScopeType {
  return value === 'session' || value === 'agent';
}

function quickPromptDto(row: QuickPromptRow): QuickPromptDto {
  return {
    id: row.id,
    scopeType: row.scope_type,
    scopeId: row.scope_id,
    label: row.label,
    content: row.content,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function scopeExists(ctx: AppContext, scopeType: QuickPromptScopeType, scopeId: string): boolean {
  if (scopeType === 'session') {
    const session = ctx.db.sessions.getSession(scopeId);
    return Boolean(session && session.kind === 'chat');
  }
  return Boolean(ctx.db.agents.getAgent(scopeId));
}

export function registerQuickPromptRoutes(app: Express, ctx: AppContext): void {
  app.get('/api/quick-prompts', (req, res) => {
    const scopeType = req.query.scopeType;
    const scopeId = typeof req.query.scopeId === 'string' ? req.query.scopeId.trim() : '';
    if (!isScopeType(scopeType) || !scopeId) {
      res.status(400).json({
        error: 'scopeType (session|agent) and scopeId are required',
        code: 'bad_request',
      });
      return;
    }
    const prompts = ctx.db.quickPrompts.listByScope(scopeType, scopeId).map(quickPromptDto);
    res.json({ prompts } satisfies QuickPromptsResponse);
  });

  app.post('/api/quick-prompts', (req, res) => {
    const body = (req.body ?? {}) as {
      scopeType?: unknown;
      scopeId?: unknown;
      label?: unknown;
      content?: unknown;
    };
    const scopeType = body.scopeType;
    const scopeId = typeof body.scopeId === 'string' ? body.scopeId.trim() : '';
    if (!isScopeType(scopeType) || !scopeId) {
      res.status(400).json({
        error: 'scopeType (session|agent) and scopeId are required',
        code: 'bad_request',
      });
      return;
    }
    if (!scopeExists(ctx, scopeType, scopeId)) {
      res.status(404).json({
        error: `${scopeType} not found`,
        code: scopeType === 'session' ? 'session_not_found' : 'not_found',
      });
      return;
    }
    const content = typeof body.content === 'string' ? body.content.trim() : '';
    if (!content) {
      res.status(400).json({ error: 'content is required', code: 'bad_request' });
      return;
    }
    if (content.length > MAX_CONTENT_CHARS) {
      res.status(400).json({
        error: `content must be at most ${MAX_CONTENT_CHARS} characters`,
        code: 'bad_request',
      });
      return;
    }
    const label = typeof body.label === 'string' ? body.label.trim() : '';
    if (label.length > MAX_LABEL_CHARS) {
      res.status(400).json({
        error: `label must be at most ${MAX_LABEL_CHARS} characters`,
        code: 'bad_request',
      });
      return;
    }
    if (ctx.db.quickPrompts.countByScope(scopeType, scopeId) >= MAX_PROMPTS_PER_SCOPE) {
      res.status(409).json({
        error: `at most ${MAX_PROMPTS_PER_SCOPE} quick prompts per ${scopeType}`,
        code: 'quick_prompts_limit',
      });
      return;
    }
    const created = ctx.db.quickPrompts.create({
      id: `qp_${randomUUID()}`,
      scopeType,
      scopeId,
      label,
      content,
    });
    res.status(201).json({ prompt: quickPromptDto(created) } satisfies QuickPromptResponse);
  });

  app.patch('/api/quick-prompts/:id', (req, res) => {
    const id = req.params.id!;
    const existing = ctx.db.quickPrompts.get(id);
    if (!existing) {
      res.status(404).json({ error: 'quick prompt not found', code: 'not_found' });
      return;
    }
    const body = (req.body ?? {}) as {
      label?: unknown;
      content?: unknown;
      sortOrder?: unknown;
    };
    const patch: { label?: string; content?: string; sortOrder?: number } = {};
    if (body.label !== undefined) {
      if (typeof body.label !== 'string') {
        res.status(400).json({ error: 'label must be a string', code: 'bad_request' });
        return;
      }
      const label = body.label.trim();
      if (label.length > MAX_LABEL_CHARS) {
        res.status(400).json({
          error: `label must be at most ${MAX_LABEL_CHARS} characters`,
          code: 'bad_request',
        });
        return;
      }
      patch.label = label;
    }
    if (body.content !== undefined) {
      if (typeof body.content !== 'string' || !body.content.trim()) {
        res.status(400).json({ error: 'content must be a non-empty string', code: 'bad_request' });
        return;
      }
      const content = body.content.trim();
      if (content.length > MAX_CONTENT_CHARS) {
        res.status(400).json({
          error: `content must be at most ${MAX_CONTENT_CHARS} characters`,
          code: 'bad_request',
        });
        return;
      }
      patch.content = content;
    }
    if (body.sortOrder !== undefined) {
      if (typeof body.sortOrder !== 'number' || !Number.isInteger(body.sortOrder)) {
        res.status(400).json({ error: 'sortOrder must be an integer', code: 'bad_request' });
        return;
      }
      patch.sortOrder = body.sortOrder;
    }
    const updated = ctx.db.quickPrompts.update(id, patch)!;
    res.json({ prompt: quickPromptDto(updated) } satisfies QuickPromptResponse);
  });

  app.delete('/api/quick-prompts/:id', (req, res) => {
    const deleted = ctx.db.quickPrompts.delete(req.params.id!);
    if (!deleted) {
      res.status(404).json({ error: 'quick prompt not found', code: 'not_found' });
      return;
    }
    res.status(204).end();
  });
}
