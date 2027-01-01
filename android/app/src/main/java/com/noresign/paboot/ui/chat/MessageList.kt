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
import androidx.compose.foundation.lazy.items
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
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.draw.clip
import com.noresign.paboot.model.chat.BubbleItem
import com.noresign.paboot.model.chat.ChatUiMessage
import com.noresign.paboot.model.chat.ContentBlock
import com.noresign.paboot.model.chat.HistoryPrependEvent
import com.noresign.paboot.model.chat.splitAssistantTrace
import com.noresign.paboot.util.formatMessageTime
import com.noresign.paboot.ui.identity.agentColor
import kotlinx.coroutines.flow.distinctUntilChanged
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
    hasMoreHistory: Boolean = false,
    loadingMoreHistory: Boolean = false,
    loadMoreError: String? = null,
    prependEvent: HistoryPrependEvent = HistoryPrependEvent(),
    scrollToBottomNonce: Int = 0,
    onLoadMoreHistory: (() -> Unit)? = null,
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
    val hasHeader = hasMoreHistory || loadingMoreHistory || loadMoreError != null
    val headerOffset = if (hasHeader) 1 else 0
    // 末尾占位 item 的 index，用来「滚到底」（滚到它 = 最后一条消息底部贴屏幕底）
    val bottomIndex = headerOffset + messages.size

    // 跟随状态：true = 在底部跟随，false = 用户上滑离开底部后停止
    var followBottom by remember { mutableStateOf(true) }
    // 是否显示「回到底部」按钮（用户离开底部后显示）
    var showJumpToBottom by remember { mutableStateOf(false) }
    // 首次进入滚到底之前不触发顶部自动加载，避免未定位时误拉第二页
    var initialScrollDone by remember { mutableStateOf(false) }
    var handledPrependNonce by remember { mutableStateOf(prependEvent.nonce) }
    var prevHasHeader by remember { mutableStateOf(hasHeader) }

    // 本端主动发消息时强制回底并恢复跟随（避免正在看旧页时发消息不吸底）
    LaunchedEffect(scrollToBottomNonce) {
        if (scrollToBottomNonce > 0) {
            followBottom = true
            showJumpToBottom = false
            if (messages.isNotEmpty()) {
                listState.scrollToItem(bottomIndex)
            }
        }
    }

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

    // 区分尾部新消息（滚到底）与顶部插入老消息（按 addedCount + headerDelta 锚定原位置）
    LaunchedEffect(messages.size, prependEvent.nonce) {
        val didPrepend = prependEvent.nonce != handledPrependNonce
        val headerDelta = (if (hasHeader) 1 else 0) - (if (prevHasHeader) 1 else 0)
        prevHasHeader = hasHeader
        if (didPrepend) {
            handledPrependNonce = prependEvent.nonce
            if (prependEvent.addedCount > 0) {
                val targetIndex = (
                    listState.firstVisibleItemIndex + prependEvent.addedCount + headerDelta
                    ).coerceIn(0, bottomIndex)
                listState.scrollToItem(targetIndex, listState.firstVisibleItemScrollOffset)
            }
            followBottom = false
            showJumpToBottom = listState.canScrollForward
        } else if (messages.isNotEmpty()) {
            if (!initialScrollDone || followBottom) {
                listState.scrollToItem(bottomIndex)
                followBottom = true
                showJumpToBottom = false
                initialScrollDone = true
            } else {
                showJumpToBottom = listState.canScrollForward
            }
        } else {
            initialScrollDone = false
        }
    }

    // 滑近顶部自动触发加载更早一页历史消息
    LaunchedEffect(
        listState,
        hasMoreHistory,
        loadingMoreHistory,
        loadMoreError,
        headerOffset,
        initialScrollDone,
        onLoadMoreHistory,
    ) {
        if (!initialScrollDone || !hasMoreHistory || loadingMoreHistory || loadMoreError != null || onLoadMoreHistory == null) {
            return@LaunchedEffect
        }
        snapshotFlow {
            listState.firstVisibleItemIndex <= headerOffset + 1 &&
                (!followBottom || listState.isScrollInProgress)
        }
            .distinctUntilChanged()
            .collect { nearTop ->
                if (nearTop) onLoadMoreHistory()
            }
    }

    // 流式内容增长 → 跟随状态下直接贴底，避免高频 delta 反复取消/重启滚动动画造成卡顿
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
            listState.scrollToItem(bottomIndex)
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
                if (hasHeader) {
                    item(key = "history-header") {
                        HistoryPageHeader(
                            loading = loadingMoreHistory,
                            error = loadMoreError,
                            onLoadMore = onLoadMoreHistory,
                        )
                    }
                }
                items(
                    items = messages,
                    key = { it.id },
                ) { message ->
                    when (message) {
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
        val live = streaming && !message.done
        val split = remember(message.blocks) { splitAssistantTrace(message.blocks) }
        val hasAnyTrace = split.traceBlocks.isNotEmpty() || message.todos.isNotEmpty()
        if (hasAnyTrace || live) {
            RunTraceSection(
                traceKey = message.runId ?: "${message.agentId.orEmpty()}-${message.blocks.size}",
                traceBlocks = split.traceBlocks,
                allBlocks = message.blocks,
                todos = message.todos,
                live = live,
            )
        }
        // 按真实先后顺序渲染：提问卡之后模型继续写出的正文留在卡片下方。
        split.bubbleItems.forEach { item ->
            when (item) {
                is BubbleItem.Text -> TextBlock(item.text, streaming = !message.done)
                is BubbleItem.Question -> QuestionCard(item.block, streaming, onAnswer)
                is BubbleItem.Notice -> NoticeLine(item.text)
            }
        }
        if (message.error != null) {
            Text(
                text = message.error,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.error,
            )
        }
        if (message.done && !hasAnyTrace && split.bubbleItems.isEmpty() && message.error == null) {
            Text(
                text = "（无回复）",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        val forwardText = remember(split.finalText, message.blocks) {
            split.finalText.ifEmpty {
                message.blocks
                    .filterIsInstance<ContentBlock.Text>()
                    .map { it.text.trim() }
                    .filter { it.isNotEmpty() }
                    .joinToString("\n\n")
            }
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

@Composable
private fun HistoryPageHeader(
    loading: Boolean,
    error: String?,
    onLoadMore: (() -> Unit)?,
) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 6.dp),
        contentAlignment = Alignment.Center,
    ) {
        when {
            loading -> Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp)
                Text(
                    text = "正在加载更早消息…",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            error != null -> Text(
                text = "$error，点击重试",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.error,
                modifier = Modifier
                    .clip(RoundedCornerShape(12.dp))
                    .clickable(enabled = onLoadMore != null) { onLoadMore?.invoke() }
                    .padding(horizontal = 12.dp, vertical = 6.dp),
            )
            else -> Text(
                text = "加载更早消息",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier
                    .clip(RoundedCornerShape(12.dp))
                    .clickable(enabled = onLoadMore != null) { onLoadMore?.invoke() }
                    .padding(horizontal = 12.dp, vertical = 6.dp),
            )
        }
    }
}
