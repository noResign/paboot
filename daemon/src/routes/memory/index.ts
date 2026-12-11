import type { Express } from 'express';
import type { AppContext } from '../../app/context.js';
import { registerMemorySearchRoutes } from './search.js';
import { registerMemoryClaimRoutes } from './claims.js';
import { registerMemoryEntityRoutes } from './entities.js';
import { registerMemoryCaptureRoutes } from './loops.js';
import { registerWorkspaceMemoryRoutes } from './workspace.js';
import { registerInternalMemoryRoutes } from './internal.js';

/** All `/api/memory/*`, workspace memory and internal memory endpoints, grouped by domain. */
export function registerMemoryRoutes(app: Express, ctx: AppContext): void {
  registerMemorySearchRoutes(app, ctx);
  registerMemoryClaimRoutes(app, ctx);
  registerMemoryEntityRoutes(app, ctx);
  registerMemoryCaptureRoutes(app, ctx);
  registerWorkspaceMemoryRoutes(app, ctx);
  registerInternalMemoryRoutes(app, ctx);
}
