package com.noresign.paboot.model.chat

/**
 * 助手消息里的一段渲染单元。连续的工具调用合成一个 [ToolGroup]——一个 run 常在两句正文之间
 * 打十几个工具调用，逐张卡片渲染会把正文埋掉。断组点是真正插入的正文/提问，不是计时器。
 */
sealed interface AssistantSegment {
    data class Text(val text: String) : AssistantSegment

    data class Thinking(val active: Boolean) : AssistantSegment

    data class ToolGroup(val tools: List<ContentBlock.ToolUse>) : AssistantSegment

    data class Question(val block: ContentBlock.Question) : AssistantSegment

    data class Notice(val text: String) : AssistantSegment
}

/** 把扁平的 blocks 折成段：相邻 ToolUse 归为一组，Text/Thinking/Question 断组。 */
fun segmentBlocks(blocks: List<ContentBlock>): List<AssistantSegment> {
    val segments = mutableListOf<AssistantSegment>()
    val group = mutableListOf<ContentBlock.ToolUse>()

    fun flush() {
        if (group.isEmpty()) return
        segments += AssistantSegment.ToolGroup(group.toList())
        group.clear()
    }

    for (block in blocks) {
        when (block) {
            is ContentBlock.ToolUse -> group += block
            is ContentBlock.Text -> {
                flush()
                segments += AssistantSegment.Text(block.text)
            }
            is ContentBlock.Thinking -> {
                flush()
                segments += AssistantSegment.Thinking(block.active)
            }
            is ContentBlock.Question -> {
                flush()
                segments += AssistantSegment.Question(block)
            }
            is ContentBlock.Notice -> {
                flush()
                segments += AssistantSegment.Notice(block.text)
            }
        }
    }
    flush()
    return segments
}

/** `12 个工具调用 · Write, Bash, Read…` */
fun describeToolGroup(tools: List<ContentBlock.ToolUse>): String {
    val names = mutableListOf<String>()
    for (tool in tools) if (tool.name !in names) names += tool.name
    val shown = names.take(3).joinToString(", ")
    val suffix = if (names.size > 3) "…" else ""
    return "${tools.size} 个工具调用 · $shown$suffix"
}

/**
 * 与桌面端 `splitAssistantContent` 一致的执行轨迹拆分：
 * - 最后一个思考/工具块之后的最终正文留在气泡外作为回答主体；
 * - 之前的思考、工具调用与过程说明归入可折叠的运行轨迹；
 * - 提问卡（Question）与系统提示（Notice）始终展示在气泡外，不被折叠遮住；
 * - `bubbleItems` 保持气泡内的真实先后顺序（对齐桌面端 `outsideItems`）。
 */
data class AssistantTraceSplit(
    val traceBlocks: List<ContentBlock>,
    val finalText: String,
    val outsideBlocks: List<ContentBlock>,
    val bubbleItems: List<BubbleItem>,
)

fun splitAssistantTrace(blocks: List<ContentBlock>): AssistantTraceSplit {
    var lastWorkIdx = -1
    blocks.forEachIndexed { idx, block ->
        if (block is ContentBlock.Thinking || block is ContentBlock.ToolUse) {
            lastWorkIdx = idx
        }
    }
    val traceBlocks = mutableListOf<ContentBlock>()
    val outsideBlocks = mutableListOf<ContentBlock>()
    val bubbleItems = mutableListOf<BubbleItem>()
    val finalParts = mutableListOf<String>()

    blocks.forEachIndexed { idx, block ->
        when (block) {
            is ContentBlock.Question -> {
                outsideBlocks += block
                bubbleItems += BubbleItem.Question(block)
            }
            is ContentBlock.Notice -> {
                outsideBlocks += block
                bubbleItems += BubbleItem.Notice(block.text)
            }
            is ContentBlock.Text -> {
                if (idx > lastWorkIdx) {
                    if (block.text.isNotBlank()) {
                        bubbleItems += BubbleItem.Text(block.text)
                        finalParts += block.text
                    }
                } else if (block.text.isNotBlank()) {
                    traceBlocks += block
                }
            }
            is ContentBlock.Thinking, is ContentBlock.ToolUse -> traceBlocks += block
        }
    }
    return AssistantTraceSplit(
        traceBlocks = traceBlocks,
        finalText = finalParts.joinToString("\n\n").trim(),
        outsideBlocks = outsideBlocks,
        bubbleItems = bubbleItems,
    )
}

/** 运行轨迹折叠行的摘要文案（对齐桌面端 `describeTraceHeader`）。 */
fun describeTraceSummary(
    live: Boolean,
    traceBlocks: List<ContentBlock>,
    allBlocks: List<ContentBlock>,
): String {
    if (live) {
        val activeTool = allBlocks.filterIsInstance<ContentBlock.ToolUse>().lastOrNull { it.running }
        if (activeTool != null) return "正在调用 ${activeTool.name}…"
        val activeThinking = allBlocks.filterIsInstance<ContentBlock.Thinking>().any { it.active }
        if (activeThinking) return "思考中…"
        val hasText = allBlocks.any { it is ContentBlock.Text && it.text.isNotBlank() }
        if (hasText) return "正在生成回答…"
        return "处理中…"
    }
    val tools = traceBlocks.filterIsInstance<ContentBlock.ToolUse>()
    val hadThinking = traceBlocks.any { it is ContentBlock.Thinking }
    return when {
        tools.isNotEmpty() && hadThinking -> "已思考并执行 ${tools.size} 个工具"
        tools.isNotEmpty() -> "已执行 ${tools.size} 个工具"
        hadThinking -> "已完成思考"
        else -> "执行过程"
    }
}
