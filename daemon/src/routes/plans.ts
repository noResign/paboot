import { randomUUID } from 'node:crypto';
import type { Express, Response } from 'express';
import type { AppContext } from '../app/context.js';
import type { WorkspaceRow } from '../db/db.js';
import type { KnowledgeDocument } from '../knowledge/types.js';
import { KnowledgeError } from '../knowledge/types.js';
import { asyncRoute } from '../http/async-route.js';
import { getDefaultPermissionMode } from '../permissions/permission-mode.js';
import { resolveEffectivePermissionMode } from '../permissions/security-profile.js';
import { dispatchTurn, TurnHttpError } from '../rooms/dispatch-turn.js';
import { titleFromPrompt } from '../runs/session-title.js';
import type { CreateTurnResponse, ImplementPlanResponse, PlanSummaryDto } from '../types/api.js';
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
  const workspace = ctx.db.getWorkspace(id);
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
): PlanSummaryDto {
  return {
    id: plan.id,
    title: plan.title,
    summary: plan.summary,
    path: plan.path,
    status: plan.planStatus ?? 'draft',
    authority: plan.authority,
    reviewStatus: plan.reviewStatus,
    sourceSessionId: plan.sourceSessionId ?? null,
    implementationSessionId: ctx.db.findSessionByPlanId(workspace.id, plan.id)?.id ?? null,
    updatedAt: plan.updatedAt,
  };
}

/** Plan list + implementation handoff. */
export function registerPlanRoutes(app: Express, ctx: AppContext): void {
  app.get('/api/workspaces/:id/plans', (req, res) => {
    const workspace = workspaceOr404(ctx, req.params.id!, res);
    if (!workspace) return;
    const plans = ctx.knowledge
      .list(workspace.id, { kind: 'plan' })
      .filter((plan) => plan.reviewStatus !== 'missing')
      .map((plan) => planSummary(ctx, workspace, plan));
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

      const reasons: string[] = [];
      if (plan.authority !== 'curated') reasons.push('unverified');
      if (plan.planStatus === 'done' || plan.planStatus === 'abandoned') reasons.push('closed');
      if (reasons.length > 0 && body.confirm !== true) {
        res.status(409).json({
          error: 'plan needs confirmation before implementation',
          code: 'plan_needs_confirmation',
          reasons,
          plan: planSummary(ctx, workspace, plan),
        });
        return;
      }

      const existing = ctx.db.findSessionByPlanId(workspace.id, plan.id);
      if (existing) {
        if (plan.planStatus !== 'implementing') {
          ctx.knowledge.setPlanStatus(workspace.id, plan.id, 'implementing');
        }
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
      const session = ctx.db.createSession({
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
        ctx.db.audit(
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
        ctx.db.deleteSession(session.id);
        ctx.knowledge.setPlanStatus(workspace.id, plan.id, previousStatus);
        if (err instanceof TurnHttpError) {
          res.status(err.status).json({ error: err.message, code: err.code });
          return;
        }
        throw err;
      }
    }),
  );
}
