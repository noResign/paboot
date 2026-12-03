import type { Express, Response } from 'express';
import type { AppContext } from '../app/context.js';
import { log } from '../platform/log.js';
import { resolveScope } from './mcp-tasks.js';

const MAX_TITLE_CHARS = 200;
const MAX_SUMMARY_CHARS = 500;
const MAX_BODY_CHARS = 80_000;
const MAX_TAGS = 20;

function sendError(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ error: message, code });
}

/** K2 is derived index state: a failure must not fail the plan write. */
function syncKnowledgeIndex(ctx: AppContext, workspaceId: string): void {
  try {
    ctx.knowledgeIndex?.syncWorkspace(workspaceId);
  } catch (err) {
    log.warn(`knowledge index sync failed for workspace ${workspaceId}`, err);
  }
}

/**
 * Agent-facing endpoint behind the `paboot_plans` MCP server.
 *
 * Only the run id is trusted; session and workspace are resolved server-side.
 * The tool is mounted only for cabinet meetings, and this route re-checks the
 * purpose so a prompt-injected agent cannot write a plan from an ordinary chat.
 */
export function registerMcpPlanRoutes(app: Express, ctx: AppContext): void {
  app.post('/api/internal/mcp/save-plan', (req, res) => {
    const body = (req.body ?? {}) as {
      runId?: string;
      title?: unknown;
      body?: unknown;
      summary?: unknown;
      tags?: unknown;
    };
    const scope = resolveScope(ctx, body.runId);
    if (!scope.ok) {
      sendError(res, scope.status, scope.code, scope.message);
      return;
    }
    if (scope.session.purpose !== 'cabinet') {
      sendError(res, 403, 'not_cabinet', 'save_plan is only available in a cabinet meeting');
      return;
    }
    if (scope.run.trigger === 'scheduled') {
      sendError(res, 409, 'recursion_blocked', 'a scheduled run cannot save a cabinet plan');
      return;
    }

    const panel = ctx.db.getPanelBySession(scope.session.id);
    if (panel?.plan_doc_id) {
      res.status(409).json({
        error: 'a plan already exists for this cabinet meeting',
        code: 'plan_exists',
        document: { id: panel.plan_doc_id },
      });
      return;
    }
    if (panel) {
      let hostAgentId: string | null = null;
      try {
        const config = JSON.parse(panel.config_json ?? '') as { hostAgentId?: unknown };
        if (typeof config.hostAgentId === 'string') hostAgentId = config.hostAgentId;
      } catch {
        hostAgentId = null;
      }
      // Fail closed: an unreadable snapshot must not turn every member into the host.
      if (!hostAgentId) {
        sendError(res, 409, 'panel_config_invalid', 'the cabinet meeting snapshot is unreadable');
        return;
      }
      if (scope.run.agent_id !== hostAgentId) {
        sendError(res, 403, 'not_cabinet_host', 'only the cabinet host may save the plan');
        return;
      }
      if (panel.status !== 'synthesizing') {
        sendError(res, 409, 'not_synthesizing', 'the plan can only be saved during synthesis');
        return;
      }
    }

    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title || title.length > MAX_TITLE_CHARS) {
      sendError(res, 400, 'bad_request', `title is required (max ${MAX_TITLE_CHARS} chars)`);
      return;
    }
    const planBody = typeof body.body === 'string' ? body.body : '';
    if (!planBody.trim() || planBody.length > MAX_BODY_CHARS) {
      sendError(res, 400, 'bad_request', `body is required (max ${MAX_BODY_CHARS} chars)`);
      return;
    }
    if (
      body.tags !== undefined &&
      (!Array.isArray(body.tags) || body.tags.some((tag) => typeof tag !== 'string'))
    ) {
      sendError(res, 400, 'bad_request', 'tags must be an array of strings');
      return;
    }
    const summary =
      typeof body.summary === 'string' ? body.summary.trim().slice(0, MAX_SUMMARY_CHARS) : undefined;
    const tags = Array.isArray(body.tags)
      ? body.tags
          .map((tag) => String(tag).trim())
          .filter(Boolean)
          .slice(0, MAX_TAGS)
      : undefined;

    const existing = ctx.knowledge
      .list(scope.workspace.id, { kind: 'plan' })
      .find((doc) => doc.sourceSessionId === scope.session.id);
    if (existing) {
      res.status(409).json({
        error: 'a plan already exists for this cabinet meeting',
        code: 'plan_exists',
        document: {
          id: existing.id,
          path: existing.path,
          title: existing.title,
          planStatus: existing.planStatus ?? 'draft',
        },
      });
      return;
    }

    const document = ctx.knowledge.createAgentDocument(scope.workspace.id, {
      title,
      body: planBody,
      kind: 'plan',
      summary: summary || null,
      tags,
      planMeta: {
        sourceSessionId: scope.session.id,
        panelId: panel?.id ?? null,
      },
    });
    if (panel) ctx.db.updatePanel(panel.id, { planDocId: document.id });
    syncKnowledgeIndex(ctx, scope.workspace.id);
    ctx.db.audit(
      'plan_save_mcp',
      JSON.stringify({
        workspaceId: scope.workspace.id,
        sessionId: scope.session.id,
        runId: scope.run.id,
        id: document.id,
        path: document.path,
      }),
    );
    res.status(201).json({
      ok: true,
      document: {
        id: document.id,
        path: document.path,
        title: document.title,
        kind: 'plan',
        planStatus: document.planStatus ?? 'draft',
      },
    });
  });
}
