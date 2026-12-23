import type { AppContext } from '../app/context.js';
import {
  backendFor,
  createAgent,
  isValidHistoryRetentionDays,
  updateAgent,
  type CreateAgentInput,
  type UpdateAgentInput,
} from '../agents/index.js';
import { log } from '../platform/log.js';
import { deleteAgentProfile } from '../runs/agent-delete.js';
import { pruneDirectBotHistory } from '../runs/direct-bot-retention.js';
import {
  cleanupNativeSessions,
  collectAgentNativeSessions,
  type OwnedNativeSession,
} from '../runs/native-session-cleanup.js';
import { SPACE_MANAGER_ROLE } from './ensure.js';
import { SpaceAdminError, requireWorkspace, resolveWorkspaceBot } from './shared.js';

function assertKnownRuntime(ctx: AppContext, runtimeId: string): void {
  const known = new Set(ctx.registry.list().map((rt) => rt.id));
  if (!known.has(runtimeId)) {
    throw new SpaceAdminError(`unknown runtime: ${runtimeId}`, 'bad_request');
  }
}

export function getWorkspaceBotDetail(ctx: AppContext, workspaceId: string, idOrName: string) {
  requireWorkspace(ctx, workspaceId);
  const bot = resolveWorkspaceBot(ctx, workspaceId, idOrName);
  return {
    id: bot.id,
    name: bot.name,
    summary: bot.summary,
    avatar: bot.avatar,
    kind: bot.kind,
    runtime: bot.runtime,
    backend: backendFor(bot),
    model: bot.model,
    modelParameters: bot.modelParameters,
    instructions: bot.instructions,
    cwd: bot.cwd,
    extraDirs: bot.extraDirs,
    readOnly: bot.readOnly,
    permissionCeiling: bot.permissionCeiling,
    skills: bot.skills,
    budget: bot.budget,
    historyRetentionDays: bot.historyRetentionDays,
    templateBotKey: bot.templateBotKey,
    systemRole: bot.systemRole,
    heavy: bot.heavy,
    enabled: bot.enabled,
    version: bot.version,
  };
}

export function createWorkspaceBot(
  ctx: AppContext,
  workspaceId: string,
  input: {
    name: string;
    summary?: string;
    avatar?: string | null;
    runtime?: string | null;
    model?: string | null;
    instructions?: string;
    cwd?: string | null;
    extraDirs?: string[] | null;
    readOnly?: boolean;
    skills?: string[] | null;
    historyRetentionDays?: number | null;
    enabled?: boolean;
  },
) {
  const workspace = requireWorkspace(ctx, workspaceId);
  const requestedRuntime = typeof input.runtime === 'string' ? input.runtime.trim() : null;
  const isBuiltin = !requestedRuntime || requestedRuntime === 'builtin';
  if (!isBuiltin) assertKnownRuntime(ctx, requestedRuntime);
  const kind: CreateAgentInput['kind'] = isBuiltin ? 'builtin' : 'runtime';
  if (input.historyRetentionDays !== undefined && !isValidHistoryRetentionDays(input.historyRetentionDays)) {
    throw new SpaceAdminError('historyRetentionDays must be null or integer 1..365', 'bad_request');
  }
  const readOnly = input.readOnly ?? false;
  const agent = createAgent(ctx.db, workspace, {
    workspaceId: workspace.id,
    name: input.name,
    summary: input.summary,
    avatar: input.avatar ?? null,
    kind,
    runtime: isBuiltin ? null : requestedRuntime,
    model: input.model ?? null,
    instructions: input.instructions ?? '',
    cwd: input.cwd ?? null,
    extraDirs: input.extraDirs ?? null,
    readOnly,
    // Mirror the Bot creation UI: writable Bots follow the session's permission
    // mode (default `auto`, user may switch to `bypass`); read-only stays locked.
    permissionCeiling: readOnly ? 'readOnly' : 'bypass',
    skills: input.skills ?? null,
    historyRetentionDays: input.historyRetentionDays ?? null,
    heavy: !isBuiltin,
    enabled: input.enabled ?? true,
  });
  return getWorkspaceBotDetail(ctx, workspaceId, agent.id);
}

export function updateWorkspaceBot(
  ctx: AppContext,
  workspaceId: string,
  idOrName: string,
  patch: {
    name?: string;
    summary?: string;
    avatar?: string | null;
    runtime?: string | null;
    model?: string | null;
    instructions?: string;
    cwd?: string | null;
    extraDirs?: string[] | null;
    readOnly?: boolean;
    skills?: string[] | null;
    historyRetentionDays?: number | null;
    enabled?: boolean;
  },
) {
  const workspace = requireWorkspace(ctx, workspaceId);
  const target = resolveWorkspaceBot(ctx, workspaceId, idOrName);
  if (target.systemRole === SPACE_MANAGER_ROLE) {
    if (patch.enabled === false) {
      throw new SpaceAdminError(
        '不能通过管理工具停用空间管家自身，如需停用请在设置页手动操作',
        'system_agent_protected',
      );
    }
    if (patch.readOnly !== undefined) {
      throw new SpaceAdminError(
        '空间管家的只读属性由系统管理，不能通过管理工具修改',
        'system_agent_protected',
      );
    }
    if (patch.instructions !== undefined) {
      throw new SpaceAdminError(
        '空间管家自身的人设指令不能通过管理工具改写，请在设置页手动修改',
        'system_agent_protected',
      );
    }
  }
  if (target.kind === 'peer') {
    const disallowed =
      patch.runtime !== undefined ||
      patch.model !== undefined ||
      patch.instructions !== undefined ||
      patch.cwd !== undefined ||
      patch.extraDirs !== undefined ||
      patch.readOnly !== undefined ||
      patch.skills !== undefined;
    if (disallowed) {
      throw new SpaceAdminError(
        '远端 Peer Bot 仅支持修改名称、简介、头像、聊天保留天数与启停状态',
        'peer_agent_restricted',
      );
    }
  }
  const update: UpdateAgentInput = {};
  if (patch.name !== undefined) update.name = patch.name;
  if (patch.summary !== undefined) update.summary = patch.summary;
  if (patch.avatar !== undefined) update.avatar = patch.avatar;
  if (patch.runtime !== undefined) {
    const rt = typeof patch.runtime === 'string' ? patch.runtime.trim() : null;
    if (!rt || rt === 'builtin') {
      update.kind = 'builtin';
      update.runtime = null;
      update.heavy = false;
    } else {
      assertKnownRuntime(ctx, rt);
      update.kind = 'runtime';
      update.runtime = rt;
      update.heavy = true;
    }
  }
  if (patch.model !== undefined) update.model = patch.model;
  if (patch.instructions !== undefined) update.instructions = patch.instructions;
  if (patch.cwd !== undefined) update.cwd = patch.cwd;
  if (patch.extraDirs !== undefined) update.extraDirs = patch.extraDirs;
  if (patch.readOnly !== undefined) {
    update.readOnly = patch.readOnly;
    if (patch.readOnly) {
      update.permissionCeiling = 'readOnly';
    } else if (target.readOnly && target.permissionCeiling === 'readOnly') {
      update.permissionCeiling = 'bypass';
    }
  }
  if (patch.skills !== undefined) update.skills = patch.skills;
  if (patch.historyRetentionDays !== undefined) {
    if (!isValidHistoryRetentionDays(patch.historyRetentionDays)) {
      throw new SpaceAdminError('historyRetentionDays must be null or integer 1..365', 'bad_request');
    }
    update.historyRetentionDays = patch.historyRetentionDays;
  }
  if (patch.enabled !== undefined) update.enabled = patch.enabled;

  const ownedBefore: OwnedNativeSession[] =
    patch.runtime !== undefined
      ? ctx.db.agents
          .listSessionsForAgent(target.id)
          .flatMap((sessionId) => collectAgentNativeSessions(ctx, sessionId, target.id))
      : [];

  const updated = updateAgent(ctx.db, workspace, target.id, update);
  for (const sessionId of ctx.db.agents.listSessionsForAgent(updated.id)) {
    ctx.sessionNotifier?.publish(sessionId, { type: 'members_changed', sessionId });
  }
  if (
    updated.historyRetentionDays !== null &&
    updated.historyRetentionDays !== target.historyRetentionDays
  ) {
    setImmediate(() => {
      void pruneDirectBotHistory(ctx).catch((err) => {
        log.warn('direct-bot retention pass failed', err);
      });
    });
  }
  if (ownedBefore.length > 0) {
    void cleanupNativeSessions(ctx, ownedBefore);
  }
  return getWorkspaceBotDetail(ctx, workspaceId, updated.id);
}

export async function deleteWorkspaceBot(ctx: AppContext, workspaceId: string, idOrName: string) {
  requireWorkspace(ctx, workspaceId);
  const target = resolveWorkspaceBot(ctx, workspaceId, idOrName);
  const deleted = await deleteAgentProfile(ctx, target.id);
  return { deleted: true, id: deleted.id, name: deleted.name };
}
