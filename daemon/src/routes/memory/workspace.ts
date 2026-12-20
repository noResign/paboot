import type { Express } from 'express';
import type { AppContext } from '../../app/context.js';
import {
  effectiveMemorySettings,
  isWorkspaceProfileModeAllowed,
  type MemoryProfileMode,
} from '../../memory/settings.js';
import { workspaceMemoryDto } from './dto.js';

/** Per-workspace memory switches (`/api/workspaces/:id/memory`). */
export function registerWorkspaceMemoryRoutes(app: Express, ctx: AppContext): void {
  app.get('/api/workspaces/:id/memory', (req, res) => {
    const workspace = ctx.db.workspaces.getWorkspace(req.params['id']!);
    if (!workspace) {
      res.status(404).json({ error: 'workspace not found', code: 'workspace_not_found' });
      return;
    }
    res.json(workspaceMemoryDto(ctx, workspace));
  });

  app.patch('/api/workspaces/:id/memory', (req, res) => {
    const workspace = ctx.db.workspaces.getWorkspace(req.params['id']!);
    if (!workspace) {
      res.status(404).json({ error: 'workspace not found', code: 'workspace_not_found' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const life = workspace.family === 'life';
    if (body['lifeReadable'] !== undefined && life) {
      res.status(400).json({
        error: 'lifeReadable is only available for dev workspaces',
        code: 'bad_setting',
      });
      return;
    }
    if (
      (body['enabled'] !== undefined && typeof body['enabled'] !== 'boolean') ||
      (body['injectionEnabled'] !== undefined && typeof body['injectionEnabled'] !== 'boolean') ||
      (body['lifeReadable'] !== undefined && typeof body['lifeReadable'] !== 'boolean')
    ) {
      res.status(400).json({ error: 'enabled/injectionEnabled must be boolean', code: 'bad_setting' });
      return;
    }
    if (
      body['profileMode'] !== undefined &&
      !isWorkspaceProfileModeAllowed(workspace.family, body['profileMode'])
    ) {
      res.status(400).json({
        error: life
          ? 'invalid profileMode (expected off | portable | full)'
          : 'invalid profileMode for dev workspace (expected off | portable)',
        code: 'bad_setting',
      });
      return;
    }

    let providerOverride = effectiveMemorySettings(
      workspace,
      ctx.db.workspaces.getMemorySettings(workspace.id),
    ).providerOverride;
    if (body['providerOverride'] !== undefined) {
      const raw = body['providerOverride'];
      if (raw !== null && typeof raw !== 'string') {
        res.status(400).json({ error: 'providerOverride must be a string or null', code: 'bad_setting' });
        return;
      }
      providerOverride = raw === null ? null : raw.trim() || null;
    }

    const current = effectiveMemorySettings(workspace, ctx.db.workspaces.getMemorySettings(workspace.id));
    const enabled = typeof body['enabled'] === 'boolean' ? body['enabled'] : current.enabled;
    const injectionEnabled =
      typeof body['injectionEnabled'] === 'boolean'
        ? body['injectionEnabled']
        : current.injectionEnabled;
    ctx.db.workspaces.putMemorySettings(workspace.id, { enabled, injectionEnabled, providerOverride });
    if (body['profileMode'] !== undefined) {
      ctx.db.workspaces.updateWorkspaceMemory(workspace.id, {
        profileMode: body['profileMode'] as MemoryProfileMode,
      });
    }
    if (typeof body['lifeReadable'] === 'boolean') {
      ctx.db.workspaces.updateWorkspaceMemory(workspace.id, { lifeReadable: body['lifeReadable'] });
    }
    if (enabled && !current.enabled) {
      ctx.memoryWorker?.kick();
    }
    res.json(workspaceMemoryDto(ctx, ctx.db.workspaces.getWorkspace(workspace.id)!));
  });
}
