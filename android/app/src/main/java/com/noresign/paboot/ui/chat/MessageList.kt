package com.noresign.paboot.ui.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SmallFloatingActionButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.draw.clip
import com.noresign.paboot.model.chat.AssistantSegment
import com.noresign.paboot.model.chat.ChatUiMessage
import com.noresign.paboot.model.chat.ContentBlock
import com.noresign.paboot.util.formatMessageTime
import com.noresign.paboot.model.chat.segmentBlocks
import com.noresign.paboot.ui.identity.agentColor
import kotlinx.coroutines.launch

@Composable
internal fun MessageList(
    messages: List<ChatUiMessage>,
    streaming: Boolean,
    loading: Boolean,
    onAnswer: (String, String, Map<String, List<String>>) -> Unit,
    /** 转发助手结论到其他会话；传 null 则不显示转发入口。 */
    onForward: ((speaker: String?, text: String) -> Unit)? = null,
    /** agentId → 显示名；群聊里标注发言人用，单聊可为空。 */
    agentNames: Map<String, String> = emptyMap(),
    /** 1:1 会话里的默认发言人名，用于转发弹窗标题显示「来自「xxx」的结论」。 */
    defaultSpeakerName: String? = null,
    bottomOverlayPadding: Dp = 0.dp,
    modifier: Modifier = Modifier,
    /**
     * Hoisted by the chat screen so switching bottom tabs (which temporarily
     * removes this composable) does not reset the scroll position and flash the
     * first message before jumping back to the bottom.
     */
    listState: LazyListState = rememberLazyListState(),
) {
    val scope = rememberCoroutineScope()
    // 末尾占位 item 的 index，用来「滚到底」（滚到它 = 最后一条消息底部贴屏幕底）
    val bottomIndex = messages.size

    // 跟随状态：true = 在底部跟随，false = 用户上滑离开底部后停止
    var followBottom by remember { mutableStateOf(true) }
    // 是否显示「回到底部」按钮（用户离开底部后显示）
    var showJumpToBottom by remember { mutableStateOf(false) }

    // 只在用户拖动结束（DragInteraction.Stop）时更新状态；跟随动画不产生 DragInteraction。
    // 用 canScrollForward 精确判断在不在最底；差几像素没到底时，靠「回到底部」按钮兜底。
    LaunchedEffect(Unit) {
        listState.interactionSource.interactions.collect { interaction ->
            if (interaction is DragInteraction.Stop) {
                val atBottom = !listState.canScrollForward
                followBottom = atBottom
                showJumpToBottom = !atBottom
            }
        }
    }

    // 新消息（user + assistant 一起追加）→ 跳到底并恢复跟随
    LaunchedEffect(messages.size) {
        if (messages.isNotEmpty()) {
            listState.scrollToItem(bottomIndex)
            followBottom = true
            showJumpToBottom = false
        }
    }

    // 流式内容增长 → 跟随状态下平滑滚到底
    val lastAssistant = messages.lastOrNull() as? ChatUiMessage.Assistant
    val lastContentLen = lastAssistant?.blocks?.sumOf { block ->
        when (block) {
            is ContentBlock.Text -> block.text.length
            is ContentBlock.Thinking -> 1
            is ContentBlock.ToolUse -> (block.result?.length ?: 0) + 1
            is ContentBlock.Question -> 1
            is ContentBlock.Notice -> block.text.length
        }
    } ?: 0
    LaunchedEffect(lastContentLen) {
        if (followBottom && messages.isNotEmpty()) {
            listState.animateScrollToItem(bottomIndex)
        }
    }

    Box(modifier = modifier) {
        if (loading && messages.isEmpty()) {
            // 重建历史要按 run 逐个回放事件，会话越长越慢；这段时间别留空白页。
            Column(
                modifier = Modifier.fillMaxSize(),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                CircularProgressIndicator(modifier = Modifier.size(28.dp), strokeWidth = 3.dp)
                Spacer(Modifier.height(12.dp))
                Text(
                    text = "正在加载对话…",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        } else {
            LazyColumn(
                state = listState,
                reverseLayout = false,
                modifier = Modifier.fillMaxSize(),
                contentPadding = androidx.compose.foundation.layout.PaddingValues(
                    start = 16.dp,
                    top = 16.dp,
                    end = 16.dp,
                    bottom = 16.dp + bottomOverlayPadding,
                ),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                items(
                    count = messages.size,
                    key = { index -> index },
                ) { index ->
                    when (val message = messages[index]) {
                        is ChatUiMessage.User -> UserBubble(message)
                        is ChatUiMessage.Assistant -> AssistantBlock(
                            message = message,
                            streaming = streaming,
                            onAnswer = onAnswer,
                            onForward = onForward,
                            agentNames = agentNames,
                            defaultSpeakerName = defaultSpeakerName,
                        )
                        is ChatUiMessage.Divider -> ContextResetDivider(message.text)
                    }
                }
                item(key = "bottom-spacer") {
                    Spacer(Modifier.height(1.dp))
                }
            }
        }
        if (showJumpToBottom) {
            SmallFloatingActionButton(
                onClick = {
                    followBottom = true
                    showJumpToBottom = false
                    scope.launch { listState.scrollToItem(bottomIndex) }
                },
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .padding(end = 16.dp, bottom = 16.dp + bottomOverlayPadding),
            ) {
                Icon(Icons.Filled.KeyboardArrowDown, contentDescription = "回到底部")
            }
        }
    }
}

@Composable
internal fun UserBubble(message: ChatUiMessage.User) {
    BoxWithConstraints(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
        // Compact phones need more room per line; keep wider layouts at 70%.
        val maxBubbleWidth = maxWidth * if (maxWidth < 480.dp) 0.85f else 0.7f
        val bubbleColor = lerp(
            MaterialTheme.colorScheme.surface,
            MaterialTheme.colorScheme.primary,
            0.24f,
        )
        Column(
            modifier = Modifier.widthIn(max = maxBubbleWidth),
            horizontalAlignment = Alignment.End,
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            if (message.attachmentIds.isNotEmpty()) {
                MessageAttachments(message.attachmentIds)
            }
            Surface(shape = RoundedCornerShape(16.dp), color = bubbleColor) {
                Text(
                    text = message.text,
                    color = MaterialTheme.colorScheme.onSurface,
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                )
            }
            val sentAt = formatMessageTime(message.at)
            if (sentAt.isNotEmpty()) {
                Text(
                    text = sentAt,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.labelSmall,
                    modifier = Modifier.padding(end = 3.dp),
                )
            }
        }
    }
}

@Composable
internal fun AssistantBlock(
    message: ChatUiMessage.Assistant,
    streaming: Boolean,
    onAnswer: (String, String, Map<String, List<String>>) -> Unit,
    onForward: ((speaker: String?, text: String) -> Unit)? = null,
    /** agentId → 显示名；群聊里用来标注发言人，单聊传空即可。 */
    agentNames: Map<String, String> = emptyMap(),
    defaultSpeakerName: String? = null,
) {
    Column(modifier = Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        // 发言人才是群聊里唯一需要的区分：名字 + 稳定色点。单聊没有名字时整行不出现。
        val speaker = message.agentName
            ?: message.agentId?.let { agentNames[it] }
        speaker?.let { name ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(
                    Modifier
                        .size(7.dp)
                        .clip(CircleShape)
                        .background(agentColor(message.agentId ?: name)),
                )
                Spacer(Modifier.width(6.dp))
                Text(
                    name,
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        val segments = remember(message.blocks) { segmentBlocks(message.blocks) }
        segments.forEach { segment ->
            when (segment) {
                is AssistantSegment.Text -> TextBlock(segment.text, streaming = !message.done)
                is AssistantSegment.Thinking -> ThinkingBlock(active = segment.active)
                is AssistantSegment.ToolGroup -> ToolGroupView(segment.tools)
                is AssistantSegment.Question -> QuestionCard(segment.block, streaming, onAnswer)
                is AssistantSegment.Notice -> NoticeLine(segment.text)
            }
        }
        // DeepSeek Harness only reports its reasoning after the server-side turn
        // finishes, so between run start and the first block there is no
        // thinking_start to spin. Show a transient thinking card while the run
        // is live and this reply hasn't produced anything yet.
        if (streaming && !message.done && message.blocks.isEmpty() && message.error == null) {
            ThinkingBlock(active = true)
        }
        if (message.error != null) {
            Text(
                text = message.error,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.error,
            )
        }
        if (message.done && message.blocks.isEmpty() && message.error == null) {
            Text(
                text = "（无回复）",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        message.usage?.let { UsageLine(it) }
        val forwardText = remember(message.blocks) {
            message.blocks
                .filterIsInstance<ContentBlock.Text>()
                .map { it.text.trim() }
                .filter { it.isNotEmpty() }
                .joinToString("\n\n")
        }
        if (onForward != null && message.done && forwardText.isNotEmpty()) {
            val resolvedSpeaker = speaker ?: defaultSpeakerName
            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(8.dp))
                    .clickable { onForward(resolvedSpeaker, forwardText) }
                    .padding(horizontal = 6.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.Send,
                    contentDescription = "发送到其他会话",
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.size(14.dp),
                )
                Text(
                    text = "发送到其他会话",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun ContextResetDivider(text: String) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        HorizontalDivider(
            modifier = Modifier.weight(1f),
            color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f),
        )
        Text(
            text = text,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
        HorizontalDivider(
            modifier = Modifier.weight(1f),
            color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f),
        )
    }
}

/** 系统提示（自动压缩等），不是模型输出：居中、次要色、不占气泡。 */
@Composable
private fun NoticeLine(text: String) {
    Text(
        text = text,
        style = MaterialTheme.typography.labelSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        textAlign = TextAlign.Center,
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 4.dp),
    )
}
