package com.noresign.paboot.model.chat

import com.noresign.paboot.network.daemon.dto.NormalizedEvent
import com.noresign.paboot.network.daemon.dto.SessionRunBriefDto
import com.noresign.paboot.network.daemon.dto.SseFrame
import com.noresign.paboot.network.daemon.dto.TurnDroppedAgentDto
import com.noresign.paboot.util.formatTokens
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * 聊天消息与流式事件的纯逻辑归约器（无协程、无 Android 依赖）。
 *
 * 从 `ChatViewModel` 拆出，使流式合帧、思考卡收口、工具中断标记、多端用户消息对账、
 * `@Bot` 提取等易出回归的边界可直接做纯 JVM 单测。
 */
object ChatMessageReducer {

    /** 从单个 run 的持久化事件回放产出的助手消息及附带会话态（待办 / 上下文占用）。 */
    data class BuiltAssistant(
        val message: ChatUiMessage.Assistant,
        val latestTodos: List<TodoItem>? = null,
        val latestContextUsage: ContextUsage? = null,
    )

    /** 一次批量文本增量合帧的输入项。 */
    data class TextDeltaChunk(
        val runId: String,
        val agentId: String?,
        val delta: String,
    )

    fun isTerminal(e: NormalizedEvent): Boolean = when (e) {
        is NormalizedEvent.Status -> e.terminal == true
        is NormalizedEvent.Error -> e.terminal == true
        else -> false
    }

    /**
     * 会话级上下文占用：只认带 `contextTokens` 的帧。
     * 字段缺省表示「本帧不含此信息」，返回 null 由调用方保留上一个已知值。
     */
    fun extractContextUsage(e: NormalizedEvent): ContextUsage? {
        if (e !is NormalizedEvent.Usage) return null
        val tokens = e.contextTokens ?: return null
        return ContextUsage(tokens = tokens, window = e.contextWindow)
    }

    fun buildAssistantFromEvents(
        events: List<SseFrame>,
        finalize: Boolean = true,
    ): BuiltAssistant {
        var assistant = ChatUiMessage.Assistant()
        var latestTodos: List<TodoItem>? = null
        var latestContextUsage: ContextUsage? = null
        for (frame in events) {
            val e = frame.event
            if (e is NormalizedEvent.PermissionRequest) continue // 审批请求是瞬态，不进历史
            if (e is NormalizedEvent.UserMessage) continue
            if (e is NormalizedEvent.ToolUse && e.name == "TodoWrite") {
                val parsed = parseTodos(e.input)
                latestTodos = parsed
                assistant = assistant.copy(todos = parsed)
                continue
            }
            extractContextUsage(e)?.let { latestContextUsage = it }
            assistant = updateAssistant(assistant, e)
        }
        val finalMessage = if (finalize) finalizeAssistant(assistant) else assistant
        return BuiltAssistant(
            message = finalMessage,
            latestTodos = latestTodos,
            latestContextUsage = latestContextUsage,
        )
    }

    fun updateAssistant(a: ChatUiMessage.Assistant, e: NormalizedEvent): ChatUiMessage.Assistant = when (e) {
        is NormalizedEvent.Status -> if (e.terminal == true) finalizeAssistant(a) else a
        is NormalizedEvent.TextDelta -> a.copy(blocks = appendText(endThinking(a.blocks), e.delta))
        // 思考正文不再下发（旧 daemon 仍可能发 delta）：保留卡片，不存文本。
        is NormalizedEvent.ThinkingDelta -> a.copy(blocks = keepThinking(a.blocks))
        is NormalizedEvent.ThinkingStart -> a.copy(
            blocks = endThinking(a.blocks) + ContentBlock.Thinking(active = true),
        )
        is NormalizedEvent.ToolUse -> if (e.name == "TodoWrite") {
            a.copy(todos = parseTodos(e.input))
        } else {
            a.copy(
                blocks = endThinking(a.blocks) +
                    ContentBlock.ToolUse(id = e.id, name = e.name, input = e.input, running = true),
            )
        }
        is NormalizedEvent.ToolResult -> a.copy(
            blocks = endThinking(a.blocks).map { b ->
                if (b is ContentBlock.ToolUse && b.id == e.toolUseId) {
                    b.copy(
                        result = e.content,
                        isError = e.isError == true,
                        interrupted = e.interrupted == true,
                        running = false,
                    )
                } else {
                    b
                }
            },
        )
        // 用量帧出现在一次模型回合的边界，即思考块已经结束。
        is NormalizedEvent.Usage -> a.copy(blocks = endThinking(a.blocks), usage = parseUsage(e) ?: a.usage)
        is NormalizedEvent.TurnEnd -> a.copy(blocks = endThinking(a.blocks))
        is NormalizedEvent.ContextCompacted -> a.copy(
            blocks = endThinking(a.blocks) +
                ContentBlock.Notice(
                    "更早的对话已压缩 · ${formatTokens(e.beforeTokens)} → ${formatTokens(e.afterTokens)} tokens",
                ),
        )
        is NormalizedEvent.Error ->
            if (e.terminal == true) {
                finalizeAssistant(a.copy(error = e.message))
            } else {
                a.copy(error = e.message, blocks = endThinking(a.blocks))
            }
        is NormalizedEvent.PermissionRequest -> a.copy(blocks = endThinking(a.blocks))
        is NormalizedEvent.UserMessage -> a
        is NormalizedEvent.Question -> a.copy(
            blocks = endThinking(a.blocks) +
                ContentBlock.Question(
                    toolUseId = e.toolUseId,
                    questions = e.questions,
                    answered = e.answerStatus == "allowed",
                    answerStatus = e.answerStatus,
                    answers = e.answers,
                    answerText = e.answerText,
                    permissionId = e.permissionId,
                ),
        )
    }

    /**
     * 收口一条助手回复：标 done，并把还没拿到结果的工具卡标成「中断」。
     *
     * daemon 也会在 run 结束时补发中断结果，但点「停止」时客户端已经提前掐了流、读不到那一帧，
     * 所以本地收口必须自己再关一遍，否则卡片会一直转圈。
     */
    fun finalizeAssistant(a: ChatUiMessage.Assistant): ChatUiMessage.Assistant {
        val ended = endThinking(a.blocks)
        if (a.done && ended.none { it is ContentBlock.ToolUse && it.running }) {
            return if (ended === a.blocks) a else a.copy(blocks = ended)
        }
        return a.copy(
            done = true,
            blocks = ended.map { b ->
                if (b is ContentBlock.ToolUse && b.running) b.copy(running = false, interrupted = true) else b
            },
        )
    }

    /** 批量把缓冲的 text_delta 写回对应 run 的助手气泡（若尚未建气泡则创建）。 */
    fun applyTextDeltas(
        list: List<ChatUiMessage>,
        batch: List<TextDeltaChunk>,
    ): List<ChatUiMessage> {
        if (batch.isEmpty()) return list
        val mutable = list.toMutableList()
        for ((runId, agentId, delta) in batch) {
            if (delta.isEmpty()) continue
            val idx = mutable.indexOfLast { it is ChatUiMessage.Assistant && it.runId == runId }
            val current = if (idx >= 0) {
                mutable[idx] as ChatUiMessage.Assistant
            } else {
                ChatUiMessage.Assistant(
                    done = false,
                    runId = runId,
                    agentId = agentId,
                )
            }
            var updated = updateAssistant(current, NormalizedEvent.TextDelta(delta))
            if (agentId != null && updated.agentId == null) {
                updated = updated.copy(agentId = agentId)
            }
            if (idx >= 0) {
                mutable[idx] = updated
            } else {
                mutable.add(updated)
            }
        }
        return mutable
    }

    /** 将单帧非 delta 房间事件合入对应 run 的助手气泡；终局帧自动收口。 */
    fun applyAssistantFrame(
        list: List<ChatUiMessage>,
        frame: SseFrame,
    ): List<ChatUiMessage> {
        val runId = frame.runId
        if (runId.isBlank()) return list
        val e = frame.event
        val terminal = isTerminal(e)
        val idx = list.indexOfLast { it is ChatUiMessage.Assistant && it.runId == runId }
        val current = if (idx >= 0) {
            list[idx] as ChatUiMessage.Assistant
        } else {
            ChatUiMessage.Assistant(
                done = false,
                runId = runId,
                agentId = frame.agentId,
            )
        }
        var updated = updateAssistant(current, e)
        if (frame.agentId != null && updated.agentId == null) {
            updated = updated.copy(agentId = frame.agentId)
        }
        if (terminal) {
            if (e is NormalizedEvent.Status && e.label == "succeeded" && updated.error != null) {
                updated = updated.copy(error = null)
            }
            updated = finalizeAssistant(updated)
        }
        return if (idx >= 0) {
            list.mapIndexed { i, m -> if (i == idx) updated else m }
        } else {
            list + updated
        }
    }

    /** 房间流 `user_message` 帧与本地乐观用户气泡对账，消除重复并回填 serverMessageId。 */
    fun reconcileUserMessage(
        list: List<ChatUiMessage>,
        e: NormalizedEvent.UserMessage,
        nowMs: Long = System.currentTimeMillis(),
    ): List<ChatUiMessage> {
        fun matches(m: ChatUiMessage): Boolean =
            m is ChatUiMessage.User && (
                (e.messageId > 0 && m.serverMessageId == e.messageId) ||
                    (e.turnId != null && m.turnId == e.turnId) ||
                    (e.runId != null && m.runId == e.runId) ||
                    (e.commandId != null && m.commandId == e.commandId)
                )

        val idx = list.indexOfFirst(::matches)
        val existing = if (idx >= 0) list[idx] as ChatUiMessage.User else null
        val reconciled = ChatUiMessage.User(
            text = e.text,
            at = if (e.createdAt > 0) e.createdAt else existing?.at ?: nowMs,
            attachmentIds = e.attachmentIds.ifEmpty { existing?.attachmentIds ?: emptyList() },
            turnId = e.turnId ?: existing?.turnId,
            runId = e.runId ?: existing?.runId,
            commandId = e.commandId ?: existing?.commandId,
            serverMessageId = e.messageId.takeIf { it > 0 } ?: existing?.serverMessageId,
        )
        return if (idx >= 0) {
            list.mapIndexedNotNull { i, m ->
                when {
                    i == idx -> reconciled
                    matches(m) -> null
                    else -> m
                }
            }
        } else {
            list + reconciled
        }
    }

    /** 房间流滞后于 `run_started` 时，用提示兜底补齐或对账用户气泡，避免重复或漏显。 */
    fun reconcileRunStartedUser(
        list: List<ChatUiMessage>,
        run: SessionRunBriefDto,
    ): List<ChatUiMessage> {
        val turnId = run.turnId
        val exists = list.any { m ->
            m is ChatUiMessage.User &&
                ((turnId != null && m.turnId == turnId) || m.runId == run.id)
        }
        if (exists) return list
        val localIdx = list.indexOfLast { m ->
            m is ChatUiMessage.User &&
                m.turnId == null &&
                m.serverMessageId == null &&
                m.runId == null &&
                m.text == run.prompt
        }
        return if (localIdx >= 0) {
            list.mapIndexed { idx, m ->
                if (idx == localIdx && m is ChatUiMessage.User) {
                    if (turnId != null) m.copy(turnId = turnId) else m.copy(runId = run.id)
                } else {
                    m
                }
            }
        } else {
            list + ChatUiMessage.User(
                text = run.prompt,
                at = run.startedAt,
                attachmentIds = run.attachmentIds,
                turnId = turnId,
                runId = if (turnId == null) run.id else null,
            )
        }
    }

    /** 给本地乐观用户气泡补上服务端返回的 `turnId`，并剔除同 turn 的重复未落库气泡。 */
    fun stampTurnOnUserBubble(
        list: List<ChatUiMessage>,
        commandId: String,
        turnId: String,
    ): List<ChatUiMessage> {
        if (turnId.isBlank()) return list
        val hasOptimistic = list.any { it is ChatUiMessage.User && it.commandId == commandId }
        return list.mapNotNull { message ->
            if (message is ChatUiMessage.User && message.commandId == commandId) {
                message.copy(turnId = turnId)
            } else if (
                hasOptimistic &&
                message is ChatUiMessage.User &&
                message.turnId == turnId &&
                message.serverMessageId == null &&
                message.commandId != commandId
            ) {
                null
            } else {
                message
            }
        }
    }

    fun findQuestion(list: List<ChatUiMessage>, toolUseId: String): ContentBlock.Question? {
        for (message in list) {
            if (message !is ChatUiMessage.Assistant) continue
            for (block in message.blocks) {
                if (block is ContentBlock.Question && block.toolUseId == toolUseId) return block
            }
        }
        return null
    }

    fun setQuestionAnswered(
        list: List<ChatUiMessage>,
        toolUseId: String,
        answered: Boolean,
        answers: Map<String, List<String>>? = null,
    ): List<ChatUiMessage> = list.map { message ->
        if (message is ChatUiMessage.Assistant) {
            message.copy(blocks = message.blocks.map { block ->
                if (block is ContentBlock.Question && block.toolUseId == toolUseId) {
                    block.copy(
                        answered = answered,
                        answers = answers ?: block.answers,
                    )
                } else {
                    block
                }
            })
        } else {
            message
        }
    }

    fun extractMentionedAgentIds(text: String, agents: List<Pair<String, String>>): List<String> {
        if (agents.isEmpty() || !text.contains('@')) return emptyList()
        val ids = mutableListOf<String>()
        val seen = mutableSetOf<String>()
        for ((id, name) in agents) {
            val needle = "@$name"
            var from = 0
            while (true) {
                val at = text.indexOf(needle, from)
                if (at < 0) break
                val end = at + needle.length
                val prevOk = at == 0 || text[at - 1].isWhitespace() ||
                    (!text[at - 1].isLetterOrDigit() && text[at - 1] != '_')
                val nextOk = end >= text.length || (!text[end].isLetterOrDigit() && text[end] != '_')
                if (prevOk && nextOk) {
                    if (seen.add(id)) ids += id
                    break
                }
                from = end
            }
        }
        return ids
    }

    fun describeDropped(dropped: List<TurnDroppedAgentDto>): String? {
        if (dropped.isEmpty()) return null
        val details = dropped.joinToString("、") { item ->
            val reason = when (item.reason) {
                "room_full" -> "房间已满"
                "disabled" -> "已停用"
                "offline" -> "不在线"
                "writable_limit" -> "已有可写 Bot"
                else -> item.reason
            }
            if (reason.isBlank()) item.name else "${item.name}（$reason）"
        }
        return "未发给 $details"
    }

    /** 可见内容或回合边界到来时，结束最后一张思考卡片（停止转圈）。 */
    private fun endThinking(blocks: List<ContentBlock>): List<ContentBlock> {
        val last = blocks.lastOrNull()
        if (last !is ContentBlock.Thinking || !last.active) return blocks
        return blocks.dropLast(1) + last.copy(active = false)
    }

    /** 旧 daemon 仍会流式发 thinking_delta：保证卡片存在且处于进行中，不存内容。 */
    private fun keepThinking(blocks: List<ContentBlock>): List<ContentBlock> {
        val last = blocks.lastOrNull()
        return if (last is ContentBlock.Thinking) {
            if (last.active) blocks else blocks.dropLast(1) + last.copy(active = true)
        } else {
            blocks + ContentBlock.Thinking(active = true)
        }
    }

    private fun appendText(blocks: List<ContentBlock>, delta: String): List<ContentBlock> {
        val last = blocks.lastOrNull()
        return if (last is ContentBlock.Text) {
            blocks.dropLast(1) + last.copy(text = last.text + delta)
        } else {
            blocks + ContentBlock.Text(delta)
        }
    }

    private fun parseUsage(u: NormalizedEvent.Usage): UsageInfo? {
        val obj = u.usage as? JsonObject
        val input = (obj?.get("input_tokens") as? JsonPrimitive)?.content?.toLongOrNull()
        val output = (obj?.get("output_tokens") as? JsonPrimitive)?.content?.toLongOrNull()
        if (input == null && output == null && u.costUsd == null) return null
        return UsageInfo(inputTokens = input, outputTokens = output, costUsd = u.costUsd)
    }
}
