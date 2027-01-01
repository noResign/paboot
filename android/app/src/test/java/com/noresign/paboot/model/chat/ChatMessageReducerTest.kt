package com.noresign.paboot.model.chat

import com.noresign.paboot.network.daemon.dto.NormalizedEvent
import com.noresign.paboot.network.daemon.dto.SseFrame
import com.noresign.paboot.network.daemon.dto.TurnDroppedAgentDto
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ChatMessageReducerTest {

    @Test
    fun `updateAssistant merges text deltas and ends thinking card`() {
        var msg = ChatUiMessage.Assistant(runId = "r1")
        msg = ChatMessageReducer.updateAssistant(msg, NormalizedEvent.ThinkingStart)
        msg = ChatMessageReducer.updateAssistant(msg, NormalizedEvent.TextDelta("Hello "))
        msg = ChatMessageReducer.updateAssistant(msg, NormalizedEvent.TextDelta("world"))

        assertEquals(2, msg.blocks.size)
        assertEquals(ContentBlock.Thinking(active = false), msg.blocks[0])
        assertEquals(ContentBlock.Text("Hello world"), msg.blocks[1])
    }

    @Test
    fun `finalizeAssistant marks unfinished running tools as interrupted`() {
        val unfinished = ChatUiMessage.Assistant(
            runId = "r1",
            done = false,
            blocks = listOf(
                ContentBlock.Thinking(active = true),
                ContentBlock.ToolUse(id = "t1", name = "Bash", running = true),
                ContentBlock.ToolUse(id = "t2", name = "Read", result = "ok", running = false),
            ),
        )

        val finalized = ChatMessageReducer.finalizeAssistant(unfinished)

        assertTrue(finalized.done)
        assertEquals(ContentBlock.Thinking(active = false), finalized.blocks[0])
        val t1 = finalized.blocks[1] as ContentBlock.ToolUse
        assertFalse(t1.running)
        assertTrue(t1.interrupted)
        val t2 = finalized.blocks[2] as ContentBlock.ToolUse
        assertFalse(t2.running)
        assertFalse(t2.interrupted)
    }

    @Test
    fun `applyAssistantFrame clears transient error on terminal succeeded status`() {
        val existing = listOf(
            ChatUiMessage.Assistant(
                runId = "r1",
                error = "transient glitch",
                done = false,
            ),
        )
        val frame = SseFrame(
            runId = "r1",
            seq = 10L,
            agentId = "bot-1",
            event = NormalizedEvent.Status(label = "succeeded", terminal = true),
        )

        val updated = ChatMessageReducer.applyAssistantFrame(existing, frame)
        val assistant = updated.single() as ChatUiMessage.Assistant
        assertTrue(assistant.done)
        assertNull(assistant.error)
        assertEquals("bot-1", assistant.agentId)
    }

    @Test
    fun `reconcileUserMessage merges optimistic user bubble and deduplicates`() {
        val optimistic = ChatUiMessage.User(
            text = "hello",
            at = 100L,
            commandId = "cmd-1",
            turnId = "turn-1",
            id = "u-local",
        )
        val duplicate = ChatUiMessage.User(
            text = "hello",
            at = 101L,
            turnId = "turn-1",
            id = "u-dup",
        )
        val serverEvent = NormalizedEvent.UserMessage(
            messageId = 42L,
            turnId = "turn-1",
            commandId = "cmd-1",
            text = "hello",
            createdAt = 120L,
        )

        val result = ChatMessageReducer.reconcileUserMessage(
            list = listOf(optimistic, duplicate),
            e = serverEvent,
            nowMs = 999L,
        )

        assertEquals(1, result.size)
        val user = result.single() as ChatUiMessage.User
        assertEquals(42L, user.serverMessageId)
        assertEquals("turn-1", user.turnId)
        assertEquals("cmd-1", user.commandId)
        assertEquals(120L, user.at)
    }

    @Test
    fun `extractMentionedAgentIds respects word boundaries and deduplicates`() {
        val agents = listOf(
            "a1" to "dev",
            "a2" to "reviewer",
            "a3" to "ops",
        )
        val found = ChatMessageReducer.extractMentionedAgentIds(
            text = "please @dev and @reviewer check email foo@ops.com and @dev again",
            agents = agents,
        )
        assertEquals(listOf("a1", "a2"), found)
    }

    @Test
    fun `describeDropped formats localized reasons`() {
        assertNull(ChatMessageReducer.describeDropped(emptyList()))
        val msg = ChatMessageReducer.describeDropped(
            listOf(
                TurnDroppedAgentDto(id = "1", name = "Alpha", reason = "room_full"),
                TurnDroppedAgentDto(id = "2", name = "Beta", reason = "offline"),
            ),
        )
        assertEquals("未发给 Alpha（房间已满）、Beta（不在线）", msg)
    }
}
