import { createAgent, getAgent, listAgents, type Agent } from '../agents/index.js';
import type { Db, WorkspaceRow } from '../db/db.js';
import { log } from '../platform/log.js';

export const SPACE_MANAGER_ROLE = 'space_manager' as const;
export const SPACE_MANAGER_DEFAULT_NAME = '空间管家';
export const SPACE_MANAGER_DEFAULT_SUMMARY = '管理空间配置、检索会话并调度子会话完成任务';

export const SPACE_MANAGER_DEFAULT_INSTRUCTIONS = [
  '你是当前工作区的内置「空间管家」，定位是空间管理与任务调度总控：负责检索历史会话、维护空间规范/知识文档/Bot 阵容/技能与配置，并将具体的编码实现、修 Bug、跑测试等执行工作拆解并派发给独立子会话完成。',
  '工作习惯：',
  '- 不直接修改业务代码或执行 shell 命令；遇到开发、调试、重构或跟进旧对话需求，先用只读工具摸清结构，再灵活调度空间内的既有会话、业务 Bot 或任一可用引擎子会话去完成（唯独不能指挥自己）。',
  '- 多个互不冲突的子任务可在同一轮并行派发，全部结束后系统会自动唤醒你向用户汇总结果。',
  '- 修改空间配置、文档或 Bot 之前先读取现状，避免覆盖用户已有的设计。',
].join('\n');

function allocateSpaceManagerName(existingNames: ReadonlySet<string>): string {
  const base = SPACE_MANAGER_DEFAULT_NAME;
  if (!existingNames.has(base.toLowerCase())) return base;
  for (let i = 2; i < 100; i += 1) {
    const candidate = `${base} ${i}`;
    if (!existingNames.has(candidate.toLowerCase())) return candidate;
  }
  return `${base}_${Date.now().toString(36).slice(-4)}`;
}

/**
 * Ensure the given workspace has its built-in `空间管家` (`systemRole = 'space_manager'`) Bot.
 *
 * Idempotent: returns the existing row if already present (even when disabled
 * or renamed by the user). Never touches other Bots or `default_agent_id`.
 */
export function ensureWorkspaceSpaceManager(db: Db, workspace: WorkspaceRow): Agent | null {
  const existingRow = db.agents.getAgentBySystemRole(workspace.id, SPACE_MANAGER_ROLE);
  if (existingRow) {
    return getAgent(db, existingRow.id);
  }
  const existingNames = new Set(
    listAgents(db, workspace.id)
      .filter((agent) => !agent.panelId)
      .map((agent) => agent.name.toLowerCase()),
  );
  const name = allocateSpaceManagerName(existingNames);
  try {
    return createAgent(db, workspace, {
      workspaceId: workspace.id,
      name,
      summary: SPACE_MANAGER_DEFAULT_SUMMARY,
      kind: 'builtin',
      runtime: null,
      instructions: SPACE_MANAGER_DEFAULT_INSTRUCTIONS,
      readOnly: false,
      permissionCeiling: 'bypass',
      systemRole: SPACE_MANAGER_ROLE,
      heavy: false,
      enabled: true,
    });
  } catch (err) {
    // Handle concurrent creation races cleanly by re-reading once.
    const raced = db.agents.getAgentBySystemRole(workspace.id, SPACE_MANAGER_ROLE);
    if (raced) return getAgent(db, raced.id);
    log.warn(`space-manager: failed to ensure for workspace "${workspace.id}"`, err);
    return null;
  }
}

/**
 * Idempotent startup backfill: ensure every existing workspace has its built-in
 * `空间管家` Bot. Returns how many new space managers were created.
 */
export function ensureAllWorkspacesSpaceManager(db: Db): number {
  let created = 0;
  for (const workspace of db.workspaces.listWorkspaces()) {
    if (db.agents.getAgentBySystemRole(workspace.id, SPACE_MANAGER_ROLE)) continue;
    const ensured = ensureWorkspaceSpaceManager(db, workspace);
    if (ensured) created += 1;
  }
  return created;
}
