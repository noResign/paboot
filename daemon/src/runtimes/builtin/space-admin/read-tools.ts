import type { AppContext } from '../../../app/context.js';
import {
  getWorkspaceBotDetail,
  getWorkspaceOverview,
  getWorkspaceSessionStatus,
  listWorkspaceQuickPrompts,
  listWorkspaceSessions,
  readWorkspaceSession,
  searchWorkspaceSessions,
} from '../../../space-admin/index.js';
import type { ToolImplementation } from '../tools/types.js';
import {
  asBoolean,
  asNumber,
  asRecord,
  asString,
  makeSpaceTool,
  okJson,
  okUntrustedHistory,
  optionalEnum,
  requireEnum,
} from './tool-helpers.js';

export function createSpaceReadTools(
  ctx: AppContext,
  workspaceId: string,
  currentSessionId: string,
): ToolImplementation[] {
  return [
    makeSpaceTool(
      {
        name: 'space_list_sessions',
        title: '列出空间会话',
        description:
          '列出当前工作区内的聊天会话（按最近活跃时间倒序），返回会话 ID、标题、成员、消息数、会话概览要点（overview）与时间。',
        inputSchema: {
          type: 'object',
          properties: {
            agentId: {
              type: 'string',
              description: '可选：按参与的 Bot ID 或名称过滤会话。',
            },
            includeCurrent: {
              type: 'boolean',
              description: '可选：是否包含当前正在对话的会话，默认 false。',
            },
            limit: { type: 'integer', description: '返回数量（1-50，默认 20）。' },
            offset: { type: 'integer', description: '分页偏移量（默认 0）。' },
          },
        },
        sideEffect: 'read',
        concurrencySafe: true,
      },
      (raw) => {
        const input = asRecord(raw);
        return okUntrustedHistory(
          listWorkspaceSessions(ctx, workspaceId, {
            currentSessionId,
            includeCurrent: asBoolean(input.includeCurrent),
            agentId: asString(input.agentId),
            limit: asNumber(input.limit),
            offset: asNumber(input.offset),
          }),
        );
      },
    ),
    makeSpaceTool(
      {
        name: 'space_search_sessions',
        title: '搜索空间会话',
        description:
          '按关键词搜索当前工作区的会话标题与消息正文（单次最多扫描工作区最近 5000 条消息，标题与消息总命中不超过 limit）。返回独立的 titleMatches（titleHasMore / nextTitleCursor）与 messageMatches（messageHasMore / nextBeforeId）两套游标：继续翻标题传 nextTitleCursor 的 lastActiveAt/sessionId 作为 titleBeforeLastActiveAt/titleBeforeId，继续翻消息传 nextBeforeId 作为 beforeId；可同时传两套游标。顶层 hasMore 为两者取或，为 true 时至少有一套游标非空。',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '要搜索的关键词（1-200 字符，必填）。' },
            includeCurrent: {
              type: 'boolean',
              description: '可选：是否包含当前会话，默认 false。',
            },
            beforeId: {
              type: 'integer',
              description: '可选：消息续查游标，传入上次返回的 nextBeforeId 以继续检索更早消息。',
            },
            titleBeforeLastActiveAt: {
              type: 'integer',
              description:
                '可选：标题续查游标之一，传入上次返回的 nextTitleCursor.lastActiveAt（需与 titleBeforeId 成对传入）。',
            },
            titleBeforeId: {
              type: 'string',
              description:
                '可选：标题续查游标之一，传入上次返回的 nextTitleCursor.sessionId（需与 titleBeforeLastActiveAt 成对传入）。',
            },
            limit: { type: 'integer', description: '总返回条数上限（1-30，默认 15）。' },
          },
          required: ['query'],
        },
        sideEffect: 'read',
        concurrencySafe: true,
      },
      (raw) => {
        const input = asRecord(raw);
        return okUntrustedHistory(
          searchWorkspaceSessions(ctx, workspaceId, {
            query: asString(input.query) ?? '',
            currentSessionId,
            includeCurrent: asBoolean(input.includeCurrent),
            beforeId: asNumber(input.beforeId),
            titleBeforeLastActiveAt: asNumber(input.titleBeforeLastActiveAt),
            titleBeforeId: asString(input.titleBeforeId),
            limit: asNumber(input.limit),
          }),
        );
      },
    ),
    makeSpaceTool(
      {
        name: 'space_read_session',
        title: '读取会话内容',
        description:
          '分页读取当前工作区指定会话的聊天消息（仅包含用户与 Bot 最终对话文本，不含大段工具原始日志）。',
        inputSchema: {
          type: 'object',
          properties: {
            sessionId: { type: 'string', description: '目标会话 ID（必填）。' },
            order: {
              type: 'string',
              enum: ['asc', 'desc'],
              description: 'desc 取最近消息（默认），asc 从头按时间顺序读。',
            },
            limit: { type: 'integer', description: '返回消息数（1-100，默认 30）。' },
            afterId: { type: 'integer', description: '可选：读取该消息 ID 之后的消息。' },
            beforeId: { type: 'integer', description: '可选：读取该消息 ID 之前的消息。' },
            maxCharsPerMessage: {
              type: 'integer',
              description: '可选：单条消息截断字数上限（200-8000，默认 2000）。',
            },
          },
          required: ['sessionId'],
        },
        sideEffect: 'read',
        concurrencySafe: true,
      },
      (raw) => {
        const input = asRecord(raw);
        const order = optionalEnum('order', input.order, ['asc', 'desc'] as const) ?? 'desc';
        return okUntrustedHistory(
          readWorkspaceSession(ctx, workspaceId, asString(input.sessionId) ?? '', {
            order,
            limit: asNumber(input.limit),
            afterId: asNumber(input.afterId),
            beforeId: asNumber(input.beforeId),
            maxCharsPerMessage: asNumber(input.maxCharsPerMessage),
          }),
        );
      },
    ),
    makeSpaceTool(
      {
        name: 'space_get_session_status',
        title: '查看子会话状态',
        description:
          '查看指定会话或当前会话派发的全部子会话的实时状态（running / waiting_permission / failed / idle）、待审批数、上下文占用（contextTokens / contextWindow / contextUtilization）、会话概览条目（overview）与最新回复摘要，便于决定优先复用还是新建子会话。省略 sessionId 时按 limit/offset 分页返回子会话，返回 total/hasMore/offset/limit。',
        inputSchema: {
          type: 'object',
          properties: {
            sessionId: {
              type: 'string',
              description: '可选：指定单个会话 ID；省略时返回当前会话派发的子会话状态。',
            },
            limit: {
              type: 'integer',
              description: '可选：省略 sessionId 时的每页返回条数上限（1-50，默认 20）。',
            },
            offset: {
              type: 'integer',
              description: '可选：省略 sessionId 时的分页偏移量（默认 0）；配合返回的 total/hasMore 翻页。',
            },
          },
        },
        sideEffect: 'read',
        concurrencySafe: true,
      },
      (raw) => {
        const input = asRecord(raw);
        return okUntrustedHistory(
          getWorkspaceSessionStatus(ctx, workspaceId, currentSessionId, {
            sessionId: asString(input.sessionId),
            limit: asNumber(input.limit),
            offset: asNumber(input.offset),
          }),
        );
      },
    ),
    makeSpaceTool(
      {
        name: 'space_get_overview',
        title: '读取空间总览',
        description:
          '读取当前工作区的完整配置总览：基础信息、目录、模版、可用引擎、Bot 列表、知识文档列表、技能列表、定时任务与可套用模版。',
        inputSchema: { type: 'object', properties: {} },
        sideEffect: 'read',
        concurrencySafe: true,
      },
      () => okJson(getWorkspaceOverview(ctx, workspaceId)),
    ),
    makeSpaceTool(
      {
        name: 'space_get_bot',
        title: '读取 Bot 详情',
        description: '读取本空间指定 Bot 的完整配置（包括 instructions、model、cwd、skills、权限等）。',
        inputSchema: {
          type: 'object',
          properties: {
            bot: { type: 'string', description: 'Bot ID 或精确名称（必填）。' },
          },
          required: ['bot'],
        },
        sideEffect: 'read',
        concurrencySafe: true,
      },
      (raw) => {
        const input = asRecord(raw);
        return okJson(getWorkspaceBotDetail(ctx, workspaceId, asString(input.bot) ?? ''));
      },
    ),
    makeSpaceTool(
      {
        name: 'space_list_quick_prompts',
        title: '读取快捷提示',
        description: '列出本空间指定 Bot 或会话的快捷提示词。',
        inputSchema: {
          type: 'object',
          properties: {
            scopeType: { type: 'string', enum: ['agent', 'session'] },
            scopeId: { type: 'string', description: 'Bot ID/名称 或 会话 ID。' },
          },
          required: ['scopeType', 'scopeId'],
        },
        sideEffect: 'read',
        concurrencySafe: true,
      },
      (raw) => {
        const input = asRecord(raw);
        const scopeType = requireEnum('scopeType', input.scopeType, ['agent', 'session'] as const);
        return okJson(
          listWorkspaceQuickPrompts(ctx, workspaceId, scopeType, asString(input.scopeId) ?? ''),
        );
      },
    ),
  ];
}
