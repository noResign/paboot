import type { Express } from 'express';
import type { AppContext } from '../app/context.js';
import { getAgent } from '../agents/index.js';
import {
  isProductPermissionMode,
  parseInboundPermissionMode,
} from '../permissions/permission-mode.js';
import {
  resolveEffectivePermissionMode,
} from '../permissions/security-profile.js';

export function registerSessionPermissionRoutes(app: Express, ctx: AppContext): void {
  app.get('/api/sessions/:id/permissions', (req, res) => {
    const session = ctx.db.sessions.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'session not found', code: 'session_not_found' });
      return;
    }
    const directAgent = session.direct_agent_id ? getAgent(ctx.db, session.direct_agent_id) : undefined;
    const rawMode = isProductPermissionMode(session.permission_mode) ? session.permission_mode : 'auto';
    res.json({
      mode: directAgent?.readOnly
        ? 'readOnly'
        : resolveEffectivePermissionMode(rawMode, ctx.builtinConfig),
      grants: ctx.db.sessions.listPermissionGrants(session.id).map((g) => ({
        toolName: g.tool_name,
        createdAt: g.created_at,
      })),
    });
  });

  app.patch('/api/sessions/:id/permissions', (req, res) => {
    const session = ctx.db.sessions.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'session not found', code: 'session_not_found' });
      return;
    }
    const body = (req.body ?? {}) as { mode?: unknown };
    const parsedMode = parseInboundPermissionMode(body.mode);
    if (!parsedMode) {
      res.status(400).json({ error: 'mode must be readOnly, auto or bypass', code: 'bad_request' });
      return;
    }
    const directAgent = session.direct_agent_id ? getAgent(ctx.db, session.direct_agent_id) : undefined;
    if (directAgent?.readOnly && parsedMode !== 'readOnly') {
      res.status(400).json({
        error: 'read-only bot session cannot switch to a writable permission mode',
        code: 'agent_read_only',
      });
      return;
    }
    const mode = resolveEffectivePermissionMode(parsedMode, ctx.builtinConfig);
    ctx.db.sessions.setSessionPermissionMode(session.id, mode);
    ctx.db.misc.audit('update_session_permissions', JSON.stringify({ sessionId: session.id, mode }));
    res.json({ ok: true, sessionId: session.id, mode, requestedMode: parsedMode, effective: 'next_run' });
  });

  app.delete('/api/sessions/:id/permissions/grants/:toolName', (req, res) => {
    const session = ctx.db.sessions.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'session not found', code: 'session_not_found' });
      return;
    }
    ctx.db.sessions.deletePermissionGrant(session.id, req.params.toolName);
    ctx.db.misc.audit('delete_permission_grant', JSON.stringify({ sessionId: session.id, toolName: req.params.toolName }));
    res.json({ ok: true });
  });

  app.delete('/api/sessions/:id/permissions/grants', (req, res) => {
    const session = ctx.db.sessions.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'session not found', code: 'session_not_found' });
      return;
    }
    ctx.db.sessions.deletePermissionGrants(session.id);
    ctx.db.misc.audit('delete_permission_grants', session.id);
    res.json({ ok: true });
  });
}
