package com.noresign.paboot.model.chat

import com.noresign.paboot.network.daemon.dto.MessageDto
import com.noresign.paboot.network.daemon.dto.RunDto
import com.noresign.paboot.network.daemon.dto.SseFrame
import java.util.UUID
import kotlin.math.abs

/**
 * 聊天历史时间线重建、向上翻页去重与离线尾页合并的纯逻辑引擎（无 IO、无协程）。
 *
 * 与 Desktop / iOS 遵循同一套分页约定：
 * - 以已提交的 `messages` 时间线为权威，用逐 run 的持久化事件替换为富卡片；
 * - 存在更早分页（`suppressSyntheticTurnUsers = true`）时禁用 `run.prompt` 补造用户提问；
 * - 已翻老页后的离线同步仅合并有重叠的尾页；新旧页无重叠时返回 `null` 由调用方重置到最新页。
 */
object ChatHistoryReconstructor {

    const val CONTEXT_RESET_MARKER = "context_reset"

    data class RebuiltHistory(
        val messages: List<ChatUiMessage>,
        val roomCursor: Long?,
        val latestTodos: List<TodoItem>,
        val latestContextUsage: ContextUsage?,
    )

    data class PrependedPage(
        val messages: List<ChatUiMessage>,
        val addedCount: Int,
        val changed: Boolean,
    )

    private data class TimelineEntry(
        val at: Long,
        val items: List<ChatUiMessage>,
    )

    /**
     * 以已提交的 `messages` 时间线为权威，用逐 run 的持久化事件替换为富卡片；
     * 同时兼容 `/api/chat` 非 turn run、失败/空文本 run 与无 run 的遗留会话。
     */
    fun reconstruct(
        inputRuns: List<RunDto>,
        rawMessages: List<MessageDto>,
        eventsByRunId: Map<String, List<SseFrame>>,
        suppressSyntheticTurnUsers: Boolean = false,
    ): RebuiltHistory {
        val runs = inputRuns.sortedWith(
            compareBy<RunDto>({ it.answerCommittedSeq ?: Long.MAX_VALUE }, { it.startedAt }),
        )

        var latestTodos = emptyList<TodoItem>()
        var latestContextUsage: ContextUsage? = null
        var cursor: Long? = null
        val derivedByRunId = mutableMapOf<String, ChatUiMessage.Assistant>()
        for (run in runs) {
            val active = run.status == "running"
            val frames = eventsByRunId[run.id]
            if (frames == null && !active) continue
            val assistant = if (frames != null) {
                for (frame in frames) {
                    val rs = frame.roomSeq
                    if (rs != null) cursor = maxOf(cursor ?: 0L, rs)
                }
                val built = ChatMessageReducer.buildAssistantFromEvents(
                    events = frames,
                    finalize = !active,
                )
                built.latestTodos?.let { latestTodos = it }
                built.latestContextUsage?.let { latestContextUsage = it }
                built.message.copy(id = "a-${run.id}", runId = run.id, agentId = run.agentId)
            } else {
                ChatUiMessage.Assistant(
                    id = "a-${run.id}",
                    done = !active,
                    runId = run.id,
                    agentId = run.agentId,
                )
            }
            derivedByRunId[run.id] = assistant
        }

        val committedRows = rawMessages
            .filter {
                it.committedSeq != null && (
                    it.role == "user" ||
                        it.role == "assistant" ||
                        (it.role == "system" && it.content == CONTEXT_RESET_MARKER)
                    )
            }
            .sortedBy { it.committedSeq }

        val runByTurn = LinkedHashMap<String, RunDto>()
        val runByTask = HashMap<String, RunDto>()
        val runByAnswerSeq = HashMap<Long, RunDto>()
        for (run in runs) {
            val tid = run.turnId
            if (tid != null && tid !in runByTurn) runByTurn[tid] = run
            val taskId = run.taskId
            if (taskId != null) runByTask[taskId] = run
            val seq = run.answerCommittedSeq
            if (seq != null) runByAnswerSeq[seq] = run
        }

        val committedRunIds = mutableSetOf<String>()
        val matchedRunByRowIndex = mutableMapOf<Int, RunDto>()
        val lastCommittedAssistantIndexByTurn = mutableMapOf<String, Int>()
        committedRows.forEachIndexed { idx, row ->
            if (row.role != "assistant") return@forEachIndexed
            val run = row.taskId?.let { runByTask[it] }
                ?: row.committedSeq?.let { runByAnswerSeq[it] }
                ?: row.turnId?.let { tid ->
                    runs
                        .filter { candidate ->
                            candidate.id !in committedRunIds &&
                                candidate.turnId == tid &&
                                (row.agentId == null || candidate.agentId == row.agentId)
                        }
                        .minByOrNull { abs((it.endedAt ?: it.startedAt) - row.createdAt) }
                }
            if (run != null) {
                committedRunIds += run.id
                matchedRunByRowIndex[idx] = run
                run.turnId?.let { lastCommittedAssistantIndexByTurn[it] = idx }
            } else {
                row.turnId?.let { lastCommittedAssistantIndexByTurn[it] = idx }
            }
        }

        val uncommittedRunsByTurn = mutableMapOf<String, MutableList<RunDto>>()
        for (run in runs) {
            val tid = run.turnId ?: continue
            if (run.id in committedRunIds) continue
            uncommittedRunsByTurn.getOrPut(tid) { mutableListOf() }.add(run)
        }

        val claimedRuns = mutableSetOf<String>()
        val renderedTurns = mutableSetOf<String>()
        val renderedRuns = mutableSetOf<String>()
        val timeline = mutableListOf<TimelineEntry>()

        fun flushTurnRuns(turnId: String, target: MutableList<ChatUiMessage>) {
            val extras = uncommittedRunsByTurn[turnId] ?: return
            for (extra in extras) {
                if (!renderedRuns.add(extra.id)) continue
                target += derivedByRunId[extra.id]
                    ?: ChatUiMessage.Assistant(done = extra.status != "running", runId = extra.id, agentId = extra.agentId)
            }
        }

        committedRows.forEachIndexed { idx, row ->
            if (row.role == "system" && row.content == CONTEXT_RESET_MARKER) {
                timeline += TimelineEntry(
                    row.createdAt,
                    listOf(
                        ChatUiMessage.Divider(
                            text = "上下文已清空",
                            id = if (row.id > 0) "sys-${row.id}" else "sys-${UUID.randomUUID()}",
                        ),
                    ),
                )
            } else if (row.role == "user") {
                val candidate = row.turnId?.let { runByTurn[it] } ?: runs
                    .filter { r ->
                        r.id !in claimedRuns &&
                            r.turnId != null &&
                            r.turnId !in renderedTurns &&
                            r.prompt == row.content
                    }
                    .minByOrNull { abs(it.startedAt - row.createdAt) }
                val turnId = row.turnId ?: candidate?.turnId
                if (candidate != null) claimedRuns += candidate.id
                if (turnId != null) renderedTurns += turnId
                val items = mutableListOf<ChatUiMessage>(
                    ChatUiMessage.User(
                        text = row.content,
                        at = row.createdAt,
                        attachmentIds = candidate?.attachmentIds ?: emptyList(),
                        turnId = turnId,
                        serverMessageId = row.id.takeIf { it > 0 },
                    ),
                )
                if (turnId != null && turnId !in lastCommittedAssistantIndexByTurn) {
                    flushTurnRuns(turnId, items)
                }
                timeline += TimelineEntry(row.createdAt, items)
            } else {
                val run = matchedRunByRowIndex[idx]
                val items = mutableListOf<ChatUiMessage>()
                if (run != null) {
                    renderedRuns += run.id
                    run.turnId?.let { renderedTurns += it }
                    items += derivedByRunId[run.id] ?: ChatUiMessage.Assistant(
                        blocks = listOf(ContentBlock.Text(row.content)),
                        done = true,
                        runId = run.id,
                        agentId = row.agentId ?: run.agentId,
                    )
                } else {
                    items += ChatUiMessage.Assistant(
                        blocks = listOf(ContentBlock.Text(row.content)),
                        done = true,
                        agentId = row.agentId,
                        id = if (row.id > 0) "m-${row.id}" else "m-${UUID.randomUUID()}",
                    )
                }
                val tid = run?.turnId ?: row.turnId
                if (tid != null && lastCommittedAssistantIndexByTurn[tid] == idx) {
                    flushTurnRuns(tid, items)
                }
                timeline += TimelineEntry(row.createdAt, items)
            }
        }

        // 兼容非 turn run（`/api/chat` / 定时任务 / peer）与不完整快照。
        // 当存在更早分页（suppressSyntheticTurnUsers）时，不凭 turn run 补造用户提问，
        // 避免与旧页中的真实用户消息重复。
        for (run in runs) {
            val tid = run.turnId
            val items = mutableListOf<ChatUiMessage>()
            if (tid != null) {
                if (!suppressSyntheticTurnUsers && renderedTurns.add(tid)) {
                    items += ChatUiMessage.User(
                        text = run.prompt,
                        at = run.startedAt,
                        attachmentIds = run.attachmentIds,
                        runId = run.id,
                        turnId = tid,
                    )
                }
            } else if (run.id !in renderedRuns) {
                items += ChatUiMessage.User(
                    text = run.prompt,
                    at = run.startedAt,
                    attachmentIds = run.attachmentIds,
                    runId = run.id,
                )
            }
            if (renderedRuns.add(run.id)) {
                items += derivedByRunId[run.id]
                    ?: ChatUiMessage.Assistant(done = run.status != "running", runId = run.id, agentId = run.agentId)
            }
            if (items.isNotEmpty()) {
                val insertAt = timeline.indexOfFirst { it.at > run.startedAt }
                if (insertAt >= 0) timeline.add(insertAt, TimelineEntry(run.startedAt, items))
                else timeline += TimelineEntry(run.startedAt, items)
            }
        }

        val list = timeline.flatMap { it.items }.toMutableList()
        if (list.isEmpty() && rawMessages.isNotEmpty()) {
            rawMessages.forEach { m ->
                when {
                    m.role == "system" && m.content == CONTEXT_RESET_MARKER -> {
                        list += ChatUiMessage.Divider("上下文已清空")
                    }
                    m.role == "system" -> Unit
                    m.role == "user" -> {
                        list += ChatUiMessage.User(m.content, m.createdAt, serverMessageId = m.id.takeIf { it > 0 })
                    }
                    else -> {
                        list += ChatUiMessage.Assistant(
                            blocks = listOf(ContentBlock.Text(m.content)),
                            done = true,
                            agentId = m.agentId,
                        )
                    }
                }
            }
        }

        return RebuiltHistory(
            messages = list,
            roomCursor = cursor,
            latestTodos = latestTodos,
            latestContextUsage = latestContextUsage,
        )
    }

    /** 将向上翻页拉到的更早一页插入当前列表顶部，去重并移除被真实用户消息替代的合成气泡。 */
    fun prependOlderPage(
        currentMessages: List<ChatUiMessage>,
        olderPage: List<ChatUiMessage>,
    ): PrependedPage {
        val prependedRealUserTurns = olderPage
            .filterIsInstance<ChatUiMessage.User>()
            .mapNotNull { msg -> if (msg.serverMessageId != null) msg.turnId else null }
            .toSet()
        val current = if (prependedRealUserTurns.isEmpty()) {
            currentMessages
        } else {
            currentMessages.filterNot { msg ->
                msg is ChatUiMessage.User &&
                    msg.serverMessageId == null &&
                    msg.turnId != null &&
                    msg.turnId in prependedRealUserTurns
            }
        }
        val existingIds = current.map { it.id }.toSet()
        val existingServerIds = current
            .filterIsInstance<ChatUiMessage.User>()
            .mapNotNull { it.serverMessageId }
            .toSet()
        val existingRunIds = current
            .filterIsInstance<ChatUiMessage.Assistant>()
            .mapNotNull { it.runId }
            .toSet()
        val deduped = olderPage.filter { msg ->
            if (msg.id in existingIds) return@filter false
            when (msg) {
                is ChatUiMessage.User -> {
                    val mid = msg.serverMessageId
                    mid == null || mid !in existingServerIds
                }
                is ChatUiMessage.Assistant -> {
                    val rid = msg.runId
                    rid == null || rid !in existingRunIds
                }
                is ChatUiMessage.Divider -> true
            }
        }
        val changed = deduped.isNotEmpty() || current.size != currentMessages.size
        val merged = if (changed) deduped + current else currentMessages
        return PrependedPage(
            messages = merged,
            addedCount = deduped.size,
            changed = changed,
        )
    }

    /**
     * 把最新一页合并到已翻页列表尾部；若离线期间新增超过一页导致无重叠，返回 null，
     * 由调用方改用最新页并重置游标，避免中间出现静默消息断档。
     */
    fun mergeTailPageMessages(
        existing: List<ChatUiMessage>,
        tail: List<ChatUiMessage>,
    ): List<ChatUiMessage>? {
        if (tail.isEmpty()) return existing
        val tailIds = tail.map { it.id }.toSet()
        val tailUserServerIds = tail.filterIsInstance<ChatUiMessage.User>().mapNotNull { it.serverMessageId }.toSet()
        val tailRunIds = tail.filterIsInstance<ChatUiMessage.Assistant>().mapNotNull { it.runId }.toSet()
        val overlapIdx = existing.indexOfFirst { msg ->
            msg.id in tailIds ||
                (msg is ChatUiMessage.User && msg.serverMessageId != null && msg.serverMessageId in tailUserServerIds) ||
                (msg is ChatUiMessage.Assistant && msg.runId != null && msg.runId in tailRunIds)
        }
        if (overlapIdx < 0) return null
        val prefix = existing.subList(0, overlapIdx)
        return prefix.filterNot { it.id in tailIds } + tail
    }
}
