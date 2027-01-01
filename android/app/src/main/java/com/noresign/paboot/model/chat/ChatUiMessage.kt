package com.noresign.paboot.model.chat

import java.util.UUID

/** 聊天页里一条可渲染的消息（用户 / 助手 / 分割线）。 */
sealed interface ChatUiMessage {
    /** 列表渲染用稳定唯一标识，避免头部翻页插入时索引位移导致 Compose 重建已有项状态。 */
    val id: String

    /** [at] is the send time (epoch ms); 0 when an old history has none. */
    data class User(
        val text: String,
        val at: Long = 0,
        val attachmentIds: List<String> = emptyList(),
        val turnId: String? = null,
        val runId: String? = null,
        val commandId: String? = null,
        val serverMessageId: Long? = null,
        override val id: String = serverMessageId?.let { "server-u-$it" } ?: "u-${UUID.randomUUID()}",
    ) : ChatUiMessage

    data class Assistant(
        val blocks: List<ContentBlock> = emptyList(),
        val usage: UsageInfo? = null,
        val error: String? = null,
        val done: Boolean = false,
        val runId: String? = null,
        /**
         * 谁说的。`null` = 未知（老 daemon 的历史消息，或单聊里唯一的那个）。
         *
         * 群聊里同一个会话有多个助手，时间线靠它区分发言人 —— 不分栏、不分标签页
         * （时间线是唯一事实，切开会打断因果）。
         */
        val agentId: String? = null,
        /** 显示用的名字；由会话成员列表解析，避免每条消息各带一份。 */
        val agentName: String? = null,
        /** 本轮 run 产出的任务步骤清单（来自 TodoWrite / plan 更新）。 */
        val todos: List<TodoItem> = emptyList(),
        override val id: String = runId?.let { "a-$it" } ?: "a-${UUID.randomUUID()}",
    ) : ChatUiMessage

    /** 会话内系统分割线（例如「上下文已清空」）。 */
    data class Divider(
        val text: String,
        override val id: String = "sys-${UUID.randomUUID()}",
    ) : ChatUiMessage
}
