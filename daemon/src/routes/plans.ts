import { randomUUID } from 'node:crypto';
import type { Express, Response } from 'express';
import type { AppContext } from '../app/context.js';
import { destroySession } from '../runs/session-destroy.js';
import type { WorkspaceRow } from '../db/db.js';
import { diffLines } from '../knowledge/diff.js';
import { parsePlanProgress } from '../knowledge/progress.js';
import type { KnowledgeDocument } from '../knowledge/types.js';
import { KnowledgeError } from '../knowledge/types.js';
import { asyncRoute } from '../http/async-route.js';
import { log } from '../platform/log.js';
import { getDefaultPermissionMode } from '../permissions/permission-mode.js';
import { resolveEffectivePermissionMode } from '../permissions/security-profile.js';
import { dispatchTurn, TurnHttpError } from '../rooms/dispatch-turn.js';
import { titleFromPrompt } from '../runs/session-title.js';
import { workspaceHead } from '../workspaces/git-head.js';
import type {
  CreateTurnResponse,
  ImplementPlanResponse,
  PlanDiffDto,
  PlanResponse,
  PlanSummaryDto,
  PlanVersionDetailResponse,
  PlanVersionsResponse,
} from '../types/api.js';
import {
  resolveNewSessionPermissionMode,
  resolveNewSessionRuntime,
} from '../workspaces/workspace-defaults.js';

const START_PLAN_PROMPT =
  '按方案开始实施。先完整阅读绑定的方案，再按阶段执行；每完成一个阶段简要汇报，不要扩大范围。';

function sendKnowledgeError(res: Response, err: unknown): void {
  if (err instanceof KnowledgeError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  res.status(500).json({ error: err instanceof Error ? err.message : String(err), code: 'internal_error' });
}

function workspaceOr404(ctx: AppContext, id: string, res: Response): WorkspaceRow | null {
  const workspace = ctx.db.workspaces.getWorkspace(id);
  if (!workspace) {
    res.status(404).json({ error: 'workspace not found', code: 'workspace_not_found' });
    return null;
  }
  return workspace;
}

function planSummary(
  ctx: AppContext,
  workspace: WorkspaceRow,
  plan: KnowledgeDocument,
  head: string | null,
): PlanSummaryDto {
  const progress = parsePlanProgress(ctx.knowledge.get(workspace.id, plan.id).body);
  return {
    id: plan.id,
    title: plan.title,
    summary: plan.summary,
    path: plan.path,
    status: plan.planStatus ?? 'draft',
    authority: plan.authority,
    reviewStatus: plan.reviewStatus,
    sourceSessionId: plan.sourceSessionId ?? null,
    implementationSessionId: ctx.db.sessions.findSessionByPlanId(workspace.id, plan.id)?.id ?? null,
    baseCommit: plan.baseCommit ?? null,
    stale: Boolean(plan.baseCommit && head && plan.baseCommit !== head),
    ...(progress ? { progress: { done: progress.done, total: progress.total } } : {}),
    readyToClose: Boolean(
      plan.planStatus === 'implementing' &&
        progress &&
        progress.total > 0 &&
        progress.done === progress.total,
    ),
    updatedAt: plan.updatedAt,
  };
}

/** K2 is derived index state: a failure must not fail the plan write. */
function syncKnowledgeIndex(ctx: AppContext, workspaceId: string): void {
  try {
    ctx.knowledgeIndex?.syncWorkspace(workspaceId);
  } catch (err) {
    log.warn(`knowledge index sync failed for workspace ${workspaceId}`, err);
  }
}

/** Plan list + implementation handoff. */
export function registerPlanRoutes(app: Express, ctx: AppContext): void {
  app.get('/api/workspaces/:id/plans', (req, res) => {
    const workspace = workspaceOr404(ctx, req.params.id!, res);
    if (!workspace) return;
    const head = workspaceHead(workspace.path);
    const plans = ctx.knowledge
      .list(workspace.id, { kind: 'plan' })
      .filter((plan) => plan.reviewStatus !== 'missing')
      .map((plan) => planSummary(ctx, workspace, plan, head));
    res.json({ plans });
  });

  app.post(
    '/api/workspaces/:id/plans/:kid/implement',
    asyncRoute(async (req, res) => {
      const workspace = workspaceOr404(ctx, req.params.id!, res);
      if (!workspace) return;
      const body = (req.body ?? {}) as { confirm?: unknown; runtime?: unknown };

      let plan: KnowledgeDocument;
      try {
        plan = ctx.knowledge.get(workspace.id, req.params.kid!);
      } catch (err) {
        sendKnowledgeError(res, err);
        return;
      }
      if (plan.kind !== 'plan') {
        res.status(400).json({ error: 'not a plan document', code: 'knowledge_not_plan' });
        return;
      }

      const head = workspaceHead(workspace.path);
      const reasons: string[] = [];
      if (plan.authority !== 'curated') reasons.push('unverified');
      if (plan.planStatus === 'done' || plan.planStatus === 'abandoned') reasons.push('closed');
      if (plan.baseCommit && head && plan.baseCommit !== head) reasons.push('stale');
      if (reasons.length > 0 && body.confirm !== true) {
        res.status(409).json({
          error: 'plan needs confirmation before implementation',
          code: 'plan_needs_confirmation',
          reasons,
          plan: planSummary(ctx, workspace, plan, head),
        });
        return;
      }

      const existing = ctx.db.sessions.findSessionByPlanId(workspace.id, plan.id);
      if (existing) {
        if (plan.planStatus !== 'implementing') {
          ctx.knowledge.setPlanStatus(workspace.id, plan.id, 'implementing');
        }
        ctx.knowledge.pinPlanVersion(workspace.id, plan.id);
        res.json({ sessionId: existing.id, created: false } satisfies ImplementPlanResponse);
        return;
      }

      const requestedRuntime =
        typeof body.runtime === 'string' && body.runtime.trim() ? body.runtime.trim() : undefined;
      const runtime = resolveNewSessionRuntime(workspace, requestedRuntime);
      const driver = ctx.registry.driver(runtime);
      if (!driver || driver.internal) {
        res.status(400).json({ error: `unknown runtime: ${runtime}`, code: 'unknown_runtime' });
        return;
      }
      const requestedPermissionMode = resolveNewSessionPermissionMode(
        workspace,
        undefined,
        getDefaultPermissionMode(ctx.db, ctx.config),
      );
      const permissionMode = resolveEffectivePermissionMode(requestedPermissionMode, ctx.builtinConfig);
      const session = ctx.db.sessions.createSession({
        id: randomUUID(),
        runtime,
        workspaceId: workspace.id,
        permissionMode,
        model: null,
        modelParameters: null,
        cwd: workspace.path,
        title: titleFromPrompt(plan.title),
        planId: plan.id,
      });

      const previousStatus = plan.planStatus ?? 'draft';
      ctx.knowledge.setPlanStatus(workspace.id, plan.id, 'implementing');
      // The version being implemented must survive retention.
      ctx.knowledge.pinPlanVersion(workspace.id, plan.id);
      try {
        const turn = await dispatchTurn(ctx, {
          session,
          workspace,
          prompt: START_PLAN_PROMPT,
          mentionIds: [],
          commandId: null,
          attachmentIds: [],
          planId: null,
        });
        ctx.db.misc.audit(
          'plan_implement',
          JSON.stringify({
            workspaceId: workspace.id,
            planId: plan.id,
            sessionId: session.id,
            runtime,
            confirmed: body.confirm === true,
          }),
        );
        res.status(201).json({
          sessionId: session.id,
          created: true,
          // The only gap is `reason`: dispatch-turn keeps it as string, while the
          // wire DTO narrows it to the known drop reasons.
          turn: turn as unknown as CreateTurnResponse,
        } satisfies ImplementPlanResponse);
      } catch (err) {
        await destroySession(ctx, session.id);
        ctx.knowledge.setPlanStatus(workspace.id, plan.id, previousStatus);
        if (err instanceof TurnHttpError) {
          res.status(err.status).json({ error: err.message, code: err.code });
          return;
        }
        throw err;
      }
    }),
  );

  app.get('/api/workspaces/:id/plans/:kid/versions', (req, res) => {
    const workspace = workspaceOr404(ctx, req.params.id!, res);
    if (!workspace) return;
    try {
      const versions = ctx.knowledge.listPlanVersions(workspace.id, req.params.kid!);
      res.json({ versions } satisfies PlanVersionsResponse);
    } catch (err) {
      sendKnowledgeError(res, err);
    }
  });

  app.get('/api/workspaces/:id/plans/:kid/versions/:vid', (req, res) => {
    const workspace = workspaceOr404(ctx, req.params.id!, res);
    if (!workspace) return;
    try {
      const { summary, body } = ctx.knowledge.getPlanVersion(
        workspace.id,
        req.params.kid!,
        req.params.vid!,
      );
      res.json({ version: summary, body } satisfies PlanVersionDetailResponse);
    } catch (err) {
      sendKnowledgeError(res, err);
    }
  });

  app.get('/api/workspaces/:id/plans/:kid/diff', (req, res) => {
    const workspace = workspaceOr404(ctx, req.params.id!, res);
    if (!workspace) return;
    const from = typeof req.query.from === 'string' ? req.query.from : '';
    if (!from) {
      res.status(400).json({ error: 'from is required', code: 'bad_request' });
      return;
    }
    const to = typeof req.query.to === 'string' && req.query.to ? req.query.to : null;
    try {
      const oldBody = ctx.knowledge.getPlanVersion(workspace.id, req.params.kid!, from).body;
      const newBody = to
        ? ctx.knowledge.getPlanVersion(workspace.id, req.params.kid!, to).body
        : ctx.knowledge.get(workspace.id, req.params.kid!).body;
      const diff = diffLines(oldBody, newBody);
      res.json({ from, to, ...diff } satisfies PlanDiffDto);
    } catch (err) {
      sendKnowledgeError(res, err);
    }
  });

  app.post('/api/workspaces/:id/plans/:kid/revert', (req, res) => {
    const workspace = workspaceOr404(ctx, req.params.id!, res);
    if (!workspace) return;
    const body = (req.body ?? {}) as { versionId?: unknown };
    const versionId = typeof body.versionId === 'string' ? body.versionId.trim() : '';
    if (!versionId) {
      res.status(400).json({ error: 'versionId is required', code: 'bad_request' });
      return;
    }
    try {
      const plan = ctx.knowledge.revertPlan(workspace.id, req.params.kid!, versionId);
      syncKnowledgeIndex(ctx, workspace.id);
      res.json({
        plan: planSummary(ctx, workspace, plan, workspaceHead(workspace.path)),
      } satisfies PlanResponse);
    } catch (err) {
      sendKnowledgeError(res, err);
    }
  });

  app.post('/api/workspaces/:id/plans/:kid/tasks', (req, res) => {
    const workspace = workspaceOr404(ctx, req.params.id!, res);
    if (!workspace) return;
    const body = (req.body ?? {}) as { index?: unknown; done?: unknown };
    if (
      typeof body.index !== 'number' ||
      !Number.isInteger(body.index) ||
      body.index < 0 ||
      typeof body.done !== 'boolean'
    ) {
      res.status(400).json({ error: 'index and done are required', code: 'bad_request' });
      return;
    }
    try {
      const plan = ctx.knowledge.get(workspace.id, req.params.kid!);
      if (plan.kind !== 'plan') {
        res.status(400).json({ error: 'not a plan document', code: 'knowledge_not_plan' });
        return;
      }
      const updated = ctx.knowledge.setPlanTaskState(
        workspace.id,
        plan.id,
        body.index,
        body.done,
        'user',
      );
      syncKnowledgeIndex(ctx, workspace.id);
      res.json({
        plan: planSummary(ctx, workspace, updated, workspaceHead(workspace.path)),
      } satisfies PlanResponse);
    } catch (err) {
      sendKnowledgeError(res, err);
    }
  });
}
