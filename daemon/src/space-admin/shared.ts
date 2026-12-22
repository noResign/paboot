import type { AppContext } from '../app/context.js';
import { getAgent, listAgents, type Agent } from '../agents/index.js';
import type { WorkspaceRow } from '../db/db.js';

export class SpaceAdminError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = 'SpaceAdminError';
  }
}

export function requireWorkspace(ctx: AppContext, workspaceId: string): WorkspaceRow {
  const workspace = ctx.db.workspaces.getWorkspace(workspaceId);
  if (!workspace) {
    throw new SpaceAdminError(`workspace not found: ${workspaceId}`, 'workspace_not_found');
  }
  return workspace;
}

export function resolveWorkspaceBot(ctx: AppContext, workspaceId: string, idOrName: string): Agent {
  const query = idOrName.trim();
  if (!query) throw new SpaceAdminError('bot id or name is required', 'bad_request');
  const byId = getAgent(ctx.db, query);
  if (byId && byId.workspaceId === workspaceId && !byId.panelId && !byId.isImplicit) return byId;
  const lower = query.toLowerCase();
  const byName = listAgents(ctx.db, workspaceId).find(
    (agent) => !agent.panelId && !agent.isImplicit && agent.name.toLowerCase() === lower,
  );
  if (byName) return byName;
  throw new SpaceAdminError(`bot not found in this workspace: ${idOrName}`, 'bot_not_found');
}
