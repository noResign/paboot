import type { Express, Response } from 'express';
import type { AppContext } from '../app/context.js';
import { parsePlanProgress } from '../knowledge/progress.js';
import { KnowledgeError } from '../knowledge/types.js';
import { log } from '../platform/log.js';
import { workspaceHead } from '../workspaces/git-head.js';
import { resolveScope } from './mcp-tasks.js';

const MAX_TITLE_CHARS = 200;
const MAX_SUMMARY_CHARS = 500;
const MAX_BODY_CHARS = 80_000;
const MAX_TAGS = 20;

/**
 * The host may save while converging, and may revise the same plan after the
 * meeting ends. `pending`/scouting/debating meetings have nothing to save yet.
 */
const SAVEABLE_PANEL_STATUSES = new Set<string>(['synthesizing', 'done', 'interrupted']);

/** A revised plan keeps the same file; only draft plans may be rewritten. */
function findExistingPlan(
  ctx: AppContext,
  workspaceId: string,
  sessionId: string,
  panel: { plan_doc_id: string | null } | null | undefined,
) {
  const plans = ctx.knowledge
    .list(workspaceId, { kind: 'plan' })
    .filter((doc) => doc.reviewStatus !== 'missing');
  const linked = panel?.plan_doc_id ? plans.find((doc) => doc.id === panel.plan_doc_id) : undefined;
  return linked ?? plans.find((doc) => doc.sourceSessionId === sessionId) ?? null;
}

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

    const panel = ctx.db.turns.getPanelBySession(scope.session.id);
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
      if (!SAVEABLE_PANEL_STATUSES.has(panel.status)) {
        sendError(
          res,
          409,
          'not_synthesizing',
          'the plan can only be saved while synthesizing or after the meeting has converged',
        );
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

    const baseCommit = workspaceHead(scope.workspace.path);
    const existing = findExistingPlan(ctx, scope.workspace.id, scope.session.id, panel);
    if (existing) {
      const planStatus = existing.planStatus ?? 'draft';
      if (planStatus !== 'draft') {
        res.status(409).json({
          error: `the plan is ${planStatus}; set it back to draft before revising`,
          code: 'plan_locked',
          document: {
            id: existing.id,
            path: existing.path,
            title: existing.title,
            planStatus,
          },
        });
        return;
      }
      const document = ctx.knowledge.updateAgentDocument(scope.workspace.id, existing.id, {
        title,
        body: planBody,
        ...(summary !== undefined ? { summary } : {}),
        ...(tags !== undefined ? { tags } : {}),
      });
      ctx.knowledge.setPlanBaseCommit(scope.workspace.id, existing.id, baseCommit);
      syncKnowledgeIndex(ctx, scope.workspace.id);
      ctx.db.misc.audit(
        'plan_update_mcp',
        JSON.stringify({
          workspaceId: scope.workspace.id,
          sessionId: scope.session.id,
          runId: scope.run.id,
          id: document.id,
          path: document.path,
        }),
      );
      res.status(200).json({
        ok: true,
        updated: true,
        document: {
          id: document.id,
          path: document.path,
          title: document.title,
          kind: 'plan',
          planStatus: document.planStatus ?? 'draft',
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
        baseCommit,
      },
    });
    if (panel) ctx.db.turns.updatePanel(panel.id, { planDocId: document.id });
    syncKnowledgeIndex(ctx, scope.workspace.id);
    ctx.db.misc.audit(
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

  /**
   * Implementation-agent endpoint behind `update_plan_task`. Only the run id is
   * trusted; the plan comes from `sessions.plan_id`, never from the agent.
   */
  app.post('/api/internal/mcp/update-plan-task', (req, res) => {
    const body = (req.body ?? {}) as { runId?: unknown; index?: unknown; done?: unknown };
    const scope = resolveScope(ctx, typeof body.runId === 'string' ? body.runId : undefined);
    if (!scope.ok) {
      sendError(res, scope.status, scope.code, scope.message);
      return;
    }
    const planId = scope.session.plan_id;
    if (!planId) {
      sendError(res, 409, 'not_plan_session', 'this session is not implementing a plan');
      return;
    }
    if (
      typeof body.index !== 'number' ||
      !Number.isInteger(body.index) ||
      body.index < 0 ||
      typeof body.done !== 'boolean'
    ) {
      sendError(res, 400, 'bad_request', 'index and done are required');
      return;
    }
    try {
      const document = ctx.knowledge.setPlanTaskState(
        scope.workspace.id,
        planId,
        body.index,
        body.done,
      );
      syncKnowledgeIndex(ctx, scope.workspace.id);
      const progress = parsePlanProgress(document.body);
      ctx.db.misc.audit(
        'plan_task_update',
        JSON.stringify({
          workspaceId: scope.workspace.id,
          sessionId: scope.session.id,
          runId: scope.run.id,
          id: document.id,
          index: body.index,
          done: body.done,
        }),
      );
      res.json({
        ok: true,
        document: {
          id: document.id,
          path: document.path,
          title: document.title,
          planStatus: document.planStatus ?? 'draft',
        },
        progress: progress ? { done: progress.done, total: progress.total } : null,
      });
    } catch (err) {
      if (err instanceof KnowledgeError) {
        sendError(res, err.status, err.code, err.message);
        return;
      }
      throw err;
    }
  });
}
