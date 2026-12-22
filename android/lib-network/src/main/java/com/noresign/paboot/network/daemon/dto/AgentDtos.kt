package com.noresign.paboot.network.daemon.dto

import kotlinx.serialization.Serializable

/** paboot daemon wire 模型——agent（后端插件化 runtime）。与 `daemon/src/types/api.ts` 对齐。 */

/**
 * `GET /api/agents` 的一项（后端插件化 runtime）。
 *
 * [available] 是 daemon 探测 `--version` 的结果。默认 `true` 是刻意的：旧 daemon 不发这个
 * 字段，缺省成「不可用」会把所有 Agent 都置灰。
 */
@Serializable
data class AgentDto(
    val id: String,
    val name: String = "",
    val bin: String = "",
    val available: Boolean = true,
)

@Serializable
data class AgentsResponse(
    val agents: List<AgentDto> = emptyList(),
)

@Serializable
data class ModelParameterValueDto(
    val id: String,
    val label: String = "",
)

/** 模型自带的可调参数（如 reasoningEffort）；客户端按描述符动态渲染。 */
@Serializable
data class ModelParameterDto(
    val id: String,
    val label: String = "",
    val values: List<ModelParameterValueDto> = emptyList(),
    val defaultId: String? = null,
)

/** `GET /api/agents/:id/models` 的一项。 */
@Serializable
data class ModelOptionDto(
    val id: String,
    val label: String = "",
    /** 上游 Provider 显示名称（多 Provider 时用于分组区分）。 */
    val providerLabel: String? = null,
    val parameters: List<ModelParameterDto> = emptyList(),
    /** False when the model cannot accept image input. */
    val supportsImages: Boolean? = null,
    val isDefault: Boolean = false,
)

@Serializable
data class AgentModelsResponse(
    val models: List<ModelOptionDto> = emptyList(),
)

/** 订阅套餐里一个计量窗口（5 小时 / 每周 / 限定模型的每周…）。 */
@Serializable
data class QuotaWindowDto(
    val id: String,
    /** 可直接渲染的标签：`5 小时`、`每周`、`每周 · Sonnet`。 */
    val label: String = "",
    /** 该窗口已用掉的百分比，0–100。 */
    val utilization: Double = 0.0,
    /** 窗口重置时间（epoch ms）；runtime 不提供时为 null。 */
    val resetsAt: Long? = null,
    val windowMins: Long? = null,
)

/**
 * `GET /api/agents/:id/quota` —— 订阅套餐还剩多少。
 *
 * 只有 `billing == "subscription"` 才值得展示：自己填 API key 的 runtime（DeepSeek
 * Harness、内置 runtime）按 token 计费，没有滚动窗口。
 */
@Serializable
data class RuntimeQuotaDto(
    val runtime: String = "",
    /** subscription / api_key / none / unknown。 */
    val billing: String = "unknown",
    val supported: Boolean = false,
    val reason: String? = null,
    val planType: String? = null,
    val windows: List<QuotaWindowDto> = emptyList(),
    val fetchedAt: Long? = null,
    val error: String? = null,
)

@Serializable
data class RuntimeQuotaResponse(
    val quota: RuntimeQuotaDto = RuntimeQuotaDto(),
)

// ── 会话里的 agent（一份可复用的助手定义）──────────────────────────
//
// 与上面的 [AgentDto] 区分：那个是「后端插件的 runtime」（claude / codex），
// 这个是「房间里干活的那个助手」——有名字、简介、自己的目录与权限上限。
// 一个 runtime 可以承载多个 AgentProfile。

/**
 * `GET /api/workspaces/:id/agents` 的一项。
 *
 * 刻意不含机制字段（`readOnly` / `permissionCeiling` / `skills`）：那是创建者的视角，
 * `@` 候选和普通成员不需要看到。详情走 [AgentProfileDetailDto]。
 */
@Serializable
data class AgentProfileDto(
    val id: String,
    val name: String,
    /** 为空时 daemon 已回退到 `name`，客户端可放心直接渲染。 */
    val summary: String = "",
    val avatar: String? = null,
    /** builtin | runtime | peer */
    val kind: String = "builtin",
    /** 实际执行用哪个 backend：builtin / claude / codex / deepseek / peer。 */
    val backend: String = "builtin",
    /** 外部 CLI：群聊里只允许显式 @。 */
    val heavy: Boolean = false,
    val enabled: Boolean = true,
    /** 背后那个东西现在能不能跑（CLI 装了 / key 有 / 对端在线）。 */
    val online: Boolean = true,
    /** enabled ∧ online —— 唯一能真正被 @ 起任务的状态。 */
    val available: Boolean = true,
    /** 只读助手不占房间的写槽；旧 daemon 缺省为 false（按可写处理）。 */
    val readOnly: Boolean = false,
    /** 1:1 Bot 聊天记录自动清理天数；null = 永久保留。 */
    val historyRetentionDays: Int? = null,
    /** 模版预设 Bot 标识；用户自建 Bot 为 null。 */
    val templateBotKey: String? = null,
    /** 内置系统角色（如 space_manager = 空间管家）；普通 Bot 为 null。 */
    val systemRole: String? = null,
    /** 会话隐式主答（名字为「默认」）：进名册，但不作为 @ 候选。 */
    val isImplicit: Boolean = false,
)

@Serializable
data class AgentProfilesResponse(
    val agents: List<AgentProfileDto> = emptyList(),
)

/** `GET /api/agents/:id` —— 创建者视角，含机制字段。 */
@Serializable
data class AgentProfileDetailDto(
    val id: String,
    val name: String,
    val summary: String = "",
    val avatar: String? = null,
    val kind: String = "builtin",
    val backend: String = "builtin",
    val heavy: Boolean = false,
    val enabled: Boolean = true,
    val online: Boolean = true,
    val available: Boolean = true,
    val workspaceId: String = "",
    val instructions: String = "",
    val model: String? = null,
    val modelParameters: Map<String, String>? = null,
    /** workspace 内的执行目录；null = 主目录。 */
    val cwd: String? = null,
    /** 附加可操作目录，每项都在 workspace 内。 */
    val extraDirs: List<String> = emptyList(),
    val readOnly: Boolean = false,
    /** readOnly | auto | bypass —— 这个 agent 的权限上限。 */
    val permissionCeiling: String = "auto",
    val skills: List<String>? = null,
    /** 1:1 Bot 聊天记录自动清理天数；null = 永久保留。 */
    val historyRetentionDays: Int? = null,
    /** 模版预设 Bot 标识；用户自建 Bot 为 null。 */
    val templateBotKey: String? = null,
    /** 内置系统角色（如 space_manager = 空间管家）；普通 Bot 为 null。 */
    val systemRole: String? = null,
    val version: Int = 1,
    val isImplicit: Boolean = false,
    val createdAt: Long = 0,
    val updatedAt: Long = 0,
)

@Serializable
data class AgentProfileDetailResponse(
    val agent: AgentProfileDetailDto,
    val maxSummaryChars: Int = 40,
)

/** `GET /api/sessions/:id/agents` 的一项：成员身份 + 是否已有对话。 */
@Serializable
data class SessionAgentDto(
    val id: String,
    val name: String,
    val summary: String = "",
    val avatar: String? = null,
    val kind: String = "builtin",
    val backend: String = "builtin",
    val heavy: Boolean = false,
    val enabled: Boolean = true,
    val online: Boolean = true,
    val available: Boolean = true,
    val readOnly: Boolean = false,
    /** leader | member */
    val role: String = "member",
    /** 这个 agent 在本会话是否已有自己的对话（「重置对话」作用的对象）。 */
    val hasContext: Boolean = false,
    /** queued | running；null = 空闲。 */
    val taskStatus: String? = null,
    /** 该状态背后的排队/运行任务 id；用于单独取消。 */
    val taskId: String? = null,
)

/** 房间容量（含 leader）；老 daemon 不发，缺省表示不做上限提示。 */
@Serializable
data class RoomCapacityDto(
    val used: Int = 0,
    val max: Int = 0,
)

@Serializable
data class SessionAgentsResponse(
    val leaderId: String? = null,
    val agents: List<SessionAgentDto> = emptyList(),
    val capacity: RoomCapacityDto? = null,
)

/** 新建 / 编辑 agent 的请求体；字段都可选，daemon 只改传了的。 */
@Serializable
data class AgentProfileRequest(
    val name: String? = null,
    val summary: String? = null,
    val avatar: String? = null,
    val kind: String? = null,
    val runtime: String? = null,
    val instructions: String? = null,
    val model: String? = null,
    val cwd: String? = null,
    val extraDirs: List<String>? = null,
    val readOnly: Boolean? = null,
    val permissionCeiling: String? = null,
    val skills: List<String>? = null,
    val historyRetentionDays: Int? = null,
    val heavy: Boolean? = null,
    val enabled: Boolean? = null,
)
