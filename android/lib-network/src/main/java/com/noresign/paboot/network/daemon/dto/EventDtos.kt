package com.noresign.paboot.network.daemon.dto

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

/** paboot daemon wire 模型——归一化事件流与相关请求。与 `daemon/src/types/api.ts` 对齐。 */

/** `AskUserQuestion` 工具的一个选项。 */
@Serializable
data class QuestionOptionDto(
    val label: String,
    val description: String? = null,
)

/** `AskUserQuestion` 工具里的单个问题。 */
@Serializable
data class QuestionDto(
    /** 阻塞式回答用它做 key（Codex 自带；builtin 由 daemon 生成）。 */
    val id: String? = null,
    val question: String,
    val header: String? = null,
    val multiSelect: Boolean = false,
    val options: List<QuestionOptionDto> = emptyList(),
)

/**
 * 后端归一化事件流（runtime 无关）。SSE 的 `data` 里是 `{runId, seq, event}`，
 * `event` 就是本 sealed class，以 `type` 字段作为多态判别。
 */
@Serializable
sealed class NormalizedEvent {

    @Serializable
    @SerialName("status")
    data class Status(
        val label: String,
        val model: String? = null,
        val sessionId: String? = null,
        val runtime: String? = null,
        val ttftMs: Long? = null,
        val terminal: Boolean? = null,
    ) : NormalizedEvent()

    @Serializable
    @SerialName("text_delta")
    data class TextDelta(val delta: String) : NormalizedEvent()

    @Serializable
    @SerialName("thinking_delta")
    data class ThinkingDelta(val delta: String) : NormalizedEvent()

    @Serializable
    @SerialName("thinking_start")
    object ThinkingStart : NormalizedEvent()

    @Serializable
    @SerialName("tool_use")
    data class ToolUse(val id: String, val name: String, val input: JsonElement? = null) : NormalizedEvent()

    @Serializable
    @SerialName("tool_result")
    data class ToolResult(
        val toolUseId: String? = null,
        val content: String = "",
        val isError: Boolean? = null,
        /** daemon 补发的中断结果：run 结束时该工具还没返回（取消 / 崩溃 / 空闲超时）。 */
        val interrupted: Boolean? = null,
    ) : NormalizedEvent()

    @Serializable
    @SerialName("usage")
    data class Usage(
        val usage: JsonElement? = null,
        val costUsd: Double? = null,
        val durationMs: Double? = null,
        val stopReason: String? = null,
        val isError: Boolean? = null,
        /** 上下文窗口当前占用量（token）；缺省 = 本帧不含此信息，保留上一个已知值。 */
        val contextTokens: Long? = null,
        /** 窗口总容量；null = 占用已知但容量未知（Claude 不报窗口）。 */
        val contextWindow: Long? = null,
    ) : NormalizedEvent()

    @Serializable
    @SerialName("turn_end")
    data class TurnEnd(val stopReason: String) : NormalizedEvent()

    /** Builtin 自动压缩了更早的历史；只用于展示一条系统提示，不产生聊天消息。 */
    @Serializable
    @SerialName("context_compacted")
    data class ContextCompacted(
        val beforeTokens: Long = 0,
        val afterTokens: Long = 0,
    ) : NormalizedEvent()

    @Serializable
    @SerialName("error")
    data class Error(val code: String? = null, val message: String, val terminal: Boolean? = null) : NormalizedEvent()

    @Serializable
    @SerialName("permission_request")
    data class PermissionRequest(
        val permissionId: String,
        val toolName: String,
        val toolInput: JsonElement? = null,
        val status: String? = null,
    ) : NormalizedEvent()

    @Serializable
    @SerialName("question")
    data class Question(
        val toolUseId: String,
        val questions: List<QuestionDto> = emptyList(),
        /** builtin 阻塞式提问：答案通过权限决策端点回传，而不是发新消息。 */
        val permissionId: String? = null,
        /** 重放时携带：allowed | denied | timed_out，非空表示这个问题已结算。 */
        val answerStatus: String? = null,
        /** 重放时携带：用户选的选项，按 `QuestionDto.id` 归键。缺省 = 老 daemon。 */
        val answers: Map<String, List<String>>? = null,
        /** 重放时携带：用户手打的答案（选了「其他」）。 */
        val answerText: String? = null,
    ) : NormalizedEvent()

    /** 房间流专属：daemon 落库的用户消息，用于跨端同步和乐观气泡对账。 */
    @Serializable
    @SerialName("user_message")
    data class UserMessage(
        val messageId: Long = 0,
        val turnId: String? = null,
        val runId: String? = null,
        val commandId: String? = null,
        val text: String = "",
        val attachmentIds: List<String> = emptyList(),
        val createdAt: Long = 0,
    ) : NormalizedEvent()
}

/** 一帧 SSE 事件：`{runId, seq, event}`；房间流还会带 `roomSeq` / `taskId` / `agentId`。 */
@Serializable
data class SseFrame(
    val runId: String,
    val seq: Long,
    val event: NormalizedEvent,
    val roomSeq: Long? = null,
    val taskId: String? = null,
    val agentId: String? = null,
)

/** `GET /api/runs/:id/events` 回放响应。 */
@Serializable
data class EventsResponse(
    val runId: String,
    val events: List<SseFrame> = emptyList(),
)

/** `POST /api/runs/events/batch` 批量回放请求。 */
@Serializable
data class BatchRunEventsRequest(
    val runIds: List<String>,
)

/** `POST /api/runs/events/batch` 批量回放响应。 */
@Serializable
data class BatchRunEventsResponse(
    val eventsByRunId: Map<String, List<SseFrame>> = emptyMap(),
)

/** `POST /api/permissions/:id/decision` 请求体。 */
@Serializable
data class PermissionDecisionRequest(
    val decision: String,
    val reason: String? = null,
    /**
     * UserInput 的结构化答案。daemon 会把它回填给工具/RPC，并把扁平化后的
     * `answers` 写回 `question` 事件（重放时卡片据此显示当时选了什么）。
     */
    val response: JsonElement? = null,
)
