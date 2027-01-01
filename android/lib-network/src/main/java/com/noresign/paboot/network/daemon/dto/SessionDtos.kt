package com.noresign.paboot.network.daemon.dto

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/** paboot daemon wire 模型——paboot 会话与 run。与 `daemon/src/types/api.ts` 对齐。 */

/** `GET /api/sessions` / `GET /api/sessions/:id` 的会话对象。 */
@Serializable
data class SessionDto(
    val id: String,
    val runtime: String = "",
    val workspaceId: String? = null,
    val permissionMode: String = "auto",
    /** 建会话时选择的模型；`null` 表示沿用电脑端 Agent 默认配置。 */
    val model: String? = null,
    /** 模型参数（如 `reasoningEffort`）；`null` = 全部用默认。 */
    val modelParameters: Map<String, String>? = null,
    val cwd: String = "",
    val title: String? = null,
    val createdAt: Long = 0,
    val lastActiveAt: Long = 0,
    val running: Boolean = false,
    /** 兼容旧客户端的第一个 active run。 */
    val runningRunId: String? = null,
    /** 房间可能同时有多个 active run；旧 daemon 不发则为空。 */
    val runningRunIds: List<String> = emptyList(),
    /** 绑定在该会话上的定时任务数量（旧 daemon 不发则为 0）。 */
    val scheduledTaskCount: Int = 0,
    /** 当前等待用户处理的工具审批数量（旧 daemon 不发则为 0）。 */
    val waitingPermissionCount: Int = 0,
    /** `task_config` 表示每 workspace 复用的 AI 任务配置会话。 */
    val purpose: String? = null,
    /** 非空表示锁定为 1:1 直接 Bot 对话。 */
    val directAgentId: String? = null,
    /** `directAgentId` 对应的 Bot 显示名。 */
    val directAgentName: String? = null,
    /** 绑定到方案的实现会话；普通会话为 null。 */
    val planId: String? = null,
    /** 派发该子会话的父会话 ID（如空间管家会话）；普通会话为 null。 */
    val parentSessionId: String? = null,
    /** normal | no_injection | off（旧 daemon 可能缺省） */
    val memoryMode: String? = null,
)

@Serializable
data class SessionsResponse(
    val sessions: List<SessionDto> = emptyList(),
)

@Serializable
data class SessionDetailResponse(
    val session: SessionDto,
    val roomSeq: Long? = null,
    val messages: List<MessageDto> = emptyList(),
    val runs: List<RunDto> = emptyList(),
    /** 旧 daemon 不发时为 null（按已全部加载处理）。 */
    val hasMore: Boolean? = null,
    /** 向上翻页的 `committed_seq` 游标。 */
    val nextBeforeSeq: Long? = null,
)

/** `GET /api/sessions/:id/messages?beforeSeq=&limit=` 历史消息分页响应。 */
@Serializable
data class SessionMessagesPageResponse(
    val messages: List<MessageDto> = emptyList(),
    val runs: List<RunDto> = emptyList(),
    val hasMore: Boolean = false,
    val nextBeforeSeq: Long? = null,
)

/** 消息（`GET /api/sessions/:id` 返回，后端字段为 snake_case）。 */
@Serializable
data class MessageDto(
    val id: Long = 0,
    @SerialName("session_id") val sessionId: String = "",
    val role: String = "",
    val content: String = "",
    @SerialName("created_at") val createdAt: Long = 0,
    /** 谁说的；null = 用户消息或老 daemon 的数据。 */
    @SerialName("agent_id") val agentId: String? = null,
    /** 所属 turn；老 daemon 为 null。 */
    @SerialName("turn_id") val turnId: String? = null,
    /** 所属 agent task；老 daemon 为 null。 */
    @SerialName("task_id") val taskId: String? = null,
    /** 时间线位置（提交时刻），与 `id`（插入顺序）不同。 */
    @SerialName("committed_seq") val committedSeq: Long? = null,
)

@Serializable
data class RunDto(
    val id: String,
    val sessionId: String = "",
    val workspaceId: String? = null,
    val runtime: String = "",
    val model: String? = null,
    val status: String = "",
    val prompt: String = "",
    /** Image attachment ids sent with this run. */
    val attachmentIds: List<String> = emptyList(),
    val startedAt: Long = 0,
    val endedAt: Long? = null,
    val exitCode: Long? = null,
    val error: String? = null,
    /** 定时任务触发时带上任务 id。 */
    val taskId: String? = null,
    /** `user` | `scheduled` | `run_now` */
    val trigger: String? = null,
    val permissionMode: String? = null,
    /** 产生这次 run 的 agent；老 daemon 没有这个字段。 */
    val agentId: String? = null,
    /** 群聊任务所属的 turn；同一 turn 的多个 run 共享一条用户消息。 */
    val turnId: String? = null,
    /** 回答在房间时间线上的提交位置；未完成/无可见文本时为 null。 */
    val answerCommittedSeq: Long? = null,
    /** 命令任务的聚合输出（尾部截断）。 */
    val output: String? = null,
)

/** `PATCH /api/sessions/:id/model`；`null` 表示回到默认。 */
@Serializable
data class UpdateSessionModelRequest(
    // 不设默认值：kotlinx.serialization 会省略等于默认值的字段，
    // 那样 `{"model":null}` 会变成 `{}`，daemon 无法区分「清空」和「没传」。
    val model: String?,
    val modelParameters: Map<String, String>?,
)

@Serializable
data class SessionResponse(
    val ok: Boolean = true,
    val session: SessionDto,
)

/** `GET /api/runs`（当前运行中的 run 列表）。 */
@Serializable
data class RunsResponse(
    val runs: List<RunDto> = emptyList(),
)

/**
 * `GET /api/sessions/:id/events` 的会话级提示流。
 *
 * 与 run 事件流不同：不带 `{runId, seq}` 信封、不落库；重连以 `state` 快照为准。
 */
@Serializable
sealed class SessionEventDto {

    @Serializable
    @SerialName("state")
    data class State(val session: SessionDto) : SessionEventDto()

    @Serializable
    @SerialName("run_started")
    data class RunStarted(val sessionId: String, val run: SessionRunBriefDto) : SessionEventDto()

    @Serializable
    @SerialName("run_finished")
    data class RunFinished(val sessionId: String, val run: SessionRunBriefDto) : SessionEventDto()

    @Serializable
    @SerialName("session_updated")
    data class SessionUpdated(val sessionId: String, val title: String? = null) : SessionEventDto()

    @Serializable
    @SerialName("panel_updated")
    data class PanelUpdated(
        val sessionId: String,
        val panel: PanelSummaryDto,
    ) : SessionEventDto()

    @Serializable
    @SerialName("members_changed")
    data class MembersChanged(val sessionId: String) : SessionEventDto()

    @Serializable
    @SerialName("overview_updated")
    data class OverviewUpdated(
        val sessionId: String,
        val items: List<SessionOverviewItemDto> = emptyList(),
    ) : SessionEventDto()
}

/** 会话概览条目（右上角简洁要点列表）。 */
@Serializable
data class SessionOverviewItemDto(
    val id: String,
    val content: String,
    val source: String = "ai",
    val authorAgentId: String? = null,
    val createdAt: Long = 0,
    val updatedAt: Long = 0,
)

@Serializable
data class SessionOverviewResponse(
    val sessionId: String = "",
    val items: List<SessionOverviewItemDto> = emptyList(),
)

@Serializable
data class CreateSessionOverviewItemRequest(
    val content: String,
)

@Serializable
data class UpdateSessionOverviewItemRequest(
    val content: String,
)

@Serializable
data class SessionOverviewItemMutationResponse(
    val sessionId: String = "",
    val item: SessionOverviewItemDto? = null,
    val items: List<SessionOverviewItemDto> = emptyList(),
)

@Serializable
data class SessionOverviewDeleteResponse(
    val sessionId: String = "",
    val items: List<SessionOverviewItemDto> = emptyList(),
)

@Serializable
data class OrganizeSessionOverviewResponse(
    val turnId: String = "",
    val taskId: String = "",
    val agentId: String = "",
    val agentName: String = "",
)

/** 把默认应答角色移交给房间成员（移动端暂无入口，仅同步类型）。 */
@Serializable
data class SetSessionLeaderRequest(
    val agentId: String,
)

@Serializable
data class SetSessionLeaderResponse(
    val ok: Boolean = true,
    val leaderId: String = "",
)

/** 会话提示流里一条 run 的最小快照。 */
@Serializable
data class SessionRunBriefDto(
    val id: String,
    val prompt: String,
    val attachmentIds: List<String> = emptyList(),
    val startedAt: Long = 0,
    val status: String = "",
    /** 群聊任务所属的 turn；单聊/旧 daemon 为 null。 */
    val turnId: String? = null,
    /** 产生该 run 的 agent；旧 daemon 为 null。 */
    val agentId: String? = null,
    /** 群聊 task id；单聊/旧 daemon 为 null。 */
    val taskId: String? = null,
    /** 任务来源（`leader_default` | `mention` | `summon` | `panel`）。 */
    val taskSource: String? = null,
)

/** `POST /api/sessions`：创建会话，可附带 `prompt` 一次往返直接发起首轮 turn。 */
@Serializable
data class CreateSessionRequest(
    val workspaceId: String? = null,
    val runtime: String? = null,
    val agentId: String? = null,
    val permissionMode: String? = null,
    val model: String? = null,
    val modelParameters: Map<String, String>? = null,
    val title: String? = null,
    val prompt: String? = null,
    val mentions: List<String>? = null,
    val commandId: String? = null,
    val attachmentIds: List<String>? = null,
)

@Serializable
data class CreateSessionResponse(
    val session: SessionDto,
    val turn: TurnDispatchDto? = null,
)

/** `POST /api/sessions/:id/turns`：在房间/会话内发起一轮问答。 */
@Serializable
data class CreateTurnRequest(
    val prompt: String,
    val mentions: List<String>? = null,
    val parseMentions: Boolean? = null,
    val commandId: String? = null,
    val attachmentIds: List<String>? = null,
)
