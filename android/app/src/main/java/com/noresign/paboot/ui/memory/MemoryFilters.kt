package com.noresign.paboot.ui.memory

import com.noresign.paboot.network.daemon.dto.MemoryItemDto
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

internal data class MemoryGroup(
    val category: String,
    val label: String,
    val items: List<MemoryItemDto>,
)

internal data class MemorySourceFilterOption(
    val id: String,
    val label: String,
    val count: Int,
)

private val MEMORY_GROUPS = listOf(
    "identity" to "身份背景",
    "preference" to "习惯偏好",
    "relationship" to "人物关系",
    "context" to "近期状态",
    "convention" to "编码约定",
    "architecture" to "架构决策",
    "gotcha" to "踩坑记录",
    "workflow" to "工作流程",
)

internal fun categoryLabel(category: String): String =
    MEMORY_GROUPS.firstOrNull { it.first == category }?.second ?: category

internal fun profileModeLabel(mode: String): String = when (mode) {
    "off" -> "不继承全局画像"
    "portable" -> "跨空间共享"
    "full" -> "完整画像"
    else -> "画像 $mode"
}

internal fun shortItemId(id: String): String = id.replace("-", "").take(4)

internal fun authorityLabel(item: MemoryItemDto): String =
    if (item.authority == "user_confirmed") "你已确认" else "自动整理"

internal fun dateLabel(timestamp: Long?): String {
    if (timestamp == null || timestamp <= 0) return "—"
    return SimpleDateFormat("yyyy-MM-dd", Locale.getDefault()).format(Date(timestamp))
}

internal fun memoryBotLabel(item: MemoryItemDto): String? {
    val agentId = item.agentId
    if (agentId.isNullOrBlank()) return null
    val agentName = item.agentName?.trim()
    return if (agentName.isNullOrEmpty()) "Bot" else agentName
}

internal fun buildSourceOptions(
    items: List<MemoryItemDto>,
    selectedSource: String,
): List<MemorySourceFilterOption> {
    val botCounts = LinkedHashMap<String, Pair<String, Int>>()
    var workspaceCount = 0
    var userCount = 0
    for (item in items) {
        if (item.scope == "user") {
            userCount += 1
            continue
        }
        val agentId = item.agentId
        if (agentId.isNullOrBlank()) {
            workspaceCount += 1
        } else {
            val label = memoryBotLabel(item) ?: "Bot"
            val current = botCounts[agentId]
            botCounts[agentId] = if (current == null) label to 1 else current.first to (current.second + 1)
        }
    }
    if (botCounts.isEmpty() && userCount == 0 && selectedSource == "all") return emptyList()
    val result = mutableListOf(MemorySourceFilterOption("all", "全部来源", items.size))
    if (workspaceCount > 0 || selectedSource == "workspace") {
        result.add(MemorySourceFilterOption("workspace", "工作区通用", workspaceCount))
    }
    if (userCount > 0 || selectedSource == "user") {
        result.add(MemorySourceFilterOption("user", "全局个人", userCount))
    }
    botCounts.entries
        .sortedWith(compareByDescending<Map.Entry<String, Pair<String, Int>>> { it.value.second }.thenBy { it.value.first })
        .forEach { (agentId, info) ->
            result.add(MemorySourceFilterOption("agent:$agentId", info.first, info.second))
        }
    return result
}

internal fun matchesSource(item: MemoryItemDto, source: String): Boolean = when {
    source == "all" -> true
    source == "workspace" -> item.scope != "user" && item.agentId.isNullOrBlank()
    source == "user" -> item.scope == "user"
    source.startsWith("agent:") -> item.agentId == source.removePrefix("agent:")
    else -> true
}

internal fun matchesQuery(item: MemoryItemDto, query: String): Boolean {
    if (query.isBlank()) return true
    val needle = query.trim().lowercase()
    val agentName = item.agentName.orEmpty()
    val haystack = buildString {
        append(item.content.lowercase())
        append('\n')
        append(item.topicKey.lowercase())
        if (agentName.isNotEmpty()) {
            append('\n')
            append(agentName.lowercase())
        }
        item.keywords.forEach {
            append('\n')
            append(it.lowercase())
        }
        item.evidence.forEach {
            append('\n')
            append(it.quote.orEmpty().lowercase())
        }
    }
    return haystack.contains(needle)
}

internal fun grouped(
    items: List<MemoryItemDto>,
    query: String,
    sourceFilter: String = "all",
): List<MemoryGroup> =
    MEMORY_GROUPS.mapNotNull { (category, label) ->
        val rows = items
            .filter {
                it.category == category &&
                    matchesSource(it, sourceFilter) &&
                    matchesQuery(it, query)
            }
            .sortedWith(
                compareByDescending<MemoryItemDto> { it.authority == "user_confirmed" }
                    .thenByDescending { it.importance }
                    .thenByDescending { it.updatedAt },
            )
        if (rows.isEmpty()) null else MemoryGroup(category, label, rows)
    }
