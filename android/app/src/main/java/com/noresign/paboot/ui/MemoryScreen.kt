package com.noresign.paboot.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.ExpandLess
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.Person
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import com.noresign.paboot.network.daemon.dto.AgentProfileDto
import com.noresign.paboot.network.daemon.dto.MemoryBriefDto
import com.noresign.paboot.network.daemon.dto.MemoryEpisodeDto
import com.noresign.paboot.network.daemon.dto.MemoryItemDto
import com.noresign.paboot.network.daemon.dto.MemoryStatusDto
import com.noresign.paboot.network.daemon.dto.WorkspaceMemoryDto
import com.noresign.paboot.viewmodel.MemoryUiState
import com.noresign.paboot.viewmodel.MemoryViewModel
import kotlinx.coroutines.delay
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private data class MemoryGroup(
    val category: String,
    val label: String,
    val items: List<MemoryItemDto>,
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

private fun categoryLabel(category: String): String =
    MEMORY_GROUPS.firstOrNull { it.first == category }?.second ?: category

private fun profileModeLabel(mode: String): String = when (mode) {
    "off" -> "不继承全局画像"
    "portable" -> "跨空间共享"
    "full" -> "完整画像"
    else -> "画像 $mode"
}

private fun shortItemId(id: String): String = id.replace("-", "").take(4)

private fun authorityLabel(item: MemoryItemDto): String =
    if (item.authority == "user_confirmed") "你已确认" else "自动整理"

private fun dateLabel(timestamp: Long?): String {
    if (timestamp == null || timestamp <= 0) return "—"
    return SimpleDateFormat("yyyy-MM-dd", Locale.getDefault()).format(Date(timestamp))
}

private data class MemorySourceFilterOption(
    val id: String,
    val label: String,
    val count: Int,
)

private fun memoryBotLabel(item: MemoryItemDto): String? {
    val agentId = item.agentId
    if (agentId.isNullOrBlank()) return null
    val agentName = item.agentName?.trim()
    return if (agentName.isNullOrEmpty()) "Bot" else agentName
}

private fun buildSourceOptions(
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

private fun matchesSource(item: MemoryItemDto, source: String): Boolean = when {
    source == "all" -> true
    source == "workspace" -> item.scope != "user" && item.agentId.isNullOrBlank()
    source == "user" -> item.scope == "user"
    source.startsWith("agent:") -> item.agentId == source.removePrefix("agent:")
    else -> true
}

private fun matchesQuery(item: MemoryItemDto, query: String): Boolean {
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

private fun grouped(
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
                    .thenByDescending { it.updatedAt }
            )
        if (rows.isEmpty()) null else MemoryGroup(category, label, rows)
    }

/** Memory v2：L1 核心画像预览、L3 会话足迹、L2 分组记忆列表与详情 sheet。 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MemoryScreen(
    workspaceId: String,
    onBack: () -> Unit,
    viewModel: MemoryViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val busy by viewModel.busy.collectAsStateWithLifecycle()
    val message by viewModel.message.collectAsStateWithLifecycle()

    var editing by remember { mutableStateOf<MemoryItemDto?>(null) }
    var editContent by remember { mutableStateOf("") }
    var editKeywords by remember { mutableStateOf("") }
    var forgetting by remember { mutableStateOf<MemoryItemDto?>(null) }
    var selected by remember { mutableStateOf<MemoryItemDto?>(null) }
    var query by remember { mutableStateOf("") }
    var selectedSource by remember { mutableStateOf("all") }
    var collapsed by remember { mutableStateOf(setOf<String>()) }
    var briefExpanded by remember { mutableStateOf(false) }

    // 关闭记忆后仍可查看与忘记（清理不该被开关挡住），编辑这类写入在服务端会
    // 返回 memory_not_enabled，这里同步置灰，避免点了才报错。
    val writesEnabled = (state as? MemoryUiState.Content)?.settings?.enabled != false

    LaunchedEffect(workspaceId) { viewModel.load(workspaceId) }
    LaunchedEffect(message) {
        if (message != null) {
            delay(2600)
            viewModel.clearMessage()
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("记忆") },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                    }
                },
            )
        },
    ) { padding ->
        when (val current = state) {
            is MemoryUiState.Loading -> Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                CircularProgressIndicator()
                Spacer(modifier = Modifier.size(12.dp))
                Text(
                    "加载记忆…",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            is MemoryUiState.Error -> Surface(
                modifier = Modifier
                    .padding(padding)
                    .padding(20.dp),
                shape = RoundedCornerShape(14.dp),
                color = MaterialTheme.colorScheme.errorContainer,
            ) {
                Text(
                    current.message,
                    modifier = Modifier.padding(16.dp),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onErrorContainer,
                )
            }

            is MemoryUiState.Content -> {
                val sourceOptions = remember(current.items, selectedSource) {
                    buildSourceOptions(current.items, selectedSource)
                }
                val groups = remember(current.items, query, selectedSource) {
                    grouped(current.items, query, selectedSource)
                }
                LazyColumn(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(padding),
                    contentPadding = PaddingValues(start = 20.dp, top = 12.dp, end = 20.dp, bottom = 28.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    message?.let {
                        item(key = "notice") { NoticeBanner(it) }
                    }
                    item(key = "status") { StatusCard(current.status, current.items.size) }
                    item(key = "settings") { MemorySettingsCard(current.settings) }
                    if (current.settings?.enabled == false) {
                        item(key = "disabled-hint") {
                            Text(
                                "记忆未启用：不再捕获与注入，已有记忆仍可查看和忘记；编辑等写入需先在桌面端启用。",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                    val showBriefCard =
                        current.brief?.markdown?.isNotBlank() == true ||
                            (current.briefAgentId != null && current.bots.isNotEmpty())
                    if (showBriefCard) {
                        item(key = "brief") {
                            MemoryBriefCard(
                                brief = current.brief,
                                bots = current.bots,
                                selectedAgentId = current.briefAgentId,
                                expanded = briefExpanded,
                                onToggle = { briefExpanded = !briefExpanded },
                                onSelectAgent = { viewModel.selectBriefAgent(it) },
                            )
                        }
                    }
                    if (current.episodes.isNotEmpty()) {
                        item(key = "episodes") {
                            MemoryEpisodesCard(current.episodes.take(6))
                        }
                    }
                    item(key = "search") {
                        SearchField(query = query, onQueryChange = { query = it })
                    }
                    if (sourceOptions.size > 1) {
                        item(key = "source-filter") {
                            SourceFilterRow(
                                options = sourceOptions,
                                selected = selectedSource,
                                onSelect = { next ->
                                    selectedSource = if (next == selectedSource && next != "all") "all" else next
                                },
                            )
                        }
                    }

                    if (current.items.isEmpty()) {
                        item(key = "empty") {
                            EmptyState(
                                icon = Icons.Rounded.Person,
                                title = "还没有记忆",
                                hint = "在已启用记忆的工作区正常聊天即可，消息会在后台自动归纳。",
                            )
                        }
                    } else if (groups.isEmpty()) {
                        item(key = "no-match") {
                            EmptyState(
                                icon = Icons.Rounded.Search,
                                title = "没有匹配的记忆",
                                hint = "换一个内容、关键词或来源原话里的词试试。",
                            )
                        }
                    }

                    groups.forEach { group ->
                        val isCollapsed = collapsed.contains(group.category)
                        item(key = "header-${group.category}") {
                            GroupHeader(
                                label = group.label,
                                count = group.items.size,
                                collapsed = isCollapsed,
                                onToggle = {
                                    collapsed = if (isCollapsed) {
                                        collapsed - group.category
                                    } else {
                                        collapsed + group.category
                                    }
                                },
                            )
                        }
                        if (!isCollapsed) {
                            item(key = "group-${group.category}") {
                                GroupCard(
                                    items = group.items,
                                    currentScope = "workspace:$workspaceId",
                                ) { selected = it }
                            }
                        }
                    }
                }
            }
        }
    }

    selected?.let { item ->
        ModalBottomSheet(
            onDismissRequest = { selected = null },
            containerColor = MaterialTheme.colorScheme.surface,
        ) {
            MemoryDetail(
                item = item,
                writesEnabled = writesEnabled,
                onEdit = {
                    selected = null
                    editing = item
                    editContent = item.content
                    editKeywords = item.keywords.joinToString(", ")
                },
                onForget = {
                    selected = null
                    forgetting = item
                },
                busy = busy,
            )
        }
    }

    editing?.let { item ->
        AlertDialog(
            onDismissRequest = { editing = null },
            title = { Text("编辑记忆") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        value = editContent,
                        onValueChange = { editContent = it },
                        modifier = Modifier.fillMaxWidth(),
                        label = { Text("内容") },
                        shape = RoundedCornerShape(12.dp),
                    )
                    OutlinedTextField(
                        value = editKeywords,
                        onValueChange = { editKeywords = it },
                        modifier = Modifier.fillMaxWidth(),
                        label = { Text("检索关键词（逗号分隔）") },
                        shape = RoundedCornerShape(12.dp),
                    )
                    Text(
                        "保存后这条记忆标记为「你已确认」，自动抽取不会覆盖。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            },
            confirmButton = {
                Button(
                    enabled = !busy && editContent.isNotBlank(),
                    shape = RoundedCornerShape(10.dp),
                    onClick = {
                        viewModel.update(item.id, editContent.trim(), editKeywords)
                        editing = null
                    },
                ) { Text("保存") }
            },
            dismissButton = {
                TextButton(onClick = { editing = null }) { Text("取消") }
            },
        )
    }

    forgetting?.let { item ->
        AlertDialog(
            onDismissRequest = { forgetting = null },
            title = { Text("忘记这条记忆？") },
            text = { Text("会归档这条记忆，并阻止后续从相同主题或原话重新抽取。") },
            confirmButton = {
                Button(
                    enabled = !busy,
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = MaterialTheme.colorScheme.error,
                        contentColor = MaterialTheme.colorScheme.onError,
                    ),
                    onClick = {
                        viewModel.forget(item.id)
                        forgetting = null
                    },
                ) { Text("确认忘记") }
            },
            dismissButton = {
                TextButton(onClick = { forgetting = null }) { Text("取消") }
            },
        )
    }
}

@Composable
private fun NoticeBanner(text: String) {
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(12.dp),
        color = MaterialTheme.colorScheme.primaryContainer,
    ) {
        Text(
            text,
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onPrimaryContainer,
        )
    }
}

@Composable
private fun StatusCard(status: MemoryStatusDto?, totalItems: Int) {
    val enabled = status?.enabled != false
    val model = status?.extractionModel
    val modelAvailable = status?.modelAvailable == true && model != null
    val pending = status?.pendingSources ?: 0
    val statusTitle = when {
        status == null -> "状态暂不可用"
        !enabled -> "未开启"
        modelAvailable -> "自动整理中"
        model != null -> "模型不可用"
        else -> "未配置记忆模型"
    }
    val statusDetail = when {
        status == null -> "列表仍可浏览，稍后重新进入可重试。"
        !enabled -> "记忆默认关闭，不记录原话也不后台整理；可在桌面端开启。"
        modelAvailable -> "$model · 已记 $totalItems 条"
        model != null -> "$model 不可用，当前不记录待整理原话；请检查 Provider 配置。"
        else -> "当前不记录待整理原话；在「设置 → 模型 Provider」选择记忆模型后自动整理。"
    }
    val statusColor = when {
        status == null -> MaterialTheme.colorScheme.onSurfaceVariant
        !enabled -> MaterialTheme.colorScheme.onSurfaceVariant
        modelAvailable -> MaterialTheme.colorScheme.primary
        model != null -> MaterialTheme.colorScheme.tertiary
        else -> MaterialTheme.colorScheme.onSurfaceVariant
    }

    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Row(
            modifier = Modifier.padding(16.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(42.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(MaterialTheme.colorScheme.primaryContainer),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    Icons.Rounded.Person,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onPrimaryContainer,
                    modifier = Modifier.size(21.dp),
                )
            }
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                ) {
                    Text("长期记忆", style = MaterialTheme.typography.titleMedium)
                    Box(
                        modifier = Modifier
                            .size(6.dp)
                            .clip(CircleShape)
                            .background(statusColor),
                    )
                    Text(
                        statusTitle,
                        style = MaterialTheme.typography.labelSmall,
                        color = statusColor,
                    )
                }
                Text(
                    statusDetail,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (pending > 0) {
                Text(
                    "$pending 待整理",
                    modifier = Modifier
                        .background(MaterialTheme.colorScheme.surfaceVariant, CircleShape)
                        .padding(horizontal = 9.dp, vertical = 4.dp),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun MemorySettingsCard(settings: WorkspaceMemoryDto?) {
    if (settings == null) return
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text("记忆设置（只读）", style = MaterialTheme.typography.titleSmall)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    if (settings.enabled) "已启用" else "未启用",
                    style = MaterialTheme.typography.labelMedium,
                    color = if (settings.enabled) {
                        MaterialTheme.colorScheme.primary
                    } else {
                        MaterialTheme.colorScheme.onSurfaceVariant
                    },
                )
                if (settings.enabled) {
                    Text(
                        if (settings.injectionEnabled) "注入开" else "只记录",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                settings.profileMode?.let {
                    Text(
                        profileModeLabel(it),
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                settings.lifeReadable?.let {
                    Text(
                        if (it) "允许个人空间读取" else "个人空间不可读",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            Text(
                "开关和画像继承策略请在桌面端修改。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun MemoryBriefCard(
    brief: MemoryBriefDto?,
    bots: List<AgentProfileDto>,
    selectedAgentId: String?,
    expanded: Boolean,
    onToggle: () -> Unit,
    onSelectAgent: (String?) -> Unit,
) {
    val usedCount = brief?.usedItemIds?.size ?: 0
    val charCount = brief?.charCount ?: 0
    val markdown = brief?.markdown?.trim().orEmpty()
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onToggle),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    "新对话默认带入的记忆",
                    style = MaterialTheme.typography.titleSmall,
                    modifier = Modifier.weight(1f),
                )
                Text(
                    "$usedCount 条 · $charCount 字",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Icon(
                    if (expanded) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
                    contentDescription = if (expanded) "收起" else "展开",
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.size(18.dp),
                )
            }
            if (bots.isNotEmpty()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    BriefPerspectiveChip(
                        label = "通用视角",
                        active = selectedAgentId == null,
                        onClick = { onSelectAgent(null) },
                    )
                    bots.forEach { bot ->
                        val suffix = if (bot.enabled) "" else "（停用）"
                        BriefPerspectiveChip(
                            label = "${bot.name}$suffix",
                            active = selectedAgentId == bot.id,
                            onClick = { onSelectAgent(bot.id) },
                        )
                    }
                }
            }
            if (expanded) {
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant,
                ) {
                    Text(
                        markdown.ifBlank { "当前视角下暂无默认带入的记忆。" },
                        modifier = Modifier.padding(12.dp),
                        style = MaterialTheme.typography.bodySmall,
                        fontFamily = if (markdown.isNotBlank()) FontFamily.Monospace else FontFamily.Default,
                        color = if (markdown.isNotBlank()) {
                            MaterialTheme.colorScheme.onSurface
                        } else {
                            MaterialTheme.colorScheme.onSurfaceVariant
                        },
                    )
                }
            } else {
                Text(
                    "每次新会话开始时冻结注入到上下文前缀，点击展开查看完整内容。",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun BriefPerspectiveChip(
    label: String,
    active: Boolean,
    onClick: () -> Unit,
) {
    Surface(
        shape = CircleShape,
        color = if (active) {
            MaterialTheme.colorScheme.primaryContainer
        } else {
            MaterialTheme.colorScheme.surfaceVariant
        },
        modifier = Modifier
            .clip(CircleShape)
            .clickable(onClick = onClick),
    ) {
        Text(
            label,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
            style = MaterialTheme.typography.labelSmall,
            color = if (active) {
                MaterialTheme.colorScheme.onPrimaryContainer
            } else {
                MaterialTheme.colorScheme.onSurfaceVariant
            },
        )
    }
}

@Composable
private fun MemoryEpisodesCard(episodes: List<MemoryEpisodeDto>) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text("最近会话足迹", style = MaterialTheme.typography.titleSmall)
            episodes.forEachIndexed { index, episode ->
                val fileCount = (episode.filesRead + episode.filesModified).distinct().size
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(
                        episode.title.ifBlank { "会话小结" },
                        style = MaterialTheme.typography.bodyMedium,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (episode.summary.isNotBlank() && episode.summary != episode.title) {
                        Text(
                            episode.summary,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    if (episode.handoff.isNotBlank()) {
                        Surface(
                            shape = RoundedCornerShape(8.dp),
                            color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.55f),
                        ) {
                            Text(
                                "衔接：${episode.handoff}",
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onPrimaryContainer,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                    Text(
                        buildString {
                            append(dateLabel(episode.updatedAt))
                            if (episode.sessionId.isNotBlank()) {
                                append(" · 会话 ${episode.sessionId.replace("-", "").take(4)}")
                            }
                            if (fileCount > 0) {
                                append(" · $fileCount 个文件")
                            }
                        },
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                if (index < episodes.lastIndex) {
                    HorizontalDivider(
                        thickness = 1.dp,
                        color = MaterialTheme.colorScheme.outlineVariant,
                    )
                }
            }
        }
    }
}

@Composable
private fun SearchField(query: String, onQueryChange: (String) -> Unit) {
    OutlinedTextField(
        value = query,
        onValueChange = onQueryChange,
        modifier = Modifier.fillMaxWidth(),
        singleLine = true,
        shape = RoundedCornerShape(14.dp),
        textStyle = MaterialTheme.typography.bodyMedium,
        colors = OutlinedTextFieldDefaults.colors(
            focusedContainerColor = MaterialTheme.colorScheme.surface,
            unfocusedContainerColor = MaterialTheme.colorScheme.surface,
            focusedBorderColor = MaterialTheme.colorScheme.primary,
            unfocusedBorderColor = MaterialTheme.colorScheme.outlineVariant,
        ),
        leadingIcon = {
            Icon(
                Icons.Rounded.Search,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        },
        trailingIcon = if (query.isNotEmpty()) {
            {
                IconButton(onClick = { onQueryChange("") }) {
                    Icon(
                        Icons.Rounded.Close,
                        contentDescription = "清空搜索",
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        } else {
            null
        },
        placeholder = {
            Text(
                "搜索内容、关键词或来源原话",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        },
    )
}

@Composable
private fun GroupHeader(
    label: String,
    count: Int,
    collapsed: Boolean,
    onToggle: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 44.dp)
            .clip(RoundedCornerShape(10.dp))
            .clickable(onClick = onToggle)
            .padding(horizontal = 4.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            label,
            style = MaterialTheme.typography.titleMedium,
            modifier = Modifier.weight(1f),
        )
        Text(
            count.toString(),
            modifier = Modifier
                .background(MaterialTheme.colorScheme.surfaceVariant, CircleShape)
                .padding(horizontal = 8.dp, vertical = 2.dp),
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Icon(
            if (collapsed) Icons.Rounded.ExpandMore else Icons.Rounded.ExpandLess,
            contentDescription = if (collapsed) "展开" else "收起",
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(18.dp),
        )
    }
}

@Composable
private fun GroupCard(
    items: List<MemoryItemDto>,
    currentScope: String,
    onClick: (MemoryItemDto) -> Unit,
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column {
            items.forEachIndexed { index, item ->
                MemoryRow(
                    item = item,
                    currentScope = currentScope,
                    onClick = { onClick(item) },
                )
                if (index < items.lastIndex) {
                    HorizontalDivider(
                        modifier = Modifier.padding(horizontal = 16.dp),
                        thickness = 1.dp,
                        color = MaterialTheme.colorScheme.outlineVariant,
                    )
                }
            }
        }
    }
}

@Composable
private fun MemoryRow(
    item: MemoryItemDto,
    currentScope: String,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 13.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                item.content,
                style = MaterialTheme.typography.titleSmall,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                val confirmed = item.authority == "user_confirmed"
                MemoryTag(
                    authorityLabel(item),
                    contentColor = if (confirmed) {
                        MaterialTheme.colorScheme.onPrimaryContainer
                    } else {
                        MaterialTheme.colorScheme.onSurfaceVariant
                    },
                    containerColor = if (confirmed) {
                        MaterialTheme.colorScheme.primaryContainer
                    } else {
                        MaterialTheme.colorScheme.surfaceVariant
                    },
                )
                val botLabel = memoryBotLabel(item)
                if (botLabel != null) {
                    MemoryTag(
                        botLabel,
                        contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
                        containerColor = MaterialTheme.colorScheme.secondaryContainer,
                    )
                }
                if (item.scope != currentScope && item.scopeLabel.isNotEmpty()) {
                    MemoryTag(
                        item.scopeLabel,
                        contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                        containerColor = MaterialTheme.colorScheme.surfaceVariant,
                    )
                }
                if (item.sensitivity == "private") {
                    MemoryTag(
                        "私密",
                        contentColor = MaterialTheme.colorScheme.tertiary,
                        containerColor = MaterialTheme.colorScheme.tertiary.copy(alpha = 0.12f),
                    )
                }
                Text(
                    "更新 ${dateLabel(item.updatedAt)} · #${shortItemId(item.id)}",
                    modifier = Modifier.weight(1f),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        Icon(
            Icons.AutoMirrored.Rounded.KeyboardArrowRight,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(18.dp),
        )
    }
}

@Composable
private fun SourceFilterRow(
    options: List<MemorySourceFilterOption>,
    selected: String,
    onSelect: (String) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        options.forEach { option ->
            val active = option.id == selected
            Surface(
                shape = CircleShape,
                color = if (active) {
                    MaterialTheme.colorScheme.primaryContainer
                } else {
                    MaterialTheme.colorScheme.surface
                },
                border = BorderStroke(
                    1.dp,
                    if (active) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
                ),
                modifier = Modifier
                    .clip(CircleShape)
                    .clickable { onSelect(option.id) },
            ) {
                Text(
                    "${option.label} ${option.count}",
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                    style = MaterialTheme.typography.labelMedium,
                    color = if (active) {
                        MaterialTheme.colorScheme.onPrimaryContainer
                    } else {
                        MaterialTheme.colorScheme.onSurfaceVariant
                    },
                )
            }
        }
    }
}

@Composable
private fun MemoryTag(text: String, contentColor: Color, containerColor: Color) {
    Text(
        text,
        modifier = Modifier
            .background(containerColor, CircleShape)
            .padding(horizontal = 8.dp, vertical = 2.dp),
        style = MaterialTheme.typography.labelSmall,
        color = contentColor,
    )
}

@Composable
private fun EmptyState(icon: ImageVector, title: String, hint: String) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 24.dp, vertical = 30.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(46.dp)
                    .clip(RoundedCornerShape(13.dp))
                    .background(MaterialTheme.colorScheme.primaryContainer),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    icon,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onPrimaryContainer,
                    modifier = Modifier.size(22.dp),
                )
            }
            Text(title, style = MaterialTheme.typography.titleMedium)
            Text(
                hint,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
            )
        }
    }
}

@Composable
private fun MemoryDetail(
    item: MemoryItemDto,
    /** 记忆关闭时只保留「忘记」：查看与清理始终可用。 */
    writesEnabled: Boolean,
    onEdit: () -> Unit,
    onForget: () -> Unit,
    busy: Boolean,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 20.dp)
            .padding(bottom = 32.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            MemoryTag(
                categoryLabel(item.category),
                contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                containerColor = MaterialTheme.colorScheme.primaryContainer,
            )
            val confirmed = item.authority == "user_confirmed"
            MemoryTag(
                authorityLabel(item),
                contentColor = if (confirmed) {
                    MaterialTheme.colorScheme.onPrimaryContainer
                } else {
                    MaterialTheme.colorScheme.onSurfaceVariant
                },
                containerColor = if (confirmed) {
                    MaterialTheme.colorScheme.primaryContainer
                } else {
                    MaterialTheme.colorScheme.surfaceVariant
                },
            )
            val detailBotLabel = memoryBotLabel(item)
            if (detailBotLabel != null) {
                MemoryTag(
                    "Bot · $detailBotLabel",
                    contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
                    containerColor = MaterialTheme.colorScheme.secondaryContainer,
                )
            }
            if (item.scopeLabel.isNotEmpty()) {
                MemoryTag(
                    item.scopeLabel,
                    contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                    containerColor = MaterialTheme.colorScheme.surfaceVariant,
                )
            }
            if (item.sensitivity == "private") {
                MemoryTag(
                    "私密",
                    contentColor = MaterialTheme.colorScheme.tertiary,
                    containerColor = MaterialTheme.colorScheme.tertiary.copy(alpha = 0.12f),
                )
            }
            Spacer(modifier = Modifier.weight(1f))
            Text(
                "#mem_${shortItemId(item.id)}",
                style = MaterialTheme.typography.labelSmall,
                fontFamily = FontFamily.Monospace,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }

        Text(
            item.content,
            style = MaterialTheme.typography.titleLarge,
        )

        if (item.topicKey.isNotBlank() || item.keywords.isNotEmpty()) {
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                color = MaterialTheme.colorScheme.surfaceVariant,
            ) {
                Column(
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    if (item.topicKey.isNotBlank()) {
                        Text(
                            "主题：${item.topicKey}",
                            style = MaterialTheme.typography.labelSmall,
                            fontFamily = FontFamily.Monospace,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    if (item.keywords.isNotEmpty()) {
                        Text(
                            "关键词：${item.keywords.joinToString(" · ")}",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                    }
                }
            }
        }

        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                MetricTile(
                    label = "置信度",
                    value = "${(item.confidence * 100).toInt()}%",
                    modifier = Modifier.weight(1f),
                )
                MetricTile(
                    label = "重要度",
                    value = "${(item.importance * 100).toInt()}%",
                    modifier = Modifier.weight(1f),
                )
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                MetricTile(
                    label = "召回命中",
                    value = "${item.hitCount} 次",
                    modifier = Modifier.weight(1f),
                )
                MetricTile(
                    label = "更新",
                    value = dateLabel(item.updatedAt),
                    modifier = Modifier.weight(1f),
                )
            }
        }

        Text("来源原话", style = MaterialTheme.typography.titleSmall)
        if (item.evidence.isEmpty()) {
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                color = MaterialTheme.colorScheme.surfaceVariant,
            ) {
                Text(
                    "这条记忆没有可展示的来源。",
                    modifier = Modifier.padding(14.dp),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                item.evidence.forEach { evidence ->
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(12.dp),
                        color = MaterialTheme.colorScheme.surfaceVariant,
                    ) {
                        Text(
                            "“${evidence.quote ?: "（无原话）"}”",
                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }

        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Button(
                onClick = onEdit,
                enabled = writesEnabled && !busy,
                modifier = Modifier.weight(1f),
                shape = RoundedCornerShape(12.dp),
            ) {
                Icon(Icons.Rounded.Edit, contentDescription = null, modifier = Modifier.size(16.dp))
                Spacer(modifier = Modifier.width(6.dp))
                Text("编辑")
            }
            OutlinedButton(
                onClick = onForget,
                modifier = Modifier.weight(1f),
                shape = RoundedCornerShape(12.dp),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.error.copy(alpha = 0.45f)),
                colors = ButtonDefaults.outlinedButtonColors(
                    contentColor = MaterialTheme.colorScheme.error,
                ),
            ) {
                Text("忘记")
            }
        }
    }
}

@Composable
private fun MetricTile(label: String, value: String, modifier: Modifier = Modifier) {
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(12.dp),
        color = MaterialTheme.colorScheme.surfaceVariant,
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                label,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                value,
                style = MaterialTheme.typography.titleSmall,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}
