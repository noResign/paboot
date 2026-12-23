package com.noresign.paboot.ui.chat

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Remove
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.noresign.paboot.model.chat.AssistantSegment
import com.noresign.paboot.model.chat.ContentBlock
import com.noresign.paboot.model.chat.TodoItem
import com.noresign.paboot.model.chat.describeToolGroup
import com.noresign.paboot.model.chat.describeTraceSummary
import com.noresign.paboot.model.chat.segmentBlocks
import com.noresign.paboot.ui.markdown.rememberSourceOrderedListHandler
import com.noresign.paboot.ui.theme.CodeBody
import com.noresign.paboot.ui.theme.LocalSemanticColors
import com.mikepenz.markdown.compose.LocalMarkdownColors
import com.mikepenz.markdown.compose.LocalMarkdownDimens
import com.mikepenz.markdown.compose.LocalOrderedListHandler
import com.mikepenz.markdown.compose.components.MarkdownComponentModel
import com.mikepenz.markdown.compose.components.markdownComponents
import com.mikepenz.markdown.m3.Markdown
import com.mikepenz.markdown.m3.markdownColor
import com.mikepenz.markdown.m3.markdownTypography
import com.mikepenz.markdown.model.markdownAnimations
import com.mikepenz.markdown.utils.buildMarkdownAnnotatedString
import kotlinx.coroutines.delay
import org.intellij.markdown.flavours.gfm.GFMElementTypes
import org.intellij.markdown.flavours.gfm.GFMTokenTypes

@Composable
internal fun TextBlock(text: String, streaming: Boolean) {
    // 全程都用 Markdown 渲染：流式期间若先纯文本、结束再排版，会在结束时整体重排"闪一下"。
    // 流式期间正文每帧都在变，按 ~64ms 采样，既保持顺滑体感又限制 Markdown 的重解析频率。
    val content = if (streaming) rememberSampledText(text) else text
    // 自定义表格组件；remember 住，避免每次重组都新建 MarkdownComponents 连累整棵树重组
    val components = remember { markdownComponents(table = { model -> ChatMarkdownTable(model) }) }

    Surface(
        shape = RoundedCornerShape(16.dp),
        // 设计规范：助手气泡用 surface（白）；代码/表格才用 code-bg
        color = MaterialTheme.colorScheme.surface,
        border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.fillMaxWidth(),
    ) {
        // 库默认把有序列表重新从 1 编号；这个 handler 回显源码里的序号。
        val orderedListHandler = rememberSourceOrderedListHandler()
        CompositionLocalProvider(LocalOrderedListHandler provides orderedListHandler) {
            Markdown(
                content = content,
                colors = chatMarkdownColors(),
                typography = chatMarkdownTypography(),
                // 默认会给内容挂 animateContentSize()，流式下每 200ms 触发一次尺寸动画，看起来一直在闪
                animations = markdownAnimations(animateTextSize = { this }),
                components = components,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 10.dp),
            )
        }
    }
}

/** Markdown 配色：跟随设计 token（链接/行内代码主色，代码与表格用 code-bg）。 */
@Composable
private fun chatMarkdownColors() = markdownColor(
    text = MaterialTheme.colorScheme.onSurface,
    codeText = MaterialTheme.colorScheme.onSurface,
    inlineCodeText = MaterialTheme.colorScheme.primary,
    linkText = MaterialTheme.colorScheme.primary,
    codeBackground = MaterialTheme.colorScheme.surfaceVariant,
    inlineCodeBackground = MaterialTheme.colorScheme.surfaceVariant,
    dividerColor = MaterialTheme.colorScheme.outlineVariant,
    tableText = MaterialTheme.colorScheme.onSurface,
    tableBackground = MaterialTheme.colorScheme.surfaceVariant,
)

/** 聊天气泡里的 Markdown 排版：默认 h1 是 displayLarge(57sp)，手机上大得离谱，压到正文量级。
 *  h1/h2 = 正文色加粗；h3 及以下 = 主色青绿。 */
@Composable
private fun chatMarkdownTypography() = markdownTypography(
    h1 = MaterialTheme.typography.titleMedium.copy(
        color = MaterialTheme.colorScheme.onSurface,
        fontWeight = FontWeight.Bold,
    ),
    h2 = MaterialTheme.typography.titleMedium.copy(
        color = MaterialTheme.colorScheme.onSurface,
        fontWeight = FontWeight.Bold,
    ),
    h3 = MaterialTheme.typography.titleSmall.copy(color = MaterialTheme.colorScheme.primary),
    h4 = MaterialTheme.typography.bodyMedium.copy(
        color = MaterialTheme.colorScheme.primary,
        fontWeight = FontWeight.SemiBold,
    ),
    h5 = MaterialTheme.typography.bodyMedium.copy(
        color = MaterialTheme.colorScheme.primary,
        fontWeight = FontWeight.SemiBold,
    ),
    h6 = MaterialTheme.typography.bodyMedium.copy(
        color = MaterialTheme.colorScheme.primary,
        fontWeight = FontWeight.SemiBold,
    ),
    text = MaterialTheme.typography.bodyMedium,
    paragraph = MaterialTheme.typography.bodyMedium,
    ordered = MaterialTheme.typography.bodyMedium,
    bullet = MaterialTheme.typography.bodyMedium,
    list = MaterialTheme.typography.bodyMedium,
    code = CodeBody,
    inlineCode = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace),
    quote = MaterialTheme.typography.bodyMedium,
    link = MaterialTheme.typography.bodyMedium.copy(
        color = MaterialTheme.colorScheme.primary,
        textDecoration = TextDecoration.Underline,
    ),
)

/** 每 [intervalMs] 采样一次最新文本；流式期间用它限制 Markdown 的解析频率。 */
@Composable
private fun rememberSampledText(text: String, intervalMs: Long = 64L): String {
    val latest = rememberUpdatedState(text)
    val sampled by produceState(initialValue = text) {
        while (true) {
            delay(intervalMs)
            val current = latest.value
            if (value != current) value = current
        }
    }
    return sampled
}

/**
 * 内嵌在每条助手回复顶部的可折叠运行轨迹与步骤卡片（对齐桌面端 `RunTrace`）：
 * - 已完成的 run 默认收起为一行摘要（含步骤进度环与 `done/total 步`）；
 * - 运行中若存在步骤清单，自动展开步骤卡片实时刷新，结束后自动收起。
 */
@Composable
internal fun RunTraceSection(
    traceKey: String,
    traceBlocks: List<ContentBlock>,
    allBlocks: List<ContentBlock>,
    todos: List<TodoItem>,
    live: Boolean,
) {
    var userExpanded by remember(traceKey) { mutableStateOf<Boolean?>(null) }
    val hasSteps = todos.isNotEmpty()
    val completedSteps = todos.count { it.status == "completed" }
    val expandable = traceBlocks.isNotEmpty() || hasSteps
    val open = expandable && (userExpanded ?: false)
    val showStepsCard = hasSteps && (open || (live && userExpanded != false))
    val showTraceTree = open && traceBlocks.isNotEmpty()
    val expandedVisually = open || showStepsCard
    val summary = remember(live, traceBlocks, allBlocks) {
        describeTraceSummary(live, traceBlocks, allBlocks)
    }

    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier
                .clip(RoundedCornerShape(6.dp))
                .then(
                    if (expandable) {
                        Modifier.clickable {
                            userExpanded = if (open) {
                                false
                            } else if (showStepsCard && traceBlocks.isEmpty()) {
                                false
                            } else {
                                true
                            }
                        }
                    } else {
                        Modifier
                    },
                )
                .padding(horizontal = 4.dp, vertical = 3.dp),
        ) {
            if (live) {
                CircularProgressIndicator(
                    modifier = Modifier.size(12.dp),
                    strokeWidth = 1.75.dp,
                    color = MaterialTheme.colorScheme.primary,
                )
            }
            Text(
                text = summary,
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (expandable) {
                Text(
                    text = if (expandedVisually) "▾" else "▸",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (hasSteps) {
                TraceStepsPill(done = completedSteps, total = todos.size)
            }
        }

        if (showStepsCard) {
            TraceStepsCard(todos = todos)
        }

        if (showTraceTree) {
            val hairline = MaterialTheme.colorScheme.outlineVariant
            val segments = remember(traceBlocks) { segmentBlocks(traceBlocks) }
            Column(
                verticalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 6.dp)
                    .drawBehind {
                        drawLine(
                            color = hairline,
                            start = Offset(0f, 0f),
                            end = Offset(0f, size.height),
                            strokeWidth = 1.dp.toPx(),
                        )
                    }
                    .padding(start = 12.dp)
                    .heightIn(max = 320.dp)
                    .verticalScroll(rememberScrollState()),
            ) {
                segments.forEach { segment ->
                    when (segment) {
                        is AssistantSegment.Thinking -> ThinkingBlock(active = segment.active)
                        is AssistantSegment.Text -> Text(
                            text = segment.text,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        is AssistantSegment.ToolGroup -> ToolGroupView(segment.tools)
                        is AssistantSegment.Question, is AssistantSegment.Notice -> Unit
                    }
                }
            }
        }
    }
}

@Composable
private fun TraceStepsPill(done: Int, total: Int) {
    val ratio = if (total > 0) (done.toFloat() / total.toFloat()).coerceIn(0f, 1f) else 0f
    val allDone = total > 0 && done >= total
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
        modifier = Modifier.padding(start = 2.dp),
    ) {
        CircularProgressIndicator(
            progress = { ratio },
            modifier = Modifier.size(13.dp),
            strokeWidth = 1.75.dp,
            color = if (allDone) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
            trackColor = MaterialTheme.colorScheme.outlineVariant,
        )
        Text(
            text = "$done/$total 步",
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.Medium,
            color = if (allDone) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
        )
    }
}

@Composable
private fun TraceStepsCard(todos: List<TodoItem>) {
    Surface(
        shape = RoundedCornerShape(12.dp),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            verticalArrangement = Arrangement.spacedBy(7.dp),
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(max = 220.dp)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 12.dp, vertical = 10.dp),
        ) {
            todos.forEach { item ->
                val done = item.status == "completed"
                val active = item.status == "in_progress"
                Row(
                    verticalAlignment = Alignment.Top,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .padding(top = 2.dp)
                            .size(15.dp),
                    ) {
                        when {
                            done -> Box(
                                contentAlignment = Alignment.Center,
                                modifier = Modifier
                                    .size(14.dp)
                                    .border(1.dp, MaterialTheme.colorScheme.onSurfaceVariant, CircleShape),
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.Check,
                                    contentDescription = "已完成",
                                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.size(10.dp),
                                )
                            }
                            active -> Row(horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                                Box(
                                    Modifier
                                        .size(width = 2.dp, height = 8.dp)
                                        .clip(RoundedCornerShape(1.dp))
                                        .background(MaterialTheme.colorScheme.onSurface),
                                )
                                Box(
                                    Modifier
                                        .size(width = 2.dp, height = 8.dp)
                                        .clip(RoundedCornerShape(1.dp))
                                        .background(MaterialTheme.colorScheme.onSurface),
                                )
                            }
                            else -> Box(
                                modifier = Modifier
                                    .size(14.dp)
                                    .border(1.dp, MaterialTheme.colorScheme.onSurfaceVariant, CircleShape),
                            )
                        }
                    }
                    Text(
                        text = item.content,
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = if (active) FontWeight.Medium else FontWeight.Normal,
                        color = if (done) {
                            MaterialTheme.colorScheme.onSurfaceVariant
                        } else {
                            MaterialTheme.colorScheme.onSurface
                        },
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }
    }
}

/**
 * 思考卡片。正文不下发，卡片只是一行状态：思考中转圈，结束后停止。
 * 没有内容可展开，所以不可点击。
 */
@Composable
internal fun ThinkingBlock(active: Boolean) {
    val thinkingColor = LocalSemanticColors.current.thinking
    Surface(
        shape = RoundedCornerShape(8.dp),
        color = MaterialTheme.colorScheme.surface,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(7.dp),
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 10.dp),
        ) {
            if (active) {
                CircularProgressIndicator(
                    modifier = Modifier.size(14.dp),
                    strokeWidth = 2.dp,
                    color = thinkingColor,
                )
            }
            Text(
                text = if (active) "思考中" else "思考",
                style = MaterialTheme.typography.labelSmall,
                color = thinkingColor,
            )
        }
    }
}

/**
 * 连续的工具调用折成一行。一个 run 常打十几个调用，每张卡各自展开会把真正的回答挤出屏幕。
 */
@Composable
internal fun ToolGroupView(tools: List<ContentBlock.ToolUse>) {
    var expanded by remember { mutableStateOf(false) }
    val running = tools.count { it.running }
    val failed = tools.count { it.isError }
    val interrupted = tools.count { it.interrupted }
    val status = buildList {
        if (running > 0) add("$running 个运行中")
        if (failed > 0) add("$failed 个失败")
        if (interrupted > 0) add("$interrupted 个中断")
    }.joinToString(" · ")

    Surface(
        shape = RoundedCornerShape(12.dp),
        color = MaterialTheme.colorScheme.surface,
        border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(12.dp)) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.fillMaxWidth().clickable { expanded = !expanded },
            ) {
                Text(
                    text = if (expanded) "▾" else "▸",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(modifier = Modifier.width(8.dp))
                Text(
                    text = describeToolGroup(tools),
                    style = MaterialTheme.typography.titleSmall,
                    modifier = Modifier.weight(1f),
                )
                if (status.isNotEmpty()) {
                    Text(
                        text = status,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                }
                Text(
                    text = if (expanded) "收起" else "展开",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.primary,
                )
            }
            if (expanded) {
                Spacer(modifier = Modifier.height(8.dp))
                Column(
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 320.dp)
                        .verticalScroll(rememberScrollState()),
                ) {
                    tools.forEach { ToolCardView(it) }
                }
            }
        }
    }
}

@Composable
internal fun ToolCardView(card: ContentBlock.ToolUse) {
    var expanded by remember { mutableStateOf(false) }
    Surface(
        shape = RoundedCornerShape(12.dp),
        color = MaterialTheme.colorScheme.surface,
        border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.fillMaxWidth().clickable { expanded = !expanded },
    ) {
        Column(modifier = Modifier.padding(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                when {
                    card.running -> CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp)
                    // 「中断」（run 结束了工具还没返回）不是「失败」：没结果不代表出错
                    card.interrupted -> Icon(
                        Icons.Rounded.Remove,
                        contentDescription = "已中断",
                        tint = LocalSemanticColors.current.warning,
                        modifier = Modifier.size(16.dp),
                    )
                    card.isError -> Icon(
                        Icons.Rounded.Close,
                        contentDescription = "失败",
                        tint = MaterialTheme.colorScheme.error,
                        modifier = Modifier.size(16.dp),
                    )
                    else -> Icon(
                        Icons.Rounded.Check,
                        contentDescription = "完成",
                        tint = LocalSemanticColors.current.success,
                        modifier = Modifier.size(16.dp),
                    )
                }
                Spacer(modifier = Modifier.width(8.dp))
                Text(
                    text = card.name,
                    style = MaterialTheme.typography.titleSmall,
                    modifier = Modifier.weight(1f),
                )
                Text(
                    text = if (expanded) "收起" else "展开",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (expanded) {
                if (card.input != null) {
                    Spacer(modifier = Modifier.height(8.dp))
                    CodeBlock(card.input.toString())
                }
                if (!card.result.isNullOrBlank()) {
                    Spacer(modifier = Modifier.height(8.dp))
                    CodeBlock(card.result)
                } else if (card.interrupted) {
                    Spacer(modifier = Modifier.height(8.dp))
                    Text(
                        text = "已中断，未返回结果",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}

@Composable
internal fun CodeBlock(text: String) {
    Surface(
        shape = RoundedCornerShape(6.dp),
        color = MaterialTheme.colorScheme.surfaceVariant,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Box(modifier = Modifier.fillMaxWidth().heightIn(max = 200.dp)) {
            Text(
                text = text,
                style = CodeBody,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(8.dp)
                    .verticalScroll(rememberScrollState()),
            )
        }
    }
}

/**
 * 自定义表格组件：库默认的单元格是单行 + 省略号（长内容只剩 "…"），
 * 这里改成按列宽换行、列宽固定以便各行列对齐、整表可横向滚动。
 * 超长内容默认收起到 [COLLAPSED_CELL_LINES] 行，点单元格展开全文、再点收起。
 */
@Composable
private fun ChatMarkdownTable(model: MarkdownComponentModel) {
    val content = model.content
    val baseStyle = model.typography.text

    Surface(
        color = LocalMarkdownColors.current.tableBackground,
        shape = RoundedCornerShape(LocalMarkdownDimens.current.tableCornerSize),
    ) {
        Column(modifier = Modifier.horizontalScroll(rememberScrollState())) {
            model.node.children.forEach { section ->
                when (section.type) {
                    GFMElementTypes.HEADER, GFMElementTypes.ROW -> {
                        val header = section.type == GFMElementTypes.HEADER
                        Row(
                            modifier = if (header) {
                                // 表头用 primary-subtle 底色，和正文行区分开
                                Modifier.background(MaterialTheme.colorScheme.primaryContainer)
                            } else {
                                Modifier
                            },
                        ) {
                            section.children.forEach { cell ->
                                if (cell.type != GFMTokenTypes.CELL) return@forEach
                                ChatMarkdownTableCell(
                                    text = content.buildMarkdownAnnotatedString(cell, baseStyle),
                                    style = if (header) {
                                        baseStyle.copy(fontWeight = FontWeight.Bold)
                                    } else {
                                        baseStyle
                                    },
                                    color = if (header) {
                                        MaterialTheme.colorScheme.onPrimaryContainer
                                    } else {
                                        LocalMarkdownColors.current.tableText
                                    },
                                )
                            }
                        }
                    }
                    GFMTokenTypes.TABLE_SEPARATOR -> HorizontalDivider(
                        color = MaterialTheme.colorScheme.outlineVariant,
                    )
                }
            }
        }
    }
}

/** 收起状态下单元格显示的行数。 */
private const val COLLAPSED_CELL_LINES = 4

/**
 * 单元格文本：默认收起到 [COLLAPSED_CELL_LINES] 行（超出的末尾显示 "…"），
 * 点一下展开全文、再点收起。只有确实溢出的单元格才可点，短文本不劫持点击。
 */
@Composable
private fun ChatMarkdownTableCell(
    text: AnnotatedString,
    style: TextStyle,
    color: Color,
) {
    var expanded by remember { mutableStateOf(false) }
    var overflowed by remember { mutableStateOf(false) }
    val dimens = LocalMarkdownDimens.current

    Text(
        text = text,
        style = style,
        color = color,
        maxLines = if (expanded) Int.MAX_VALUE else COLLAPSED_CELL_LINES,
        overflow = TextOverflow.Ellipsis,
        // 只在收起时重新测量：展开后 hasVisualOverflow 必然为 false，会把可点状态判丢
        onTextLayout = { if (!expanded) overflowed = it.hasVisualOverflow },
        modifier = Modifier
            .width(dimens.tableCellWidth)
            .then(
                if (overflowed) {
                    Modifier.clickable(onClickLabel = if (expanded) "收起" else "展开") {
                        expanded = !expanded
                    }
                } else {
                    Modifier
                },
            )
            .padding(dimens.tableCellPadding),
    )
}
