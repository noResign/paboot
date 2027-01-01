package com.noresign.paboot.model.chat

import com.noresign.paboot.network.daemon.dto.MessageDto
import com.noresign.paboot.network.daemon.dto.NormalizedEvent
import com.noresign.paboot.network.daemon.dto.RunDto
import com.noresign.paboot.network.daemon.dto.SseFrame
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ChatHistoryReconstructorTest {

    @Test
    fun `reconstruct replaces committed assistant row with rich run events and tracks roomCursor`() {
        val runs = listOf(
            RunDto(
                id = "run-1",
                status = "succeeded",
                prompt = "check files",
                startedAt = 100L,
                endedAt = 200L,
                turnId = "turn-1",
                taskId = "task-1",
                agentId = "bot-a",
                answerCommittedSeq = 2L,
            ),
        )
        val rawMessages = listOf(
            MessageDto(id = 10L, role = "user", content = "check files", createdAt = 100L, turnId = "turn-1", committedSeq = 1L),
            MessageDto(id = 11L, role = "assistant", content = "done", createdAt = 200L, turnId = "turn-1", taskId = "task-1", agentId = "bot-a", committedSeq = 2L),
        )
        val events = mapOf(
            "run-1" to listOf(
                SseFrame(runId = "run-1", seq = 1L, roomSeq = 5L, event = NormalizedEvent.ToolUse(id = "t1", name = "Read")),
                SseFrame(runId = "run-1", seq = 2L, roomSeq = 6L, event = NormalizedEvent.ToolResult(toolUseId = "t1", content = "ok")),
                SseFrame(runId = "run-1", seq = 3L, roomSeq = 7L, event = NormalizedEvent.TextDelta("done")),
                SseFrame(runId = "run-1", seq = 4L, roomSeq = 8L, event = NormalizedEvent.Usage(contextTokens = 12_000L, contextWindow = 200_000L)),
            ),
        )

        val rebuilt = ChatHistoryReconstructor.reconstruct(
            inputRuns = runs,
            rawMessages = rawMessages,
            eventsByRunId = events,
            suppressSyntheticTurnUsers = false,
        )

        assertEquals(8L, rebuilt.roomCursor)
        assertEquals(ContextUsage(tokens = 12_000L, window = 200_000L), rebuilt.latestContextUsage)
        assertEquals(2, rebuilt.messages.size)
        val user = rebuilt.messages[0] as ChatUiMessage.User
        assertEquals(10L, user.serverMessageId)
        assertEquals("turn-1", user.turnId)
        val assistant = rebuilt.messages[1] as ChatUiMessage.Assistant
        assertEquals("a-run-1", assistant.id)
        assertEquals("bot-a", assistant.agentId)
        assertTrue(assistant.done)
        assertEquals(2, assistant.blocks.size)
        assertTrue(assistant.blocks[0] is ContentBlock.ToolUse)
        assertEquals(ContentBlock.Text("done"), assistant.blocks[1])
    }

    @Test
    fun `reconstruct suppresses synthetic turn user bubble when older pages exist`() {
        val runs = listOf(
            RunDto(
                id = "run-2",
                status = "succeeded",
                prompt = "from previous page",
                startedAt = 100L,
                turnId = "turn-old",
                agentId = "bot-a",
            ),
        )

        val suppressed = ChatHistoryReconstructor.reconstruct(
            inputRuns = runs,
            rawMessages = emptyList(),
            eventsByRunId = mapOf("run-2" to listOf(SseFrame("run-2", 1L, NormalizedEvent.TextDelta("reply")))),
            suppressSyntheticTurnUsers = true,
        )
        assertEquals(1, suppressed.messages.size)
        assertTrue(suppressed.messages[0] is ChatUiMessage.Assistant)

        val unsuppressed = ChatHistoryReconstructor.reconstruct(
            inputRuns = runs,
            rawMessages = emptyList(),
            eventsByRunId = mapOf("run-2" to listOf(SseFrame("run-2", 1L, NormalizedEvent.TextDelta("reply")))),
            suppressSyntheticTurnUsers = false,
        )
        assertEquals(2, unsuppressed.messages.size)
        assertTrue(unsuppressed.messages[0] is ChatUiMessage.User)
        assertTrue(unsuppressed.messages[1] is ChatUiMessage.Assistant)
    }

    @Test
    fun `prependOlderPage dedupes existing items and replaces synthetic user bubble with real one`() {
        val current = listOf(
            ChatUiMessage.User(text = "hi", turnId = "turn-1", serverMessageId = null, id = "u-synth"),
            ChatUiMessage.Assistant(runId = "run-1", done = true, id = "a-run-1"),
        )
        val older = listOf(
            ChatUiMessage.User(text = "older", turnId = "turn-0", serverMessageId = 1L),
            ChatUiMessage.User(text = "hi", turnId = "turn-1", serverMessageId = 2L),
            ChatUiMessage.Assistant(runId = "run-1", done = true, id = "a-run-1"),
        )

        val res = ChatHistoryReconstructor.prependOlderPage(current, older)

        assertTrue(res.changed)
        assertEquals(2, res.addedCount)
        assertEquals(3, res.messages.size)
        assertEquals(1L, (res.messages[0] as ChatUiMessage.User).serverMessageId)
        assertEquals(2L, (res.messages[1] as ChatUiMessage.User).serverMessageId)
        assertEquals("run-1", (res.messages[2] as ChatUiMessage.Assistant).runId)
    }

    @Test
    fun `mergeTailPageMessages preserves older prefix when overlapping and returns null when disjoint`() {
        val u1 = ChatUiMessage.User(text = "m1", serverMessageId = 1L)
        val a1 = ChatUiMessage.Assistant(runId = "r1", done = true)
        val u2 = ChatUiMessage.User(text = "m2", serverMessageId = 2L)
        val a2 = ChatUiMessage.Assistant(runId = "r2", done = true)
        val u3 = ChatUiMessage.User(text = "m3", serverMessageId = 3L)

        val merged = ChatHistoryReconstructor.mergeTailPageMessages(
            existing = listOf(u1, a1, u2),
            tail = listOf(u2, a2, u3),
        )
        assertEquals(listOf(u1, a1, u2, a2, u3), merged)

        val disjoint = ChatHistoryReconstructor.mergeTailPageMessages(
            existing = listOf(u1, a1),
            tail = listOf(u3),
        )
        assertNull(disjoint)
    }

    @Test
    fun `reconstruct renders context reset divider from committed system message`() {
        val rawMessages = listOf(
            MessageDto(
                id = 99L,
                role = "system",
                content = ChatHistoryReconstructor.CONTEXT_RESET_MARKER,
                createdAt = 500L,
                committedSeq = 5L,
            ),
        )

        val rebuilt = ChatHistoryReconstructor.reconstruct(
            inputRuns = emptyList(),
            rawMessages = rawMessages,
            eventsByRunId = emptyMap(),
        )

        assertEquals(1, rebuilt.messages.size)
        val divider = rebuilt.messages[0] as ChatUiMessage.Divider
        assertEquals("sys-99", divider.id)
        assertEquals("上下文已清空", divider.text)
        assertFalse(rebuilt.messages.any { it is ChatUiMessage.Assistant && !it.done })
    }
}
