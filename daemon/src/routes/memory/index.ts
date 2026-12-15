import type { Express } from 'express';
import type { AppContext } from '../../app/context.js';
import { registerMemorySearchRoutes } from './search.js';
import { registerMemoryItemRoutes } from './items.js';
import { registerWorkspaceMemoryRoutes } from './workspace.js';
import { registerInternalMemoryRoutes } from './internal.js';

/** All `/api/memory/*`, workspace memory and internal memory endpoints (Memory v2). */
export function registerMemoryRoutes(app: Express, ctx: AppContext): void {
  registerMemorySearchRoutes(app, ctx);
  registerMemoryItemRoutes(app, ctx);
  registerWorkspaceMemoryRoutes(app, ctx);
  registerInternalMemoryRoutes(app, ctx);
}
