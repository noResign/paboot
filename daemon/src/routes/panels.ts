import type { Express, Response } from 'express';
import type { AppContext } from '../app/context.js';
import type { AdvisorTemplateRow, PanelRow, WorkspaceRow } from '../db/db.js';
import {
  DefinitionDraftError,
  draftPanelFromIdea,
  getAgent,
  listSessionAgents,
} from '../agents/index.js';
import { buildPanelRounds, sumPanelUsage } from '../panels/rounds.js';
import { toPanelSummary } from '../panels/serialize.js';
import { asyncRoute } from '../http/async-route.js';
import { cancelPanel, continuePanel, createPanel } from '../panels/service.js';
import { runPanel } from '../panels/orchestrator.js';
import {
  addOp,
  MAX_NOTE_CHARS,
  newOpId,
  patchNote,
  readOps,
  removeOp,
} from '../panels/ops.js';
import { extendRoundCap, MAX_TOTAL_ROUNDS, type AdvisorDraft } from '../panels/types.js';
import { PanelError as PanelFailure } from '../panels/types.js';
import type {
  AdvisorTemplateDto,
  AdvisorTemplateResponse,
  AdvisorTemplatesResponse,
  ContinuePanelResponse,
  CreatePanelResponse,
  DraftPanelResponse,
  PanelDetailResponse,
  PanelDto,
  PanelOpResponse,
  PanelOpsResponse,
  PanelParticipantDto,
  PanelsResponse,
  SessionPanelResponse,
} from '../types/api.js';

const MAX_ADVISOR_NAME_CHARS = 40;
const MAX_ADVISOR_SUMMARY_CHARS = 40;
const MAX_ADVISOR_INSTRUCTIONS_CHARS = 20_000;

function toAdvisorTemplate(row: AdvisorTemplateRow): AdvisorTemplateDto {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    name: row.name,
    summary: row.summary,
    instructions: row.instructions,
    model: row.model,
    runtime: row.runtime,
    sourceAgentId: row.source_agent_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface PanelRouteHooks {
  /** Tests replace this with a no-op so panel creation does not call a model. */
  startPanel?: (ctx: AppContext, panelId: string) => void;
}

function workspaceOr404(ctx: AppContext, id: string, res: Response): WorkspaceRow | null {
  const workspace = ctx.db.workspaces.getWorkspace(id);
  if (!workspace) {
    res.status(404).json({ error: 'workspace not found', code: 'workspace_not_found' });
    return null;
  }
  return workspace;
}

function panelOr404(ctx: AppContext, id: string, res: Response): PanelRow | null {
  const panel = ctx.db.turns.getPanel(id);
  if (!panel) {
    res.status(404).json({ error: 'panel not found', code: 'panel_not_found' });
    return null;
  }
  return panel;
}

function toDetail(ctx: AppContext, panel: PanelRow): PanelDto {
  const participants: PanelParticipantDto[] = listSessionAgents(ctx.db, panel.session_id).map(
    (row) => ({
      agentId: row.agent.id,
      name: row.agent.name,
      summary: row.agent.summary,
      role: row.role,
    }),
  );
  const tasks = ctx.db.turns.listTasksByPanel(panel.id);
  const usageByRun = ctx.db.runs.usageForRuns(
    tasks.map((task) => task.run_id).filter((id): id is string => Boolean(id)),
  );
  const { rounds, failures } = buildPanelRounds({
    panelId: panel.id,
    tasks,
    messageFor: (taskId) => ctx.db.turns.getTaskMessage(taskId),
    agentName: (agentId) => getAgent(ctx.db, agentId)?.name ?? agentId,
    runUsage: (runId) => usageByRun.get(runId),
  });
  const usage = sumPanelUsage(rounds);
  return {
    ...toPanelSummary(ctx, panel),
    workspaceId: panel.workspace_id,
    participants,
    rounds,
    failures,
    ...(usage ? { usage } : {}),
    extendCap: extendRoundCap(panel.round),
    maxTotalRounds: MAX_TOTAL_ROUNDS,
  };
}

function sendPanelError(res: Response, err: unknown): boolean {
  if (err instanceof PanelFailure) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return true;
  }
  return false;
}

/** A template may name a runtime that is not installed now; reject it up front. */
function resolveRuntime(ctx: AppContext, runtime: string | null): string | null {
  if (!runtime) return null;
  const driver = ctx.registry.driver(runtime);
  if (!driver || driver.internal) {
    throw new PanelFailure('runtime_unavailable', 400, `unknown runtime: ${runtime}`);
  }
  return runtime;
}

function parseAdvisors(value: unknown): AdvisorDraft[] | null {
  if (!Array.isArray(value)) return null;
  const advisors: AdvisorDraft[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') return null;
    const record = item as Record<string, unknown>;
    if (typeof record.name !== 'string' || typeof record.instructions !== 'string') return null;
    advisors.push({
      name: record.name,
      summary: typeof record.summary === 'string' ? record.summary : '',
      instructions: record.instructions,
      model: typeof record.model === 'string' && record.model ? record.model : null,
      runtime:
        typeof record.runtime === 'string' && record.runtime && record.runtime !== 'builtin'
          ? record.runtime
          : null,
    });
  }
  return advisors;
}

export function registerPanelRoutes(
  app: Express,
  ctx: AppContext,
  hooks: PanelRouteHooks = {},
): void {
  const startPanel =
    hooks.startPanel ?? ((inner: AppContext, panelId: string) => void runPanel(inner, panelId));

  app.get('/api/workspaces/:id/advisors', (req, res) => {
    const workspace = workspaceOr404(ctx, req.params.id!, res);
    if (!workspace) return;
    res.json({
      advisors: ctx.db.turns.listAdvisorTemplates(workspace.id).map(toAdvisorTemplate),
    } satisfies AdvisorTemplatesResponse);
  });

  app.post('/api/workspaces/:id/advisors', (req, res) => {
    const workspace = workspaceOr404(ctx, req.params.id!, res);
    if (!workspace) return;
    const body = (req.body ?? {}) as {
      name?: unknown;
      summary?: unknown;
      instructions?: unknown;
      model?: unknown;
      runtime?: unknown;
    };
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > MAX_ADVISOR_NAME_CHARS) {
      res.status(400).json({
        error: `name is required (max ${MAX_ADVISOR_NAME_CHARS} chars)`,
        code: 'bad_request',
      });
      return;
    }
    const instructions =
      typeof body.instructions === 'string' ? body.instructions.trim() : '';
    if (!instructions || instructions.length > MAX_ADVISOR_INSTRUCTIONS_CHARS) {
      res.status(400).json({
        error: `instructions are required (max ${MAX_ADVISOR_INSTRUCTIONS_CHARS} chars)`,
        code: 'bad_request',
      });
      return;
    }
    const summary =
      typeof body.summary === 'string'
        ? body.summary.trim().slice(0, MAX_ADVISOR_SUMMARY_CHARS)
        : '';
    const model =
      typeof body.model === 'string' && body.model.trim() ? body.model.trim() : null;
    let runtime: string | null;
    try {
      runtime = resolveRuntime(
        ctx,
        typeof body.runtime === 'string' && body.runtime.trim() && body.runtime !== 'builtin'
          ? body.runtime.trim()
          : null,
      );
    } catch (err) {
      if (sendPanelError(res, err)) return;
      throw err;
    }
    const advisor = ctx.db.turns.upsertAdvisorTemplate({
      workspaceId: workspace.id,
      name,
      summary,
      instructions,
      model,
      runtime,
    });
    ctx.db.misc.audit(
      'cabinet_advisor_save',
      JSON.stringify({ workspaceId: workspace.id, id: advisor.id }),
    );
    res.json({ advisor: toAdvisorTemplate(advisor) } satisfies AdvisorTemplateResponse);
  });

  app.delete('/api/workspaces/:id/advisors/:aid', (req, res) => {
    const workspace = workspaceOr404(ctx, req.params.id!, res);
    if (!workspace) return;
    if (!ctx.db.turns.deleteAdvisorTemplate(workspace.id, req.params.aid!)) {
      res.status(404).json({ error: 'advisor not found', code: 'advisor_not_found' });
      return;
    }
    ctx.db.misc.audit(
      'cabinet_advisor_delete',
      JSON.stringify({ workspaceId: workspace.id, id: req.params.aid! }),
    );
    res.json({ ok: true, id: req.params.aid! });
  });

  app.patch('/api/workspaces/:id/advisors/:aid', (req, res) => {
    const workspace = workspaceOr404(ctx, req.params.id!, res);
    if (!workspace) return;
    const current = ctx.db.turns.getAdvisorTemplate(req.params.aid!);
    if (!current || current.workspace_id !== workspace.id) {
      res.status(404).json({ error: 'advisor not found', code: 'advisor_not_found' });
      return;
    }
    const body = (req.body ?? {}) as {
      name?: unknown;
      summary?: unknown;
      instructions?: unknown;
      model?: unknown;
      runtime?: unknown;
    };

    let name: string | undefined;
    if (body.name !== undefined) {
      if (typeof body.name !== 'string') {
        res.status(400).json({ error: 'name must be a string', code: 'bad_request' });
        return;
      }
      name = body.name.trim();
      if (!name || name.length > MAX_ADVISOR_NAME_CHARS) {
        res.status(400).json({
          error: `name is required (max ${MAX_ADVISOR_NAME_CHARS} chars)`,
          code: 'bad_request',
        });
        return;
      }
      const conflict = ctx.db.turns.getAdvisorTemplateByName(workspace.id, name);
      if (conflict && conflict.id !== current.id) {
        res.status(409).json({
          error: 'another advisor already uses this name',
          code: 'advisor_name_exists',
        });
        return;
      }
    }

    let summary: string | undefined;
    if (body.summary !== undefined) {
      if (typeof body.summary !== 'string') {
        res.status(400).json({ error: 'summary must be a string', code: 'bad_request' });
        return;
      }
      summary = body.summary.trim().slice(0, MAX_ADVISOR_SUMMARY_CHARS);
    }

    let instructions: string | undefined;
    if (body.instructions !== undefined) {
      if (typeof body.instructions !== 'string') {
        res.status(400).json({ error: 'instructions must be a string', code: 'bad_request' });
        return;
      }
      instructions = body.instructions.trim();
      if (!instructions || instructions.length > MAX_ADVISOR_INSTRUCTIONS_CHARS) {
        res.status(400).json({
          error: `instructions are required (max ${MAX_ADVISOR_INSTRUCTIONS_CHARS} chars)`,
          code: 'bad_request',
        });
        return;
      }
    }

    const model =
      body.model === null
        ? null
        : typeof body.model === 'string' && body.model.trim()
          ? body.model.trim()
          : undefined;
    let runtime: string | null | undefined;
    if (body.runtime === null) {
      runtime = null;
    } else if (typeof body.runtime === 'string') {
      const trimmed = body.runtime.trim();
      try {
        runtime = resolveRuntime(ctx, trimmed === 'builtin' || !trimmed ? null : trimmed);
      } catch (err) {
        if (sendPanelError(res, err)) return;
        throw err;
      }
    }

    const advisor = ctx.db.turns.updateAdvisorTemplate(workspace.id, current.id, {
      ...(name !== undefined ? { name } : {}),
      ...(summary !== undefined ? { summary } : {}),
      ...(instructions !== undefined ? { instructions } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(runtime !== undefined ? { runtime } : {}),
    });
    if (!advisor) {
      res.status(404).json({ error: 'advisor not found', code: 'advisor_not_found' });
      return;
    }
    ctx.db.misc.audit(
      'cabinet_advisor_update',
      JSON.stringify({ workspaceId: workspace.id, id: advisor.id }),
    );
    res.json({ advisor: toAdvisorTemplate(advisor) } satisfies AdvisorTemplateResponse);
  });

  app.post('/api/workspaces/:id/advisors/from-agent', (req, res) => {
    const workspace = workspaceOr404(ctx, req.params.id!, res);
    if (!workspace) return;
    const body = (req.body ?? {}) as { agentId?: unknown };
    const agentId = typeof body.agentId === 'string' ? body.agentId : '';
    const agent = agentId ? ctx.db.agents.getAgent(agentId) : undefined;
    if (!agent || agent.workspace_id !== workspace.id) {
      res.status(404).json({ error: 'agent not found', code: 'agent_not_found' });
      return;
    }
    if (agent.kind === 'peer') {
      res.status(400).json({ error: 'peer agents cannot become advisors', code: 'peer_agent' });
      return;
    }
    const advisor = ctx.db.turns.upsertAdvisorTemplateFromAgent({
      workspaceId: workspace.id,
      sourceAgentId: agent.id,
      name: agent.name,
      summary: agent.summary,
      instructions: agent.instructions,
      model: agent.model,
      runtime: agent.kind === 'builtin' ? null : agent.runtime,
    });
    ctx.db.misc.audit(
      'cabinet_advisor_save',
      JSON.stringify({ workspaceId: workspace.id, id: advisor.id, fromAgent: agent.id }),
    );
    res.json({ advisor: toAdvisorTemplate(advisor) } satisfies AdvisorTemplateResponse);
  });

  app.post(
    '/api/workspaces/:id/panels/draft',
    asyncRoute(async (req, res) => {
      const workspace = workspaceOr404(ctx, req.params.id!, res);
      if (!workspace) return;
      const body = (req.body ?? {}) as {
        idea?: unknown;
        count?: unknown;
        includeWorkspace?: unknown;
      };
      try {
        const result = await draftPanelFromIdea(ctx, {
          workspaceId: workspace.id,
          idea: typeof body.idea === 'string' ? body.idea : '',
          count: typeof body.count === 'number' ? body.count : undefined,
          includeWorkspace: body.includeWorkspace === true,
        });
        res.json({ advisors: result.advisors } satisfies DraftPanelResponse);
      } catch (err) {
        if (err instanceof DefinitionDraftError) {
          res.status(err.status).json({ error: err.message, code: err.code });
          return;
        }
        throw err;
      }
    }),
  );

  app.post('/api/workspaces/:id/panels', (req, res) => {
    const workspace = workspaceOr404(ctx, req.params.id!, res);
    if (!workspace) return;
    const body = (req.body ?? {}) as {
      idea?: unknown;
      advisors?: unknown;
      maxRounds?: unknown;
      autoStart?: unknown;
      digest?: unknown;
    };
    const advisors = parseAdvisors(body.advisors);
    if (!advisors) {
      res.status(400).json({ error: 'advisors must be an array of {name, instructions}', code: 'bad_request' });
      return;
    }
    const autoStart = body.autoStart !== false;
    try {
      const created = createPanel(ctx, {
        workspace,
        idea: typeof body.idea === 'string' ? body.idea : '',
        advisors,
        maxRounds: typeof body.maxRounds === 'number' ? body.maxRounds : undefined,
        autoStart,
        digest: typeof body.digest === 'boolean' ? body.digest : undefined,
      });
      // A pending meeting starts on its first user message instead.
      if (autoStart) startPanel(ctx, created.panelId);
      res.status(201).json({
        panelId: created.panelId,
        sessionId: created.sessionId,
      } satisfies CreatePanelResponse);
    } catch (err) {
      if (sendPanelError(res, err)) return;
      throw err;
    }
  });

  app.get('/api/workspaces/:id/panels', (req, res) => {
    const workspace = workspaceOr404(ctx, req.params.id!, res);
    if (!workspace) return;
    const panels = ctx.db.turns.listPanels(workspace.id).map((panel) => toPanelSummary(ctx, panel));
    res.json({ panels } satisfies PanelsResponse);
  });

  app.get('/api/panels/:id', (req, res) => {
    const panel = panelOr404(ctx, req.params.id!, res);
    if (!panel) return;
    res.json({ panel: toDetail(ctx, panel) } satisfies PanelDetailResponse);
  });

  app.get('/api/sessions/:id/panel', (req, res) => {
    const panel = ctx.db.turns.getPanelBySession(req.params.id!);
    res.json({
      panel: panel ? toDetail(ctx, panel) : null,
    } satisfies SessionPanelResponse);
  });

  app.post('/api/panels/:id/cancel', (req, res) => {
    const panel = panelOr404(ctx, req.params.id!, res);
    if (!panel) return;
    if (!cancelPanel(ctx, panel.id)) {
      res.status(404).json({ error: 'panel not found', code: 'panel_not_found' });
      return;
    }
    res.json({ ok: true });
  });

  /** Notes and ops are only meaningful between debate rounds. */
  const canQueue = (panel: PanelRow): boolean =>
    panel.status === 'scouting' || panel.status === 'debating';
  const notRunning = (res: Response): void => {
    res.status(409).json({
      error: 'the meeting is past its debate rounds; instructions cannot be queued',
      code: 'panel_not_running',
    });
  };
  const participantIds = (panel: PanelRow): Set<string> =>
    new Set(listSessionAgents(ctx.db, panel.session_id).map((row) => row.agent.id));

  app.get('/api/panels/:id/ops', (req, res) => {
    const panel = panelOr404(ctx, req.params.id!, res);
    if (!panel) return;
    res.json({ ops: readOps(ctx.db, panel.id) } satisfies PanelOpsResponse);
  });

  app.post('/api/panels/:id/notes', (req, res) => {
    const panel = panelOr404(ctx, req.params.id!, res);
    if (!panel) return;
    if (!canQueue(panel)) {
      notRunning(res);
      return;
    }
    const body = (req.body ?? {}) as { text?: unknown; agentId?: unknown };
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text || text.length > MAX_NOTE_CHARS) {
      res.status(400).json({
        error: `text is required (max ${MAX_NOTE_CHARS} chars)`,
        code: 'bad_request',
      });
      return;
    }
    const agentId =
      typeof body.agentId === 'string' && body.agentId.trim() ? body.agentId.trim() : null;
    if (agentId && !participantIds(panel).has(agentId)) {
      res.status(400).json({ error: 'agent is not in this meeting', code: 'agent_not_member' });
      return;
    }
    const op = addOp(ctx.db, panel.id, {
      id: newOpId(),
      kind: 'note',
      text,
      agentId,
      createdAt: Date.now(),
    });
    res.json({ op } satisfies PanelOpResponse);
  });

  app.patch('/api/panels/:id/ops/:opId', (req, res) => {
    const panel = panelOr404(ctx, req.params.id!, res);
    if (!panel) return;
    if (!canQueue(panel)) {
      notRunning(res);
      return;
    }
    const body = (req.body ?? {}) as { text?: unknown; agentId?: unknown };
    let text: string | undefined;
    if (body.text !== undefined) {
      if (typeof body.text !== 'string') {
        res.status(400).json({ error: 'text must be a string', code: 'bad_request' });
        return;
      }
      text = body.text.trim();
      if (!text || text.length > MAX_NOTE_CHARS) {
        res.status(400).json({
          error: `text is required (max ${MAX_NOTE_CHARS} chars)`,
          code: 'bad_request',
        });
        return;
      }
    }
    let agentId: string | null | undefined;
    if (body.agentId !== undefined) {
      agentId =
        typeof body.agentId === 'string' && body.agentId.trim() ? body.agentId.trim() : null;
      if (agentId && !participantIds(panel).has(agentId)) {
        res.status(400).json({ error: 'agent is not in this meeting', code: 'agent_not_member' });
        return;
      }
    }
    const op = patchNote(ctx.db, panel.id, req.params.opId!, {
      ...(text !== undefined ? { text } : {}),
      ...(agentId !== undefined ? { agentId } : {}),
    });
    if (!op) {
      res.status(404).json({ error: 'note not found', code: 'op_not_found' });
      return;
    }
    res.json({ op } satisfies PanelOpResponse);
  });

  app.delete('/api/panels/:id/ops/:opId', (req, res) => {
    const panel = panelOr404(ctx, req.params.id!, res);
    if (!panel) return;
    if (!canQueue(panel)) {
      notRunning(res);
      return;
    }
    if (!removeOp(ctx.db, panel.id, req.params.opId!)) {
      res.status(404).json({ error: 'op not found', code: 'op_not_found' });
      return;
    }
    res.json({ ok: true, id: req.params.opId! });
  });

  app.post('/api/panels/:id/converge', (req, res) => {
    const panel = panelOr404(ctx, req.params.id!, res);
    if (!panel) return;
    if (panel.status !== 'debating') {
      res.status(409).json({
        error: 'early convergence is only available during the debate rounds',
        code: 'panel_not_running',
      });
      return;
    }
    const existing = readOps(ctx.db, panel.id).find((op) => op.kind === 'converge');
    const op =
      existing ??
      addOp(ctx.db, panel.id, { id: newOpId(), kind: 'converge', createdAt: Date.now() });
    res.json({ op } satisfies PanelOpResponse);
  });

  app.post('/api/panels/:id/extend', (req, res) => {
    const panel = panelOr404(ctx, req.params.id!, res);
    if (!panel) return;
    if (!canQueue(panel)) {
      notRunning(res);
      return;
    }
    const pendingExtends = readOps(ctx.db, panel.id).filter((op) => op.kind === 'extend').length;
    const cap = extendRoundCap(panel.round);
    if (panel.max_rounds + pendingExtends >= cap) {
      res.status(409).json({
        error: `the meeting cannot exceed ${cap} rounds`,
        code: 'round_limit',
      });
      return;
    }
    const op = addOp(ctx.db, panel.id, { id: newOpId(), kind: 'extend', createdAt: Date.now() });
    res.json({ op } satisfies PanelOpResponse);
  });

  app.post('/api/panels/:id/continue', (req, res) => {
    const panel = panelOr404(ctx, req.params.id!, res);
    if (!panel) return;
    const body = (req.body ?? {}) as { prompt?: unknown; rounds?: unknown };
    const prompt = typeof body.prompt === 'string' ? body.prompt : '';
    const rounds = body.rounds === undefined ? undefined : Number(body.rounds);
    try {
      const continued = continuePanel(ctx, panel.id, { prompt, rounds });
      ctx.db.misc.audit(
        'continue_panel',
        JSON.stringify({
          panelId: panel.id,
          sessionId: panel.session_id,
          turnId: continued.turnId,
          startRound: continued.startRound,
          endRound: continued.endRound,
        }),
      );
      void runPanel(ctx, panel.id, {}, {
        prompt: continued.text,
        startRound: continued.startRound,
        skipScout: continued.skipScout,
      });
      const updated = ctx.db.turns.getPanel(panel.id)!;
      res.status(202).json({
        panel: toDetail(ctx, updated),
        turnId: continued.turnId,
      } satisfies ContinuePanelResponse);
    } catch (err) {
      if (sendPanelError(res, err)) return;
      throw err;
    }
  });

  app.post('/api/panels/:id/advisors/:aid/rerun', (req, res) => {
    const panel = panelOr404(ctx, req.params.id!, res);
    if (!panel) return;
    if (panel.status !== 'debating') {
      notRunning(res);
      return;
    }
    const member = listSessionAgents(ctx.db, panel.session_id).find(
      (row) => row.agent.id === req.params.aid && row.role === 'member',
    );
    if (!member) {
      res.status(404).json({ error: 'advisor not found', code: 'advisor_not_found' });
      return;
    }
    const aid = member.agent.id;
    const existing = readOps(ctx.db, panel.id).find(
      (op) => op.kind === 'rerun' && op.agentId === aid,
    );
    const op =
      existing ??
      addOp(ctx.db, panel.id, {
        id: newOpId(),
        kind: 'rerun',
        agentId: aid,
        createdAt: Date.now(),
      });
    res.json({ op } satisfies PanelOpResponse);
  });
}
