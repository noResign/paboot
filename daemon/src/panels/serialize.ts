import type { AppContext } from '../app/context.js';
import type { PanelRow } from '../db/db.js';
import type { PanelPhase, PanelStatus, PanelSummaryDto } from '../types/api.js';

export function toPanelSummary(ctx: AppContext, panel: PanelRow): PanelSummaryDto {
  const session = ctx.db.sessions.getSession(panel.session_id);
  return {
    id: panel.id,
    sessionId: panel.session_id,
    title: session?.title ?? panel.idea.slice(0, 80),
    idea: panel.idea,
    status: panel.status as PanelStatus,
    phase: panel.phase as PanelPhase,
    round: panel.round,
    maxRounds: panel.max_rounds,
    planDocId: panel.plan_doc_id,
    error: panel.error,
    createdAt: panel.created_at,
    updatedAt: panel.updated_at,
  };
}

/** Update a panel and publish a hint only when the visible state changed. */
export function updatePanelWithHint(
  ctx: AppContext,
  panelId: string,
  patch: Parameters<AppContext['db']['turns']['updatePanel']>[1],
): void {
  const before = ctx.db.turns.getPanel(panelId);
  ctx.db.turns.updatePanel(panelId, patch);
  const after = ctx.db.turns.getPanel(panelId);
  if (!before || !after) return;
  if (
    before.status === after.status &&
    before.phase === after.phase &&
    before.round === after.round &&
    before.plan_doc_id === after.plan_doc_id
  ) {
    return;
  }
  ctx.sessionNotifier?.publish(after.session_id, {
    type: 'panel_updated',
    sessionId: after.session_id,
    panel: toPanelSummary(ctx, after),
  });
}
