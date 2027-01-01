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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.rounded.Close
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
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.noresign.paboot.network.daemon.dto.MemoryItemDto
import com.noresign.paboot.ui.memory.MemoryBriefCard
import com.noresign.paboot.ui.memory.MemoryDetail
import com.noresign.paboot.ui.memory.MemoryEpisodesCard
import com.noresign.paboot.ui.memory.MemorySettingsCard
import com.noresign.paboot.ui.memory.MemorySourceFilterOption
import com.noresign.paboot.ui.memory.MemoryTag
import com.noresign.paboot.ui.memory.NoticeBanner
import com.noresign.paboot.ui.memory.StatusCard
import com.noresign.paboot.ui.memory.authorityLabel
import com.noresign.paboot.ui.memory.buildSourceOptions
import com.noresign.paboot.ui.memory.dateLabel
import com.noresign.paboot.ui.memory.grouped
import com.noresign.paboot.ui.memory.memoryBotLabel
import com.noresign.paboot.ui.memory.shortItemId
import com.noresign.paboot.viewmodel.MemoryUiState
import com.noresign.paboot.viewmodel.MemoryViewModel
import kotlinx.coroutines.delay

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
