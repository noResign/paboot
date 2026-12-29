import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import express, { type Express } from 'express';
import type { AppContext } from './context.js';
import { requireAuth, requireRolePolicy } from '../http/auth.js';
import { corsMiddleware } from '../http/cors.js';
import { registerHealthRoutes } from '../routes/health.js';
import { registerAgentRoutes } from '../routes/agent.js';
import { registerAttachmentRoutes } from '../routes/attachments.js';
import { registerChangesRoutes } from '../routes/changes.js';
import { registerConfigRoutes } from '../routes/config.js';
import { registerDebugRoutes } from '../routes/debug.js';
import { registerDeployRoutes } from '../routes/deploy.js';
import { registerFileRoutes } from '../routes/files.js';
import { registerFsRoutes } from '../routes/fs.js';
import { registerKnowledgeRoutes } from '../routes/knowledge.js';
import { registerPlanRoutes } from '../routes/plans.js';
import { registerPanelRoutes } from '../routes/panels.js';
import { registerMcpServerRoutes } from '../routes/mcp-servers.js';
import { registerMemoryRoutes } from '../routes/memory/index.js';
import { registerSkillRoutes } from '../routes/skills.js';
import { registerPermissionRoutes } from '../routes/permissions.js';
import { registerProviderRoutes } from '../routes/providers.js';
import { registerRunRoutes } from '../routes/runs.js';
import { registerSessionOverviewRoutes } from '../routes/session-overview.js';
import { registerSessionPermissionRoutes } from '../routes/session-permissions.js';
import { registerSessionRoutes } from '../routes/sessions.js';
import { registerScheduledTaskRoutes } from '../routes/scheduled-tasks.js';
import { registerMcpTaskRoutes } from '../routes/mcp-tasks.js';
import { registerMcpPlanRoutes } from '../routes/mcp-plans.js';
import { registerMcpTodoRoutes } from '../routes/mcp-todos.js';
import { registerTodoRoutes } from '../routes/todos.js';
import { registerQuickPromptRoutes } from '../routes/quick-prompts.js';
import { registerSystemRoutes, type SystemRouteHooks } from '../routes/system.js';
import { registerAgentsRoutes } from '../routes/agents.js';
import { registerRoomRoutes } from '../routes/room.js';
import { guestTokenResolver, registerPeerInfoRoute, registerPeerRoutes } from '../routes/peer.js';
import { registerWorkspaceRoutes } from '../routes/workspaces.js';

export type ServerHooks = SystemRouteHooks;

export function createApp(ctx: AppContext, hooks: ServerHooks = {}): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(corsMiddleware());
  app.use(express.json({ limit: '1mb' }));

  // Health is unauthenticated so probes/load-balancers can reach it.
  registerHealthRoutes(app, ctx);
  // A peer probes identity before it has a token; this stays anonymous but
  // returns only display names and contract versions.
  registerPeerInfoRoute(app, ctx);

  // Everything else under /api requires a bearer token.
  app.use(
    '/api',
    requireAuth(ctx.config.token, {
      maxFailures: ctx.config.authMaxFailures,
      lockoutMs: ctx.config.authLockoutMs,
      agentToken: ctx.config.agentToken,
      serverToken: ctx.config.serverToken,
      guestToken: guestTokenResolver(ctx),
    }),
  );
  app.use('/api', requireRolePolicy());
  registerAgentRoutes(app, ctx);
  registerAttachmentRoutes(app, ctx);
  registerChangesRoutes(app, ctx);
  registerConfigRoutes(app, ctx);
  registerProviderRoutes(app, ctx);
  registerDeployRoutes(app, ctx);
  registerFileRoutes(app, ctx);
  registerFsRoutes(app, ctx);
  registerAgentsRoutes(app, ctx);
  registerRoomRoutes(app, ctx);
  registerPanelRoutes(app, ctx);
  registerPeerRoutes(app, ctx);
  registerWorkspaceRoutes(app, ctx);
  registerKnowledgeRoutes(app, ctx);
  registerPlanRoutes(app, ctx);
  registerMcpServerRoutes(app, ctx);
  registerSkillRoutes(app, ctx);
  registerMemoryRoutes(app, ctx);
  registerRunRoutes(app, ctx);
  registerSessionOverviewRoutes(app, ctx);
  registerSessionPermissionRoutes(app, ctx);
  registerSessionRoutes(app, ctx);
  registerScheduledTaskRoutes(app, ctx);
  registerMcpTaskRoutes(app, ctx);
  registerMcpPlanRoutes(app, ctx);
  registerTodoRoutes(app, ctx);
  registerQuickPromptRoutes(app, ctx);
  registerMcpTodoRoutes(app, ctx);
  registerPermissionRoutes(app, ctx);
  // [debug] live debug page + operator-only snapshot API (see docs/debug.md)
  registerDebugRoutes(app, ctx);
  registerSystemRoutes(app, hooks);
  // Mount custom space capability routes last so they can never shadow core
  // daemon, debug, or system routes.
  ctx.spaceCapabilities?.registerAllRoutes(app, ctx);

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'not found', code: 'not_found' });
  });

  return app;
}

export function startServer(ctx: AppContext, hooks: ServerHooks = {}): http.Server | https.Server {
  const app = createApp(ctx, hooks);

  if (ctx.config.tls) {
    const server = https.createServer(
      {
        key: fs.readFileSync(ctx.config.tls.key),
        cert: fs.readFileSync(ctx.config.tls.cert),
      },
      app,
    );
    server.listen(ctx.config.port, ctx.config.host);
    return server;
  }

  const server = app.listen(ctx.config.port, ctx.config.host);
  return server;
}
