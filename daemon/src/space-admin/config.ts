import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { AppContext } from '../app/context.js';
import {
  backendFor,
  listAgents,
  pruneAgentPathsAfterDirRemoved,
} from '../agents/index.js';
import type { WorkspaceRow } from '../db/db.js';
import type { DocumentKind } from '../knowledge/types.js';
import { parseInboundPermissionMode } from '../permissions/permission-mode.js';
import {
  resolveEffectivePermissionMode,
  resolveEffectiveStoredPermissionMode,
} from '../permissions/security-profile.js';
import { log } from '../platform/log.js';
import { expandHome } from '../platform/paths.js';
import { syncAllSkills, syncTemplateSkills } from '../skills/apply.js';
import { SkillRegistry } from '../skills/registry.js';
import { skillRootsFor } from '../skills/roots.js';
import { deleteSkill } from '../skills/service.js';
import { applyWorkspaceTemplate } from '../spaces/apply.js';
import { isDaemonOwnedWorkspace, workspaceSpaceKey } from '../spaces/identity.js';
import { hasRealRepoInstructions, isGeneratedSpaceInstructionStub } from '../spaces/seed.js';
import {
  readWorkspaceInstructionFiles,
  readWorkspaceInstructions,
  writeWorkspaceDocInstructions,
  writeWorkspaceInstructions,
} from '../workspaces/instructions.js';
import { canonicalizeExistingDirectory, existingDirs } from '../workspaces/workspace-service.js';
import { SPACE_MANAGER_ROLE } from './ensure.js';
import { getWorkspaceSessionStatus } from './delegation.js';
import { summarizeRuntimePreferencesForSnapshot } from './runtime-policy.js';
import { listWorkspaceSessions } from './sessions.js';
import { SpaceAdminError, requireWorkspace, resolveWorkspaceBot } from './shared.js';

function skillRoots(ctx: AppContext, workspace: WorkspaceRow) {
  return skillRootsFor({
    workspacePath: workspace.path,
    dataDir: ctx.config.dataDir,
    templateSkillsDir: ctx.spaces?.skillsDirFor(workspaceSpaceKey(workspace)) ?? null,
  });
}

function usesWorkspaceDocBacking(ctx: AppContext, workspace: WorkspaceRow): boolean {
  if (!ctx.knowledge) return false;
  if (!workspace.builtin_key && workspace.is_managed_cwd !== 1) return false;
  const files = readWorkspaceInstructionFiles(workspace.path);
  return files.length === 0 || files.every((file) => isGeneratedSpaceInstructionStub(file.content));
}

export function getWorkspaceOverview(ctx: AppContext, workspaceId: string) {
  const workspace = requireWorkspace(ctx, workspaceId);
  const dirs = ctx.db.workspaces.listWorkspaceDirs(workspace.id);
  const shortcutDirs = ctx.db.workspaces.listWorkspaceShortcuts(workspace.id);
  const bots = listAgents(ctx.db, workspace.id)
    .filter((a) => !a.panelId && !a.isImplicit)
    .map((a) => ({
      id: a.id,
      name: a.name,
      summary: a.summary || a.name,
      kind: a.kind,
      backend: backendFor(a),
      model: a.model,
      readOnly: a.readOnly,
      permissionCeiling: a.permissionCeiling,
      enabled: a.enabled,
      systemRole: a.systemRole,
      templateBotKey: a.templateBotKey,
    }));
  const docs = ctx.knowledge
    ? ctx.knowledge.list(workspace.id).map((doc) => ({
        id: doc.id,
        path: doc.path,
        kind: doc.kind,
        title: doc.title,
        summary: doc.summary,
        tags: doc.tags,
        updatedAt: doc.updatedAt,
      }))
    : [];
  const skills = new SkillRegistry(skillRoots(ctx, workspace)).list().map((s) => ({
    id: s.id,
    name: s.name,
    source: s.source,
    description: s.description,
  }));
  const reusableTemplates = (ctx.spaces?.list() ?? [])
    .filter((def) => def.mode === 'reusable')
    .map((def) => ({
      key: def.key,
      name: def.name,
      description: def.description,
      version: def.version,
    }));
  const scheduledTasks = ctx.db.scheduledTasks
    .listScheduledTasks({ workspaceId: workspace.id })
    .map((t) => ({
      id: t.id,
      name: t.name,
      cron: t.cron_expr,
      enabled: t.enabled === 1,
      sessionId: t.session_id,
    }));
  const availableRuntimes = ctx.registry
    .list()
    .filter((rt) => {
      const detected = ctx.registry.detection(rt.id);
      return detected ? detected.available : rt.id === 'builtin';
    })
    .map((rt) => ({ id: rt.id, name: rt.name }));
  const sessionCount = ctx.db.sessions.countVisibleSessions(workspace.id);
  const knowledgeRoot = ctx.knowledge ? ctx.knowledge.root(workspace.id) : null;
  const hasRealRepo = hasRealRepoInstructions(workspace.path);
  const instructionsPath =
    (Boolean(workspace.builtin_key) || workspace.is_managed_cwd === 1) && knowledgeRoot && !hasRealRepo
      ? path.join(knowledgeRoot, 'WORKSPACE.md')
      : path.join(
          workspace.path,
          readWorkspaceInstructionFiles(workspace.path).find(
            (item) => item.content.trim().length > 0 && !isGeneratedSpaceInstructionStub(item.content),
          )?.name ?? 'CLAUDE.md',
        );

  return {
    workspace: {
      id: workspace.id,
      name: workspace.name,
      path: workspace.path,
      knowledgeRoot,
      instructionsPath,
      dirs,
      shortcutDirs,
      family: workspace.family,
      managedCwd: workspace.is_managed_cwd === 1,
      isBuiltin: Boolean(workspace.builtin_key),
      builtinKey: workspace.builtin_key ?? null,
      templateKey: workspaceSpaceKey(workspace),
      templateVersion: workspace.template_version ?? null,
      defaultRuntime: workspace.default_runtime ?? null,
      defaultPermissionMode: workspace.default_permission_mode
        ? resolveEffectiveStoredPermissionMode(workspace.default_permission_mode, ctx.builtinConfig)
        : null,
      sessionCount,
    },
    availableRuntimes,
    bots,
    knowledgeDocs: docs,
    skills,
    reusableTemplates,
    scheduledTasks,
  };
}

export function writeWorkspaceInstructionsDoc(ctx: AppContext, workspaceId: string, content: string) {
  const workspace = requireWorkspace(ctx, workspaceId);
  const current = readWorkspaceInstructions(workspace.path);
  let dto;
  if (usesWorkspaceDocBacking(ctx, workspace)) {
    dto = writeWorkspaceDocInstructions(ctx.knowledge!.root(workspace.id), content, current).dto;
  } else {
    dto = writeWorkspaceInstructions(workspace.path, content);
  }
  ctx.knowledgeIndex?.syncWorkspace(workspace.id);
  return dto;
}

export function writeWorkspaceKnowledgeDoc(
  ctx: AppContext,
  workspaceId: string,
  input: {
    id?: string;
    title?: string;
    kind?: DocumentKind;
    summary?: string;
    tags?: string[];
    folder?: string;
    body: string;
  },
) {
  requireWorkspace(ctx, workspaceId);
  if (!ctx.knowledge) throw new SpaceAdminError('knowledge store unavailable', 'unavailable');
  let detail;
  if (input.id) {
    detail = ctx.knowledge.updateAgentDocument(workspaceId, input.id, {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.kind !== undefined ? { kind: input.kind } : {}),
      ...(input.summary !== undefined ? { summary: input.summary } : {}),
      ...(input.tags !== undefined ? { tags: input.tags } : {}),
      body: input.body,
    });
  } else {
    if (!input.title?.trim()) {
      throw new SpaceAdminError('title is required when creating a knowledge document', 'bad_request');
    }
    detail = ctx.knowledge.createAgentDocument(workspaceId, {
      title: input.title,
      kind: input.kind ?? 'note',
      ...(input.summary !== undefined ? { summary: input.summary } : {}),
      ...(input.tags !== undefined ? { tags: input.tags } : {}),
      ...(input.folder !== undefined ? { folder: input.folder } : {}),
      body: input.body,
    });
  }
  ctx.knowledgeIndex?.syncWorkspace(workspaceId);
  return detail;
}

export function deleteWorkspaceKnowledgeDoc(ctx: AppContext, workspaceId: string, id: string) {
  requireWorkspace(ctx, workspaceId);
  if (!ctx.knowledge) throw new SpaceAdminError('knowledge store unavailable', 'unavailable');
  const detail = ctx.knowledge.get(workspaceId, id);
  ctx.knowledge.remove(workspaceId, id);
  ctx.knowledgeIndex?.syncWorkspace(workspaceId);
  return { deleted: true, id, title: detail.title, path: detail.path };
}

export function deleteWorkspaceSkill(ctx: AppContext, workspaceId: string, id: string) {
  const workspace = requireWorkspace(ctx, workspaceId);
  const removed = deleteSkill({ kind: 'workspace', workspacePath: workspace.path }, id.trim());
  if (!removed) {
    throw new SpaceAdminError(`workspace skill not found: ${id}`, 'skill_not_found');
  }
  try {
    syncAllSkills({
      dataDir: ctx.config.dataDir,
      workspacePaths: [workspace.path],
      homes: ctx.config.runtimeHomes,
      extraManagedRoots: ctx.spaces?.allSkillsDirs() ?? [],
    });
    if (isDaemonOwnedWorkspace(workspace) && ctx.spaces) {
      syncTemplateSkills({
        workspacePath: workspace.path,
        templateSkillsDir: ctx.spaces.skillsDirFor(workspaceSpaceKey(workspace)),
        knownTemplateRoots: ctx.spaces.allSkillsDirs(),
        homes: ctx.config.runtimeHomes,
      });
    }
  } catch (err) {
    log.warn('space-admin: failed to sync skills after delete', err);
  }
  return { deleted: true, id: id.trim() };
}

function resolveQuickPromptScopeId(
  ctx: AppContext,
  workspaceId: string,
  scopeType: 'agent' | 'session',
  scopeId: string,
): string {
  if (scopeType === 'agent') {
    return resolveWorkspaceBot(ctx, workspaceId, scopeId).id;
  }
  const session = ctx.db.sessions.getSession(scopeId);
  if (!session || session.workspace_id !== workspaceId || session.kind !== 'chat') {
    throw new SpaceAdminError(`session not found in this workspace: ${scopeId}`, 'session_not_found');
  }
  return session.id;
}

export function listWorkspaceQuickPrompts(
  ctx: AppContext,
  workspaceId: string,
  scopeType: 'agent' | 'session',
  scopeId: string,
) {
  requireWorkspace(ctx, workspaceId);
  const resolvedId = resolveQuickPromptScopeId(ctx, workspaceId, scopeType, scopeId);
  return ctx.db.quickPrompts.listByScope(scopeType, resolvedId).map((row) => ({
    id: row.id,
    scopeType: row.scope_type,
    scopeId: row.scope_id,
    label: row.label,
    content: row.content,
    sortOrder: row.sort_order,
  }));
}

export function manageWorkspaceQuickPrompts(
  ctx: AppContext,
  workspaceId: string,
  input: {
    action: 'create' | 'update' | 'delete';
    id?: string;
    scopeType?: 'agent' | 'session';
    scopeId?: string;
    label?: string;
    content?: string;
  },
) {
  requireWorkspace(ctx, workspaceId);
  if (input.action === 'create') {
    if (!input.scopeType || !input.scopeId) {
      throw new SpaceAdminError('scopeType and scopeId are required for create', 'bad_request');
    }
    const content = input.content?.trim() ?? '';
    if (!content) throw new SpaceAdminError('content is required', 'bad_request');
    const resolvedId = resolveQuickPromptScopeId(ctx, workspaceId, input.scopeType, input.scopeId);
    if (ctx.db.quickPrompts.countByScope(input.scopeType, resolvedId) >= 20) {
      throw new SpaceAdminError('quick prompts limit reached (max 20)', 'quick_prompts_limit');
    }
    const created = ctx.db.quickPrompts.create({
      id: `qp_${randomUUID()}`,
      scopeType: input.scopeType,
      scopeId: resolvedId,
      label: (input.label ?? '').trim().slice(0, 40),
      content: content.slice(0, 4_000),
    });
    return { action: 'create', prompt: created };
  }

  const id = input.id?.trim() ?? '';
  if (!id) throw new SpaceAdminError('prompt id is required', 'bad_request');
  const existing = ctx.db.quickPrompts.get(id);
  if (!existing) throw new SpaceAdminError(`quick prompt not found: ${id}`, 'not_found');
  resolveQuickPromptScopeId(ctx, workspaceId, existing.scope_type, existing.scope_id);

  if (input.action === 'delete') {
    ctx.db.quickPrompts.delete(id);
    return { action: 'delete', deleted: true, id };
  }

  const updated = ctx.db.quickPrompts.update(id, {
    ...(input.label !== undefined ? { label: input.label.trim().slice(0, 40) } : {}),
    ...(input.content !== undefined ? { content: input.content.trim().slice(0, 4_000) } : {}),
  });
  return { action: 'update', prompt: updated };
}

function resolveStoredDirTarget(raw: string, storedDirs: readonly string[]): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (storedDirs.includes(trimmed)) return trimmed;
  const resolved = existingDirs([trimmed])[0] ?? path.resolve(expandHome(trimmed));
  if (storedDirs.includes(resolved)) return resolved;
  return resolved;
}

function sanitizeInline(value: string, maxChars = 120): string {
  const flat = value.replace(/[\r\n\t]+/g, ' ').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim();
  if (flat.length <= maxChars) return flat;
  return `${flat.slice(0, maxChars - 1)}…`;
}

export function updateWorkspaceSettings(
  ctx: AppContext,
  workspaceId: string,
  patch: {
    name?: string;
    defaultRuntime?: string | null;
    defaultPermissionMode?: string | null;
    addDirs?: string[];
    removeDirs?: string[];
    addShortcuts?: string[];
    removeShortcuts?: string[];
  },
) {
  const workspace = requireWorkspace(ctx, workspaceId);
  const update: {
    name?: string;
    defaultRuntime?: string | null;
    defaultPermissionMode?: string | null;
  } = {};

  // Phase 1: Validate and canonicalize every input before touching SQLite.
  if (patch.name !== undefined) {
    const trimmed = patch.name.trim().slice(0, 80);
    if (!trimmed) throw new SpaceAdminError('workspace name must not be empty', 'bad_request');
    update.name = trimmed;
  }
  if (patch.defaultRuntime !== undefined) {
    if (patch.defaultRuntime === null || patch.defaultRuntime.trim() === '') {
      update.defaultRuntime = null;
    } else {
      const candidate = patch.defaultRuntime.trim();
      const known = new Set(ctx.registry.list().map((rt) => rt.id));
      if (!known.has(candidate)) {
        throw new SpaceAdminError(`unknown defaultRuntime: ${candidate}`, 'bad_request');
      }
      update.defaultRuntime = candidate;
    }
  }
  if (patch.defaultPermissionMode !== undefined) {
    if (patch.defaultPermissionMode === null) {
      update.defaultPermissionMode = null;
    } else {
      const parsed = parseInboundPermissionMode(patch.defaultPermissionMode);
      if (!parsed) {
        throw new SpaceAdminError(`invalid defaultPermissionMode: ${patch.defaultPermissionMode}`, 'bad_request');
      }
      update.defaultPermissionMode = resolveEffectivePermissionMode(parsed, ctx.builtinConfig);
    }
  }

  const dirsToAdd: string[] = [];
  for (const dir of patch.addDirs ?? []) {
    const real = canonicalizeExistingDirectory(dir);
    if (real !== workspace.path && !dirsToAdd.includes(real)) {
      dirsToAdd.push(real);
    }
  }
  const shortcutsToAdd: string[] = [];
  for (const dir of patch.addShortcuts ?? []) {
    const real = canonicalizeExistingDirectory(dir);
    if (!shortcutsToAdd.includes(real)) shortcutsToAdd.push(real);
  }

  const storedDirs = ctx.db.workspaces.listWorkspaceDirs(workspace.id);
  const dirsToRemove: string[] = [];
  for (const dir of patch.removeDirs ?? []) {
    const target = resolveStoredDirTarget(dir, storedDirs);
    if (target && !dirsToRemove.includes(target)) dirsToRemove.push(target);
  }
  const storedShortcuts = ctx.db.workspaces.listWorkspaceShortcuts(workspace.id);
  const shortcutsToRemove: string[] = [];
  for (const dir of patch.removeShortcuts ?? []) {
    const target = resolveStoredDirTarget(dir, storedShortcuts);
    if (target && !shortcutsToRemove.includes(target)) shortcutsToRemove.push(target);
  }

  // Phase 2: Commit all updates atomically in one transaction.
  ctx.db.transaction(() => {
    if (Object.keys(update).length > 0) {
      ctx.db.workspaces.updateWorkspace(workspace.id, update);
    }
    for (const real of dirsToAdd) {
      ctx.db.workspaces.addWorkspaceDir(workspace.id, real);
    }
    for (const target of dirsToRemove) {
      ctx.db.workspaces.removeWorkspaceDir(workspace.id, target);
      pruneAgentPathsAfterDirRemoved(ctx.db, workspace, target);
    }
    for (const real of shortcutsToAdd) {
      ctx.db.workspaces.addWorkspaceShortcut(workspace.id, real);
    }
    for (const target of shortcutsToRemove) {
      ctx.db.workspaces.removeWorkspaceShortcut(workspace.id, target);
    }
  });
  ctx.db.misc.audit(
    'space_admin_update_workspace',
    JSON.stringify({
      id: workspace.id,
      ...(Object.keys(update).length > 0 ? { update } : {}),
      ...(dirsToAdd.length > 0 ? { addDirs: dirsToAdd } : {}),
      ...(dirsToRemove.length > 0 ? { removeDirs: dirsToRemove } : {}),
      ...(shortcutsToAdd.length > 0 ? { addShortcuts: shortcutsToAdd } : {}),
      ...(shortcutsToRemove.length > 0 ? { removeShortcuts: shortcutsToRemove } : {}),
    }),
  );

  return getWorkspaceOverview(ctx, workspace.id).workspace;
}

export function applyWorkspaceSpaceTemplate(
  ctx: AppContext,
  workspaceId: string,
  templateKey: string,
  options: { overwriteDocs?: boolean; restoreMissingBots?: boolean } = {},
) {
  const workspace = requireWorkspace(ctx, workspaceId);
  if (workspace.builtin_key) {
    throw new SpaceAdminError('内置单例空间不能切换为其他模版', 'builtin_space_locked');
  }
  const definition = ctx.spaces?.get(templateKey.trim());
  if (!definition || definition.mode !== 'reusable') {
    throw new SpaceAdminError(`unknown or non-reusable space template: ${templateKey}`, 'template_not_found');
  }
  const applied = applyWorkspaceTemplate({
    db: ctx.db,
    knowledge: ctx.knowledge,
    registry: ctx.registry,
    definition,
    workspace,
    overwriteDocs: options.overwriteDocs === true,
    restoreMissingBots: options.restoreMissingBots === true,
  });
  if (isDaemonOwnedWorkspace(applied.workspace) && ctx.spaces) {
    try {
      syncTemplateSkills({
        workspacePath: applied.workspace.path,
        templateSkillsDir: ctx.spaces.skillsDirFor(workspaceSpaceKey(applied.workspace)),
        knownTemplateRoots: ctx.spaces.allSkillsDirs(),
        homes: ctx.config.runtimeHomes,
      });
    } catch (err) {
      log.warn('space-admin: failed to sync template skills', err);
    }
  }
  ctx.knowledgeIndex?.syncWorkspace(workspace.id);
  return {
    templateKey: definition.key,
    templateVersion: definition.version,
    seededDocs: applied.seededDocs,
    seededBots: applied.seededBots,
  };
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`;
  return String(tokens);
}

function formatChildContextTag(c: {
  contextTokens: number | null;
  contextWindow: number | null;
  contextUtilization: number | null;
  messageCount: number;
}): string {
  if (c.contextTokens !== null && c.contextWindow !== null && c.contextUtilization !== null) {
    return `上下文${formatCompactTokens(c.contextTokens)}/${formatCompactTokens(c.contextWindow)}(${c.contextUtilization}%)`;
  }
  if (c.contextTokens !== null) {
    return `上下文~${formatCompactTokens(c.contextTokens)}`;
  }
  return `${c.messageCount}条`;
}

export function buildSpaceAdminSnapshot(
  ctx: AppContext,
  workspaceId: string,
  currentSessionId: string,
): string {
  const overview = getWorkspaceOverview(ctx, workspaceId);
  const recent = listWorkspaceSessions(ctx, workspaceId, {
    currentSessionId,
    includeCurrent: false,
    limit: 5,
  });
  const recentChildren = getWorkspaceSessionStatus(ctx, workspaceId, currentSessionId, {
    limit: 6,
  }).sessions;
  const activeChildren = recentChildren.filter(
    (s) => s.state === 'running' || s.state === 'waiting_permission',
  );
  const runtimePrefs = summarizeRuntimePreferencesForSnapshot(
    ctx,
    workspaceId,
    overview.workspace.defaultRuntime,
  );
  // Look up 1:1 direct session active context (since last `context_reset`) for
  // non-manager Bots so the manager can judge topic relevance and context load
  // before deciding whether to pass `resetContext: true`.
  const directSessionByBot = new Map<string, string>();
  for (const bot of overview.bots) {
    if (bot.systemRole === SPACE_MANAGER_ROLE) continue;
    const ds = ctx.db.sessions.findDirectBotSession(workspaceId, bot.id);
    if (ds) directSessionByBot.set(bot.id, ds.id);
  }
  const directIds = [...directSessionByBot.values()];
  const directSummaries = ctx.db.messages.activeSessionContextSummaries(directIds);
  const directLatestRuns = ctx.db.runs.getLatestRunsBySessionIds(directIds);
  const directCtxUsage = ctx.db.runs.contextUsageForRuns(
    [...directLatestRuns.values()].map((r) => r.id),
  );
  const formatBotDirectContext = (botId: string): string => {
    const sid = directSessionByBot.get(botId);
    if (!sid) return '';
    const summary = directSummaries.get(sid);
    // If never chatted or nothing has been sent since the last `context_reset`,
    // treat the 1:1 context as empty so stale pre-reset usage is not shown.
    const activeMsgCount = summary?.activeMessageCount ?? 0;
    if (activeMsgCount === 0) return '';
    const latestRun = directLatestRuns.get(sid);
    const runAfterReset =
      latestRun !== undefined &&
      (summary?.lastResetAt === null ||
        summary?.lastResetAt === undefined ||
        latestRun.started_at >= summary.lastResetAt);
    const usage = runAfterReset ? directCtxUsage.get(latestRun.id) : undefined;
    const ctxTokens = usage?.contextTokens ?? null;
    const ctxWindow = usage?.contextWindow ?? null;
    const ctxUtil =
      ctxTokens !== null && ctxWindow !== null && ctxWindow > 0
        ? Math.min(100, Math.round((ctxTokens / ctxWindow) * 100))
        : null;
    const ctxTag = formatChildContextTag({
      contextTokens: ctxTokens,
      contextWindow: ctxWindow,
      contextUtilization: ctxUtil,
      messageCount: activeMsgCount,
    });
    const topic = summary?.latestUserMessage?.trim()
      ? `,最近:"${sanitizeInline(summary.latestUserMessage, 40)}"`
      : '';
    return `,1:1:${sid},${ctxTag}${topic}`;
  };
  const lines: string[] = [
    '## 当前空间管理快照',
    `- 工作区：${sanitizeInline(overview.workspace.name)}（id: ${overview.workspace.id}，主目录: ${sanitizeInline(overview.workspace.path, 200)}）`,
    ...(overview.workspace.dirs.length > 0
      ? [`- 附加目录：${overview.workspace.dirs.map((d) => sanitizeInline(d, 200)).join('、')}`]
      : []),
    `- 空间模版：${overview.workspace.templateKey ?? '无'}；默认引擎：${overview.workspace.defaultRuntime ?? '未指定'}；默认权限：${overview.workspace.defaultPermissionMode ?? '默认'}`,
    `- 可用运行引擎：${overview.availableRuntimes.map((r) => r.id).join(', ') || 'builtin'}`,
    `- 自动引擎首选顺序：${runtimePrefs}`,
    `- 当前 Bots（${overview.bots.length}）：${
      overview.bots.length > 0
        ? overview.bots
            .map(
              (b) =>
                `${sanitizeInline(b.name, 40)}[${b.backend}${b.systemRole === SPACE_MANAGER_ROLE ? ',管家' : ''}${b.enabled ? '' : ',已停用'}${formatBotDirectContext(b.id)}]`,
            )
            .join('、')
        : '暂无'
    }`,
    `- 知识文档（${overview.knowledgeDocs.length}）：${
      overview.knowledgeDocs.length > 0
        ? overview.knowledgeDocs
            .slice(0, 12)
            .map((d) => `${sanitizeInline(d.title, 60)}(${sanitizeInline(d.path, 80)})`)
            .join('、') + (overview.knowledgeDocs.length > 12 ? '…' : '')
        : '暂无'
    }`,
    `- 可见技能（${overview.skills.length}）：${
      overview.skills.length > 0
        ? overview.skills
            .slice(0, 15)
            .map((s) => `${sanitizeInline(s.id, 60)}(${s.source})`)
            .join('、') + (overview.skills.length > 15 ? '…' : '')
        : '暂无'
    }`,
    ...(activeChildren.length > 0
      ? [
          `- 活跃子会话（${activeChildren.length}）：${activeChildren
            .map(
              (c) =>
                `${sanitizeInline(c.title, 60)}[${c.sessionId}, ${
                  c.state === 'waiting_permission'
                    ? `待审批(${c.waitingPermissionCount})`
                    : '运行中'
                }]`,
            )
            .join('；')}`,
        ]
      : []),
    ...(recentChildren.length > 0
      ? [
          `- 近期子会话（相关且低占用空闲会话优先用 space_send_session 复用）：${recentChildren
            .map((c) => {
              const stateLabel =
                c.state === 'waiting_permission'
                  ? `待审批(${c.waitingPermissionCount})`
                  : c.state === 'running'
                    ? '运行中'
                    : c.state === 'failed'
                      ? '上次失败'
                      : '空闲';
              const cwdTag =
                c.cwd !== overview.workspace.path
                  ? `, ${sanitizeInline(path.relative(overview.workspace.path, c.cwd) || c.cwd, 40)}`
                  : '';
              return `${sanitizeInline(c.title, 50)}[${c.sessionId}, ${c.runtime}, ${stateLabel}, ${formatChildContextTag(c)}${cwdTag}]`;
            })
            .join('；')}`,
        ]
      : []),
    `- 历史会话（共 ${overview.workspace.sessionCount} 个）：${
      recent.sessions.length > 0
        ? recent.sessions.map((s) => `${sanitizeInline(s.title, 60)}[${s.id}, ${s.messageCount}条]`).join('；')
        : '暂无其他会话'
    }`,
  ];
  return lines.join('\n');
}
