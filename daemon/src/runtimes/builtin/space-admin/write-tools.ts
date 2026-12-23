import type { AppContext } from '../../../app/context.js';
import type { DocumentKind } from '../../../knowledge/types.js';
import type { ProductPermissionMode } from '../../../permissions/permission-mode.js';
import {
  applyWorkspaceSpaceTemplate,
  cancelWorkspaceSession,
  createDelegatedSession,
  createWorkspaceBot,
  deleteWorkspaceBot,
  deleteWorkspaceKnowledgeDoc,
  deleteWorkspaceSession,
  deleteWorkspaceSkill,
  manageWorkspaceQuickPrompts,
  sendToWorkspaceSession,
  updateWorkspaceBot,
  updateWorkspaceSettings,
  writeWorkspaceInstructionsDoc,
  writeWorkspaceKnowledgeDoc,
} from '../../../space-admin/index.js';
import type { ToolImplementation } from '../tools/types.js';
import {
  asBoolean,
  asNullableString,
  asNumber,
  asRecord,
  asString,
  asStringArray,
  makeSpaceTool,
  okJson,
  optionalEnum,
  requireEnum,
} from './tool-helpers.js';

const WRITABLE_DOC_KINDS = [
  'convention',
  'requirement',
  'tech_doc',
  'adr',
  'decision',
  'gotcha',
  'contract',
  'runbook',
  'note',
] as const;

export interface SpaceDelegationToolOptions {
  parentPermissionMode?: ProductPermissionMode;
  delegationDepth?: number;
  delegationChainId?: string;
}

export function createSpaceOrchestrationTools(
  ctx: AppContext,
  workspaceId: string,
  currentSessionId: string,
  currentRunId: string,
  options: SpaceDelegationToolOptions = {},
): ToolImplementation[] {
  const { parentPermissionMode, delegationDepth, delegationChainId } = options;
  return [
    // ── Orchestration: Delegate work to independent child sessions ──────────
    makeSpaceTool(
      {
        name: 'space_create_session',
        title: '创建并派发子会话',
        description:
          '在当前工作区创建一个独立子会话并立即在后台启动执行（非阻塞返回 sessionId）。注意：若新任务与某个近期空闲子会话相关且上下文占用较低（< 40% 或 < 400k tokens），请优先调用 `space_send_session` 复用原会话而非新建。省略 `bot` 与 `runtime` 时，系统自动按用户最近 7 个常规会话的引擎偏好排序（同次数按最近使用优先），并在订阅引擎剩余额度 ≤ 15% 时自动顺延到下一个可用引擎；任意开启 `autoSummarize` 的子会话完成后会立即增量唤醒空间管家验收。',
        inputSchema: {
          type: 'object',
          properties: {
            title: { type: 'string', description: '简洁清晰的子任务标题（必填）。' },
            prompt: { type: 'string', description: '发给子会话的完整执行指令与验收标准（必填）。' },
            bot: {
              type: 'string',
              description: '可选：指定子会话主答 Bot 的 ID 或精确名称（不能为空间管家自身）。',
            },
            members: {
              type: 'array',
              items: { type: 'string' },
              description: '可选：额外拉入该子会话协作的本空间 Bot ID 或名称列表（不能包含空间管家自身）。',
            },
            runtime: {
              type: 'string',
              description:
                '可选：仅当用户明确要求某引擎时才指定（如 claude / codex / deepseek / antigravity / builtin）；通常请省略，由系统按最近 7 个会话习惯与订阅剩余额度自动选择。',
            },
            cwd: {
              type: 'string',
              description: '可选：子会话工作目录（必须位于当前工作区授权根目录内）。',
            },
            permissionMode: {
              type: 'string',
              enum: ['readOnly', 'auto', 'bypass'],
              description: '可选：子会话权限模式（不会高于当前父 Run 有效权限与目标 Bot 上限）。',
            },
            autoSummarize: {
              type: 'boolean',
              description: '可选：同轮派发的会话全部完成后是否自动唤醒空间管家验收处理，默认 true。',
            },
          },
          required: ['title', 'prompt'],
        },
        sideEffect: 'write',
        concurrencySafe: false,
      },
      async (raw) => {
        const input = asRecord(raw);
        const permissionMode = optionalEnum(
          'permissionMode',
          input.permissionMode,
          ['readOnly', 'auto', 'bypass'] as const,
        );
        return okJson(
          await createDelegatedSession(ctx, {
            workspaceId,
            parentSessionId: currentSessionId,
            parentRunId: currentRunId,
            parentPermissionMode,
            delegationDepth,
            delegationChainId,
            title: asString(input.title) ?? '',
            prompt: asString(input.prompt) ?? '',
            bot: asString(input.bot),
            members: asStringArray(input.members),
            runtime: asString(input.runtime),
            cwd: asString(input.cwd),
            permissionMode,
            autoSummarize: asBoolean(input.autoSummarize),
          }),
        );
      },
    ),
    makeSpaceTool(
      {
        name: 'space_send_session',
        title: '向已有会话或 Bot 派发指令',
        description:
          '优先推荐用于复用近期相关且上下文占用较低（< 40% 或 < 400k tokens）的空闲子会话、继续已有对话，或向目标 Bot 的 1:1 会话发送指令（不能指挥当前会话或空间管家自身）。单轮权限自动收敛至不高于当前父 Run，完成后默认自动增量唤醒管家验收。',
        inputSchema: {
          type: 'object',
          properties: {
            sessionId: {
              type: 'string',
              description: '目标已有会话 ID（与 bot 二选一；传 sessionId 时直接复用该会话）。',
            },
            bot: {
              type: 'string',
              description: '目标本空间 Bot 的 ID 或精确名称（省略 sessionId 时，自动复用/创建该 Bot 的 1:1 会话执行；不能为空间管家自身）。',
            },
            prompt: { type: 'string', description: '要发送的指令正文（必填）。' },
            mentions: {
              type: 'array',
              items: { type: 'string' },
              description: '可选：在目标会话中额外点名执行的本空间非管家 Bot ID 或名称。',
            },
            resetContext: {
              type: 'boolean',
              description:
                '可选：是否在派发新指令前先清空目标 Bot/会话的已有上下文（默认 false，切忌无脑设为 true）。请先根据快照的「最近」话题判断相关性（拿不准先用 `space_read_session` 查看最近消息）；仅在确认新任务与已有上下文明显无关、或上下文已较满（≥ 40% / ≥ 400k）且不依赖旧历史时才设为 true，相关追改必须保持 false。聊天记录会保留并插入分隔线，旧 runtime 上下文将被不可恢复地清除。运行中不可重置。',
            },
            autoSummarize: {
              type: 'boolean',
              description: '可选：同轮派发的会话全部完成后是否自动唤醒管家验收处理，默认 true。',
            },
          },
          required: ['prompt'],
        },
        sideEffect: 'write',
        concurrencySafe: false,
      },
      async (raw) => {
        const input = asRecord(raw);
        return okJson(
          await sendToWorkspaceSession(ctx, {
            workspaceId,
            currentSessionId,
            currentRunId,
            parentPermissionMode,
            delegationDepth,
            delegationChainId,
            targetSessionId: asString(input.sessionId),
            bot: asString(input.bot),
            prompt: asString(input.prompt) ?? '',
            mentions: asStringArray(input.mentions),
            resetContext: asBoolean(input.resetContext),
            autoSummarize: asBoolean(input.autoSummarize),
          }),
        );
      },
    ),
    makeSpaceTool(
      {
        name: 'space_cancel_session',
        title: '取消运行中的会话',
        description:
          '停止本空间指定会话（子会话、普通会话或其他 Bot 会话）当前正在运行或排队的任务，保留全部聊天记录与上下文（不能取消当前会话或空间管家自身）。',
        inputSchema: {
          type: 'object',
          properties: {
            sessionId: { type: 'string', description: '目标会话 ID（必填）。' },
          },
          required: ['sessionId'],
        },
        sideEffect: 'write',
        concurrencySafe: false,
      },
      (raw) => {
        const input = asRecord(raw);
        return okJson(
          cancelWorkspaceSession(ctx, workspaceId, currentSessionId, asString(input.sessionId) ?? ''),
        );
      },
    ),
  ];
}

export function createSpaceWriteTools(
  ctx: AppContext,
  workspaceId: string,
  currentSessionId: string,
  currentRunId: string,
  options: SpaceDelegationToolOptions = {},
): ToolImplementation[] {
  return [
    ...createSpaceOrchestrationTools(ctx, workspaceId, currentSessionId, currentRunId, options),

    // ── C. Space Content & Resource Writes (auto-allowed in auto mode) ──────
    makeSpaceTool(
      {
        name: 'space_write_instructions',
        title: '更新空间介绍',
        description:
          '更新当前工作区的空间介绍（自动同步写入 CLAUDE.md 与 AGENTS.md，或在内置/托管空间下写入 WORKSPACE.md）。',
        inputSchema: {
          type: 'object',
          properties: {
            content: { type: 'string', description: '完整的 Markdown 内容（必填）。' },
          },
          required: ['content'],
        },
        sideEffect: 'write',
        concurrencySafe: false,
      },
      (raw) => {
        const input = asRecord(raw);
        return okJson(writeWorkspaceInstructionsDoc(ctx, workspaceId, asString(input.content) ?? ''));
      },
    ),
    makeSpaceTool(
      {
        name: 'space_write_doc',
        title: '写入知识文档',
        description:
          '在当前工作区知识库中新建或更新一篇文档（如规范 convention、技术文档 tech_doc、决策 adr、笔记 note、契约 contract、手册 runbook 等）。',
        inputSchema: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '可选：提供时更新对应知识文档；省略时新建文档。' },
            title: { type: 'string', description: '文档标题（新建时必填）。' },
            kind: {
              type: 'string',
              enum: [...WRITABLE_DOC_KINDS],
              description: '文档类型，默认 note。',
            },
            summary: { type: 'string', description: '可选：一句话摘要。' },
            tags: { type: 'array', items: { type: 'string' }, description: '可选：标签列表。' },
            folder: { type: 'string', description: '可选：自定义子目录。' },
            body: { type: 'string', description: '文档 Markdown 正文（必填）。' },
          },
          required: ['body'],
        },
        sideEffect: 'write',
        concurrencySafe: false,
      },
      (raw) => {
        const input = asRecord(raw);
        const kind = optionalEnum('kind', input.kind, WRITABLE_DOC_KINDS) as DocumentKind | undefined;
        return okJson(
          writeWorkspaceKnowledgeDoc(ctx, workspaceId, {
            id: asString(input.id),
            title: asString(input.title),
            kind,
            summary: asString(input.summary),
            tags: asStringArray(input.tags),
            folder: asString(input.folder),
            body: asString(input.body) ?? '',
          }),
        );
      },
    ),
    makeSpaceTool(
      {
        name: 'space_create_bot',
        title: '创建空间 Bot',
        description: '在当前工作区创建一个新的 Bot（支持 builtin 或本机已安装的外部 runtime）。',
        inputSchema: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Bot 名称，工作区内唯一（必填）。' },
            summary: { type: 'string', description: '一句话简介（<=40字），显示在名册和 @ 补全中。' },
            runtime: {
              type: 'string',
              description: '运行引擎：builtin（默认）、claude、codex、deepseek、antigravity 等。',
            },
            model: { type: 'string', description: '可选：指定模型 ID。' },
            instructions: { type: 'string', description: 'Bot 的系统人设与职责指令。' },
            cwd: { type: 'string', description: '可选：工作区内的子目录路径。' },
            extraDirs: { type: 'array', items: { type: 'string' }, description: '可选：工作区内的附加目录。' },
            readOnly: { type: 'boolean', description: '是否只读（不改代码），默认 false。' },
            skills: {
              type: 'array',
              items: { type: 'string' },
              description: '可选：限定可用 Skill ID 列表；省略表示全部可用。',
            },
            historyRetentionDays: {
              type: ['integer', 'null'],
              description: '可选：1:1 聊天记录自动清理天数（1-365；传 null 永久保留；省略默认 7 天）。',
            },
          },
          required: ['name'],
        },
        sideEffect: 'write',
        concurrencySafe: false,
      },
      (raw) => {
        const input = asRecord(raw);
        return okJson(
          createWorkspaceBot(ctx, workspaceId, {
            name: asString(input.name) ?? '',
            summary: asString(input.summary),
            runtime: asNullableString(input.runtime),
            model: asNullableString(input.model),
            instructions: asString(input.instructions),
            cwd: asNullableString(input.cwd),
            extraDirs: input.extraDirs === null ? null : asStringArray(input.extraDirs),
            readOnly: asBoolean(input.readOnly),
            skills: input.skills === null ? null : asStringArray(input.skills),
            historyRetentionDays:
              input.historyRetentionDays === undefined
                ? undefined
                : input.historyRetentionDays === null
                  ? null
                  : asNumber(input.historyRetentionDays),
          }),
        );
      },
    ),
    makeSpaceTool(
      {
        name: 'space_update_bot',
        title: '更新空间 Bot',
        description: '修改当前工作区中指定 Bot 的配置（名称、简介、人设、引擎、模型、目录、只读/启停等）。',
        inputSchema: {
          type: 'object',
          properties: {
            bot: { type: 'string', description: '目标 Bot ID 或精确名称（必填）。' },
            name: { type: 'string' },
            summary: { type: 'string' },
            runtime: { type: 'string', description: '切换引擎（空间管家固定为 builtin 不可切换）。' },
            model: { type: ['string', 'null'] },
            instructions: { type: 'string' },
            cwd: { type: ['string', 'null'] },
            extraDirs: { type: ['array', 'null'], items: { type: 'string' } },
            readOnly: { type: 'boolean' },
            skills: { type: ['array', 'null'], items: { type: 'string' } },
            historyRetentionDays: { type: ['integer', 'null'] },
            enabled: { type: 'boolean' },
          },
          required: ['bot'],
        },
        sideEffect: 'write',
        concurrencySafe: false,
      },
      (raw) => {
        const input = asRecord(raw);
        return okJson(
          updateWorkspaceBot(ctx, workspaceId, asString(input.bot) ?? '', {
            name: asString(input.name),
            summary: asString(input.summary),
            runtime: input.runtime === undefined ? undefined : asNullableString(input.runtime),
            model: input.model === undefined ? undefined : asNullableString(input.model),
            instructions: asString(input.instructions),
            cwd: input.cwd === undefined ? undefined : asNullableString(input.cwd),
            extraDirs:
              input.extraDirs === undefined
                ? undefined
                : input.extraDirs === null
                  ? null
                  : asStringArray(input.extraDirs),
            readOnly: asBoolean(input.readOnly),
            skills:
              input.skills === undefined
                ? undefined
                : input.skills === null
                  ? null
                  : asStringArray(input.skills),
            historyRetentionDays:
              input.historyRetentionDays === undefined
                ? undefined
                : input.historyRetentionDays === null
                  ? null
                  : asNumber(input.historyRetentionDays),
            enabled: asBoolean(input.enabled),
          }),
        );
      },
    ),
    makeSpaceTool(
      {
        name: 'space_manage_quick_prompts',
        title: '管理快捷提示',
        description: '为本空间指定 Bot 或会话创建、更新或删除快捷提示词。',
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['create', 'update', 'delete'] },
            id: { type: 'string', description: 'update / delete 时必填：快捷提示 ID。' },
            scopeType: { type: 'string', enum: ['agent', 'session'], description: 'create 时必填。' },
            scopeId: { type: 'string', description: 'create 时必填：Bot ID/名称 或 会话 ID。' },
            label: { type: 'string', description: '按钮短标签（<=40字）。' },
            content: { type: 'string', description: '点击后发送的提示词正文。' },
          },
          required: ['action'],
        },
        sideEffect: 'write',
        concurrencySafe: false,
      },
      (raw) => {
        const input = asRecord(raw);
        const action = requireEnum('action', input.action, ['create', 'update', 'delete'] as const);
        const scopeType = optionalEnum('scopeType', input.scopeType, ['agent', 'session'] as const);
        return okJson(
          manageWorkspaceQuickPrompts(ctx, workspaceId, {
            action,
            id: asString(input.id),
            scopeType,
            scopeId: asString(input.scopeId),
            label: asString(input.label),
            content: asString(input.content),
          }),
        );
      },
    ),

    // ── D. High-Risk / Destructive Operations (always approval-gated) ───────
    makeSpaceTool(
      {
        name: 'space_delete_bot',
        title: '删除空间 Bot',
        description: '永久删除当前工作区的指定普通 Bot（不可删除空间管家，需用户审批）。',
        inputSchema: {
          type: 'object',
          properties: {
            bot: { type: 'string', description: '目标 Bot ID 或精确名称（必填）。' },
          },
          required: ['bot'],
        },
        sideEffect: 'write',
        concurrencySafe: false,
      },
      async (raw) => {
        const input = asRecord(raw);
        return okJson(await deleteWorkspaceBot(ctx, workspaceId, asString(input.bot) ?? ''));
      },
    ),
    makeSpaceTool(
      {
        name: 'space_delete_doc',
        title: '删除知识文档',
        description: '永久删除当前工作区知识库中的一篇文档（需用户审批）。',
        inputSchema: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '知识文档 ID（必填）。' },
          },
          required: ['id'],
        },
        sideEffect: 'write',
        concurrencySafe: false,
      },
      (raw) => {
        const input = asRecord(raw);
        return okJson(deleteWorkspaceKnowledgeDoc(ctx, workspaceId, asString(input.id) ?? ''));
      },
    ),
    makeSpaceTool(
      {
        name: 'space_delete_skill',
        title: '删除工作区技能',
        description: '永久删除当前工作区的一个工作区级 Skill（需用户审批）。',
        inputSchema: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '工作区 Skill ID（必填）。' },
          },
          required: ['id'],
        },
        sideEffect: 'write',
        concurrencySafe: false,
      },
      (raw) => {
        const input = asRecord(raw);
        return okJson(deleteWorkspaceSkill(ctx, workspaceId, asString(input.id) ?? ''));
      },
    ),
    makeSpaceTool(
      {
        name: 'space_delete_session',
        title: '删除空间会话',
        description:
          '永久删除当前工作区指定会话，并同步不可恢复地删除其底层 runtime 会话记录（需用户审批；不能删当前对话会话）。',
        inputSchema: {
          type: 'object',
          properties: {
            sessionId: { type: 'string', description: '目标会话 ID（必填）。' },
          },
          required: ['sessionId'],
        },
        sideEffect: 'write',
        concurrencySafe: false,
      },
      async (raw) => {
        const input = asRecord(raw);
        return okJson(
          await deleteWorkspaceSession(ctx, workspaceId, currentSessionId, asString(input.sessionId) ?? ''),
        );
      },
    ),
    makeSpaceTool(
      {
        name: 'space_update_workspace_settings',
        title: '更新空间设置',
        description:
          '修改当前工作区基础设置（名称、默认引擎、默认权限模式、附加目录 dirs 与快捷目录，需用户审批）。',
        inputSchema: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '新工作区名称。' },
            defaultRuntime: { type: ['string', 'null'], description: '默认运行引擎，null 清空。' },
            defaultPermissionMode: {
              type: ['string', 'null'],
              enum: ['readOnly', 'auto', 'bypass', null],
              description: '默认权限模式，null 跟随全局。',
            },
            addDirs: { type: 'array', items: { type: 'string' }, description: '要附加的本机绝对目录路径。' },
            removeDirs: { type: 'array', items: { type: 'string' }, description: '要移除的附加目录路径。' },
            addShortcuts: { type: 'array', items: { type: 'string' }, description: '要添加的快捷目录路径。' },
            removeShortcuts: { type: 'array', items: { type: 'string' }, description: '要移除的快捷目录路径。' },
          },
        },
        sideEffect: 'write',
        concurrencySafe: false,
      },
      (raw) => {
        const input = asRecord(raw);
        return okJson(
          updateWorkspaceSettings(ctx, workspaceId, {
            name: asString(input.name),
            defaultRuntime:
              input.defaultRuntime === undefined ? undefined : asNullableString(input.defaultRuntime),
            defaultPermissionMode:
              input.defaultPermissionMode === undefined
                ? undefined
                : asNullableString(input.defaultPermissionMode),
            addDirs: asStringArray(input.addDirs),
            removeDirs: asStringArray(input.removeDirs),
            addShortcuts: asStringArray(input.addShortcuts),
            removeShortcuts: asStringArray(input.removeShortcuts),
          }),
        );
      },
    ),
    makeSpaceTool(
      {
        name: 'space_apply_template',
        title: '套用空间模版',
        description: '为当前工作区套用或切换可复用空间模版（会自动生成预设 Bot 与模版文档，需用户审批）。',
        inputSchema: {
          type: 'object',
          properties: {
            templateKey: { type: 'string', description: '可复用模版 key（如 fullstack，必填）。' },
            overwriteDocs: { type: 'boolean', description: '是否覆盖已改动的模版文档，默认 false。' },
            restoreMissingBots: { type: 'boolean', description: '是否恢复曾被删除的预设 Bot，默认 false。' },
          },
          required: ['templateKey'],
        },
        sideEffect: 'write',
        concurrencySafe: false,
      },
      (raw) => {
        const input = asRecord(raw);
        return okJson(
          applyWorkspaceSpaceTemplate(ctx, workspaceId, asString(input.templateKey) ?? '', {
            overwriteDocs: asBoolean(input.overwriteDocs),
            restoreMissingBots: asBoolean(input.restoreMissingBots),
          }),
        );
      },
    ),
  ];
}
