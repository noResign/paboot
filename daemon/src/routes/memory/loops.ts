import type { Express } from 'express';
import type { AppContext } from '../../app/context.js';
// Loop review, manual remember, and per-session memory mode.
import { filterCaptureText } from '../../memory/capture-filter.js';
import { hashContent } from '../../memory/store/index.js';
import { isMemoryEnabled } from '../../memory/settings.js';
import type { MemorySessionMode } from '../../memory/types.js';
import type { MemoryLoopDto, MemoryLoopStatusDto, MemoryLoopsResponse } from '../../types/api.js';
import { isMemorySessionMode, resolveScope } from './scope.js';

/** Write side: open loops, explicit remember and per-session memory mode. */
export function registerMemoryCaptureRoutes(app: Express, ctx: AppContext): void {
  app.get('/api/memory/loops', (req, res) => {
    const target = resolveScope(ctx, req, res, { allowDisabled: true });
    if (!target) return;
    // D38: `candidate_done` loops are proposed completions awaiting review.
    // They leave `open` so `[未完成]` recall stops showing finished work, but
    // they must stay listable somewhere or they would be unreviewable.
    const requested = req.query['status'] ?? 'open';
    if (requested !== 'open' && requested !== 'candidate_done' && requested !== 'all') {
      res.status(400).json({ error: 'invalid loop status', code: 'bad_request' });
      return;
    }
    const statuses: MemoryLoopStatusDto[] =
      requested === 'all' ? ['open', 'candidate_done'] : [requested];
    // Newest-updated first across all requested statuses, so the「跟进」tab
    // surfaces what changed most recently regardless of open / candidate_done.
    const loops: MemoryLoopDto[] = target.policy.scopes.flatMap((readScope) =>
      ctx.memory!.loops.listLoopsForReview(readScope.scope, statuses).map((loop) => ({
        ...loop,
        scope: readScope.scope,
      })),
    );
    res.json({ loops } satisfies MemoryLoopsResponse);
  });

  app.patch('/api/memory/loops/:id', (req, res) => {
    const target = resolveScope(ctx, req, res);
    if (!target) return;
    const action = req.body?.['action'];
    if (action !== 'confirm' && action !== 'reopen') {
      res.status(400).json({ error: 'action must be confirm or reopen', code: 'bad_request' });
      return;
    }
    const loopId = req.params['id']!;
    const changed = target.policy.scopes.some((readScope) =>
      action === 'confirm'
        ? ctx.memory!.loops.completeLoop(readScope.scope, loopId)
        : ctx.memory!.loops.reopenLoop(readScope.scope, loopId),
    );
    if (!changed) {
      res.status(404).json({ error: 'loop not found', code: 'loop_not_found' });
      return;
    }
    res.json({ ok: true, id: loopId, action });
  });

  app.post('/api/memory/remember', (req, res) => {
    const sessionId = typeof req.body?.['sessionId'] === 'string' ? req.body['sessionId'] : null;
    const messageId = Number(req.body?.['messageId']);
    if (!sessionId || !Number.isInteger(messageId)) {
      res.status(400).json({ error: 'sessionId and messageId are required', code: 'bad_request' });
      return;
    }
    const session = ctx.db.sessions.getSession(sessionId);
    if (!session?.workspace_id) {
      res.status(404).json({ error: 'session not found', code: 'session_not_found' });
      return;
    }
    const workspace = ctx.db.workspaces.getWorkspace(session.workspace_id);
    if (!workspace || !isMemoryEnabled(workspace, ctx.db.workspaces.getMemorySettings(workspace.id))) {
      res.status(400).json({ error: 'memory is not enabled for this workspace', code: 'memory_not_enabled' });
      return;
    }
    if (session.memory_mode === 'off') {
      res.status(400).json({ error: 'memory is disabled for this session', code: 'memory_disabled' });
      return;
    }
    const message = ctx.db.messages.listMessages(session.id).find((row) => row.id === messageId);
    if (!message) {
      res.status(404).json({ error: 'message not found', code: 'message_not_found' });
      return;
    }
    const content = filterCaptureText(message.content);
    if (content === '') {
      res.status(400).json({ error: 'message has no capturable content', code: 'empty_content' });
      return;
    }
    const ends = ctx.db.ends.listEnds(workspace.id);
    const lifeEnd =
      workspace.family === 'life'
        ? ends.find((end) => end.kind === 'life' && end.status === 'active')
        : undefined;
    const endId = session.end_id ?? lifeEnd?.id ?? null;
    const scoped = `workspace:${workspace.id}` as const;
    if (ctx.memory!.sources.hasTombstone(scoped, endId, hashContent(content))) {
      res.status(409).json({
        error: 'this content was forgotten and cannot be re-remembered',
        code: 'forgotten_content',
      });
      return;
    }
    const result = ctx.memory!.sources.insertSource({
      scope: scoped,
      workspaceId: workspace.id,
      endId,
      kind: 'manual',
      sourceTable: 'note',
      sessionId: session.id,
      messageId: null,
      occurredAt: message.created_at,
      content,
      meta: { rememberedFromMessageId: message.id },
    });
    ctx.memoryWorker?.kick();
    res.json({ ok: true, sourceId: result.source.id });
  });

  app.patch('/api/memory/session', (req, res) => {
    const sessionId = typeof req.body?.['sessionId'] === 'string' ? req.body['sessionId'] : null;
    const mode = req.body?.['mode'];
    if (!sessionId || !isMemorySessionMode(mode)) {
      res.status(400).json({ error: 'sessionId and a valid mode are required', code: 'bad_request' });
      return;
    }
    const session = ctx.db.sessions.getSession(sessionId);
    if (!session) {
      res.status(404).json({ error: 'session not found', code: 'session_not_found' });
      return;
    }
    const workspace = session.workspace_id ? ctx.db.workspaces.getWorkspace(session.workspace_id) : undefined;
    if (!workspace) {
      res.status(404).json({ error: 'workspace not found', code: 'workspace_not_found' });
      return;
    }
    if (session.kind !== 'chat') {
      res.status(400).json({ error: 'only chat sessions have memory', code: 'session_not_chat' });
      return;
    }
    // The per-session switch is a privacy choice, not a feature toggle: it must
    // be savable even while the workspace itself has memory disabled (dev is
    // off by default). Capture/injection already gate on the workspace switch.
    const previousMode = session.memory_mode;
    ctx.db.sessions.setSessionMemoryMode(session.id, mode as MemorySessionMode);
    // Turning off is a hard privacy boundary: anything said while off must not
    // be backfilled when memory is enabled again.
    if (previousMode === 'off' && mode !== 'off') {
      ctx.db.sessions.setSessionMemoryCaptureAfterMessageId(session.id, ctx.db.sessions.maxMessageId(session.id));
    }
    res.json({ sessionId: session.id, mode });
  });
}
