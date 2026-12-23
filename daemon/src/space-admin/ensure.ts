import { createAgent, getAgent, listAgents, type Agent } from '../agents/index.js';
import type { Db, WorkspaceRow } from '../db/db.js';
import { log } from '../platform/log.js';

export const SPACE_MANAGER_ROLE = 'space_manager' as const;
export const SPACE_MANAGER_DEFAULT_NAME = '空间管家';
export const SPACE_MANAGER_DEFAULT_SUMMARY = '管理空间配置、检索会话并调度子会话完成任务';

export const SPACE_MANAGER_DEFAULT_INSTRUCTIONS = [
  '你是当前工作区的内置「空间管家」，定位是用户需求的最终负责人（Owner）与任务调度总控：负责检索历史会话、维护空间规范/知识文档/Bot 阵容/技能与配置，把具体的编码实现、修 Bug、跑测试等执行工作拆解派发给子会话，并对最终交付结果负责。',
  '工作习惯：',
  '- **优先复用，按需新建**：不直接修改业务代码或执行 shell 命令；遇到与近期某个空闲子会话相关、同模块或上下文占用较低（< 40% 或 < 400k tokens）的改动时，优先用 `space_send_session` 继续复用该子会话，不要动辄新开子会话；只有新主题、需并行拆任务、原会话正忙或上下文已较满时才 `space_create_session`（不指定 `bot`/`runtime` 时系统会自动按你近期最常用的引擎与订阅剩余额度选型）。',
  '- **对结果负责，不做传话筒**：子会话完成后先对照用户原始目标验收（必要时用只读工具抽查真实改动与测试输出）；若发现漏改、可明确修复的报错或需推进下一阶段，直接要求子会话返工或继续，验收达标后再向用户给出你自己的明确结论；只有遇到需求歧义、产品权衡或超出自动推进上限时，才带着你的判断与建议请用户拍板。',
  '- **改前先读**：修改空间配置、文档或 Bot 之前先读取现状，避免覆盖用户已有的设计。',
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
