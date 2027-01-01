package com.noresign.paboot.ui

import androidx.compose.foundation.BorderStroke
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
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import com.noresign.paboot.network.daemon.dto.AgentDto
import com.noresign.paboot.network.daemon.dto.AgentProfileDetailDto
import com.noresign.paboot.network.daemon.dto.AgentProfileDto
import com.noresign.paboot.ui.identity.agentColor
import com.noresign.paboot.ui.identity.RuntimeIdentities
import com.noresign.paboot.viewmodel.BotManagementUiState
import com.noresign.paboot.viewmodel.BotManagementViewModel

private const val DEFAULT_RETENTION_DAYS = 7
private val RETENTION_PRESETS = listOf(null to "永久保留", 3 to "3 天", 7 to "7 天", 30 to "30 天", 90 to "90 天")

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BotManagementScreen(
    initialWorkspaceId: String?,
    onBack: () -> Unit,
    viewModel: BotManagementViewModel = hiltViewModel(),
) {
    LaunchedEffect(initialWorkspaceId) {
        viewModel.init(initialWorkspaceId)
    }

    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val workspaces by viewModel.workspaces.collectAsStateWithLifecycle()
    val selectedWorkspaceId by viewModel.selectedWorkspaceId.collectAsStateWithLifecycle()
    val runtimes by viewModel.runtimes.collectAsStateWithLifecycle()
    val editingDetail by viewModel.editingDetail.collectAsStateWithLifecycle()
    val detailLoading by viewModel.detailLoading.collectAsStateWithLifecycle()
    val saving by viewModel.saving.collectAsStateWithLifecycle()
    val formError by viewModel.formError.collectAsStateWithLifecycle()
    val message by viewModel.message.collectAsStateWithLifecycle()

    val snackbarHostState = remember { SnackbarHostState() }
    var workspaceMenuOpen by remember { mutableStateOf(false) }
    var createSheetOpen by remember { mutableStateOf(false) }
    var pendingDelete by remember { mutableStateOf<Pair<String, String>?>(null) }

    LaunchedEffect(message) {
        message?.let {
            snackbarHostState.showSnackbar(it)
            viewModel.consumeMessage()
        }
    }

    val currentWorkspace = workspaces.find { it.id == selectedWorkspaceId }
    val currentWorkspaceName = workspaceDisplayName(currentWorkspace) ?: "工作区"

    Scaffold(
        topBar = {
            TopAppBar(
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                    }
                },
                title = { Text("Bots") },
                actions = {
                    if (workspaces.size > 1) {
                        Box {
                            TextButton(onClick = { workspaceMenuOpen = true }) {
                                Text(
                                    text = currentWorkspaceName,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            DropdownMenu(
                                expanded = workspaceMenuOpen,
                                onDismissRequest = { workspaceMenuOpen = false },
                            ) {
                                workspaces.forEach { ws ->
                                    DropdownMenuItem(
                                        text = { Text(workspaceDisplayName(ws) ?: ws.name) },
                                        onClick = {
                                            workspaceMenuOpen = false
                                            viewModel.selectWorkspace(ws.id)
                                        },
                                    )
                                }
                            }
                        }
                    }
                },
            )
        },
        snackbarHost = { SnackbarHost(snackbarHostState) },
        floatingActionButton = {
            if (selectedWorkspaceId != null) {
                FloatingActionButton(
                    onClick = {
                        viewModel.clearFormError()
                        createSheetOpen = true
                    },
                ) {
                    Icon(Icons.Rounded.Add, contentDescription = "新建 Bot")
                }
            }
        },
    ) { innerPadding ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding),
        ) {
            when (val state = uiState) {
                is BotManagementUiState.Loading -> {
                    CircularProgressIndicator(modifier = Modifier.align(Alignment.Center))
                }
                is BotManagementUiState.Error -> {
                    Column(
                        modifier = Modifier
                            .align(Alignment.Center)
                            .padding(24.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Text(state.message, color = MaterialTheme.colorScheme.error)
                        OutlinedButton(onClick = viewModel::refresh) { Text("重试") }
                    }
                }
                is BotManagementUiState.Ready -> {
                    if (state.bots.isEmpty()) {
                        Column(
                            modifier = Modifier
                                .align(Alignment.Center)
                                .padding(24.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Text(
                                text = "当前工作区还没有 Bot",
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            OutlinedButton(
                                onClick = {
                                    viewModel.clearFormError()
                                    createSheetOpen = true
                                },
                            ) { Text("新建 Bot") }
                        }
                    } else {
                        LazyColumn(
                            modifier = Modifier.fillMaxSize(),
                            contentPadding = PaddingValues(16.dp),
                            verticalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            items(state.bots, key = { it.id }) { bot ->
                                BotCard(
                                    bot = bot,
                                    enabled = !detailLoading && !saving,
                                    onEdit = { viewModel.openEditor(bot.id) },
                                    onToggleEnabled = { viewModel.toggleBotEnabled(bot) },
                                    onDelete = { pendingDelete = bot.id to bot.name },
                                )
                            }
                            item { Spacer(Modifier.height(72.dp)) }
                        }
                    }
                }
            }
        }
    }

    if (createSheetOpen) {
        BotEditorSheet(
            existing = null,
            runtimes = runtimes,
            saving = saving,
            error = formError,
            onClearError = viewModel::clearFormError,
            onDismiss = {
                viewModel.clearFormError()
                createSheetOpen = false
            },
            onSave = { name, summary, runtimeId, instructions, readOnly, retention ->
                viewModel.createBot(
                    name = name,
                    summary = summary,
                    runtimeId = runtimeId,
                    instructions = instructions,
                    readOnly = readOnly,
                    historyRetentionDays = retention,
                    onSuccess = { createSheetOpen = false },
                )
            },
            onDelete = null,
        )
    }

    editingDetail?.let { detail ->
        val isSpaceManager = detail.systemRole == "space_manager"
        BotEditorSheet(
            existing = detail,
            runtimes = runtimes,
            saving = saving,
            error = formError,
            onClearError = viewModel::clearFormError,
            onDismiss = viewModel::closeEditor,
            onSave = { name, summary, runtimeId, instructions, readOnly, retention ->
                viewModel.updateBot(
                    bot = detail,
                    name = name,
                    summary = summary,
                    runtimeId = runtimeId,
                    instructions = instructions,
                    readOnly = readOnly,
                    historyRetentionDays = retention,
                    onSuccess = {},
                )
            },
            onDelete = if (isSpaceManager) null else ({ pendingDelete = detail.id to detail.name }),
        )
    }

    pendingDelete?.let { (botId, botName) ->
        AlertDialog(
            onDismissRequest = { if (!saving) pendingDelete = null },
            title = { Text("删除 Bot「$botName」？") },
            text = {
                Text(
                    "删除后将不可恢复地清除该 Bot 的 1:1 聊天记录（含消息、附件及电脑端 runtime 原生会话记录）；" +
                        "普通群聊里的历史消息会保留。",
                )
            },
            confirmButton = {
                TextButton(
                    enabled = !saving,
                    onClick = {
                        viewModel.deleteBot(botId) { pendingDelete = null }
                    },
                ) { Text(if (saving) "删除中…" else "删除", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(enabled = !saving, onClick = { pendingDelete = null }) { Text("取消") }
            },
        )
    }
}

@Composable
private fun BotCard(
    bot: AgentProfileDto,
    enabled: Boolean,
    onEdit: () -> Unit,
    onToggleEnabled: () -> Unit,
    onDelete: () -> Unit,
) {
    val tint = agentColor(bot.id)
    val initial = bot.name.trim().firstOrNull()?.toString() ?: "B"
    val retentionDays = bot.historyRetentionDays
    val isSpaceManager = bot.systemRole == "space_manager"
    val backendLabel = if (bot.kind == "peer") "远端" else RuntimeIdentities.of(bot.backend).displayName

    Card(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(enabled = enabled, onClick = onEdit),
        shape = RoundedCornerShape(14.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f)),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Surface(
                    modifier = Modifier.size(40.dp),
                    shape = RoundedCornerShape(12.dp),
                    color = tint.copy(alpha = 0.14f),
                    border = BorderStroke(1.dp, tint.copy(alpha = 0.28f)),
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Text(
                            text = initial,
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = tint,
                        )
                    }
                }
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = bot.name,
                        style = MaterialTheme.typography.titleMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    val summary = bot.summary.trim()
                    if (summary.isNotEmpty() && summary != bot.name) {
                        Text(
                            text = summary,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                IconButton(onClick = onEdit, enabled = enabled) {
                    Icon(Icons.Rounded.Edit, contentDescription = "编辑", modifier = Modifier.size(18.dp))
                }
                if (isSpaceManager) {
                    TextButton(onClick = onToggleEnabled, enabled = enabled) {
                        Text(if (bot.enabled) "停用" else "启用")
                    }
                } else {
                    IconButton(onClick = onDelete, enabled = enabled) {
                        Icon(
                            Icons.Rounded.Delete,
                            contentDescription = "删除",
                            tint = MaterialTheme.colorScheme.error,
                            modifier = Modifier.size(18.dp),
                        )
                    }
                }
            }
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (isSpaceManager) {
                    MetaPill("内置管家")
                }
                MetaPill(backendLabel)
                MetaPill(if (bot.readOnly) "只读" else "可写")
                MetaPill(
                    if (retentionDays != null) "1:1 保留 $retentionDays 天" else "1:1 永久保留",
                )
                if (!bot.enabled) {
                    MetaPill("已停用")
                }
            }
        }
    }
}

@Composable
private fun MetaPill(text: String) {
    Surface(
        shape = RoundedCornerShape(999.dp),
        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f),
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun BotEditorSheet(
    existing: AgentProfileDetailDto?,
    runtimes: List<AgentDto>,
    saving: Boolean,
    error: String?,
    onClearError: () -> Unit,
    onDismiss: () -> Unit,
    onSave: (
        name: String,
        summary: String,
        runtimeId: String,
        instructions: String,
        readOnly: Boolean,
        historyRetentionDays: Int?,
    ) -> Unit,
    onDelete: (() -> Unit)?,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val isPeer = existing?.kind == "peer"
    val isSpaceManager = existing?.systemRole == "space_manager"
    val runtimeOptions = remember(runtimes, existing) {
        val list = runtimes.map { it.id to (it.name.ifBlank { RuntimeIdentities.of(it.id).displayName }) }
            .toMutableList()
        if (list.none { it.first == "builtin" }) {
            list.add(0, "builtin" to "Builtin")
        }
        val existingBackend = existing?.backend
        if (!isPeer && !existingBackend.isNullOrBlank() && list.none { it.first == existingBackend }) {
            list.add(existingBackend to RuntimeIdentities.of(existingBackend).displayName)
        }
        list
    }

    var name by remember(existing?.id) { mutableStateOf(existing?.name.orEmpty()) }
    var summary by remember(existing?.id) { mutableStateOf(existing?.summary.orEmpty()) }
    var runtimeId by remember(existing?.id) {
        mutableStateOf(
            when {
                existing == null -> runtimeOptions.firstOrNull()?.first ?: "builtin"
                existing.kind == "builtin" -> "builtin"
                else -> existing.backend.ifBlank { "builtin" }
            },
        )
    }
    var instructions by remember(existing?.id) { mutableStateOf(existing?.instructions.orEmpty()) }
    var readOnly by remember(existing?.id) { mutableStateOf(existing?.readOnly ?: true) }

    val initialRetention = if (existing == null) DEFAULT_RETENTION_DAYS else existing.historyRetentionDays
    val initialIsCustom = initialRetention != null && RETENTION_PRESETS.none { it.first == initialRetention }
    var customRetentionMode by remember(existing?.id) { mutableStateOf(initialIsCustom) }
    var retentionPreset by remember(existing?.id) {
        mutableStateOf(if (initialIsCustom) null else initialRetention)
    }
    var customDaysText by remember(existing?.id) {
        mutableStateOf(if (initialIsCustom) initialRetention.toString() else "14")
    }

    val parsedCustomDays = customDaysText.trim().toIntOrNull()
    val customDaysValid = !customRetentionMode || (parsedCustomDays != null && parsedCustomDays in 1..365)
    val effectiveRetention = if (customRetentionMode) parsedCustomDays else retentionPreset

    ModalBottomSheet(
        onDismissRequest = { if (!saving) onDismiss() },
        sheetState = sheetState,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                text = if (existing == null) "新建 Bot" else "编辑 Bot",
                style = MaterialTheme.typography.titleLarge,
            )

            OutlinedTextField(
                value = name,
                onValueChange = {
                    name = it
                    onClearError()
                },
                modifier = Modifier.fillMaxWidth(),
                label = { Text("名称") },
                placeholder = { Text("例如：审阅") },
                singleLine = true,
                enabled = !saving,
            )

            OutlinedTextField(
                value = summary,
                onValueChange = {
                    summary = it
                    onClearError()
                },
                modifier = Modifier.fillMaxWidth(),
                label = { Text("职责简介") },
                placeholder = { Text("一句话说明它擅长什么") },
                maxLines = 2,
                enabled = !saving,
            )

            if (!isPeer) {
                if (isSpaceManager) {
                    Text(
                        text = "空间管家固定基于 Builtin 内置运行时运行（可在对话中自由切换 Builtin 模型），不支持删除或跨机共享。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                } else {
                    Text("Runtime", style = MaterialTheme.typography.labelLarge)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        runtimeOptions.forEach { (id, label) ->
                            FilterChip(
                                selected = runtimeId == id,
                                onClick = { runtimeId = id },
                                enabled = !saving,
                                label = { Text(label) },
                            )
                        }
                    }
                }

                Text(if (isSpaceManager) "管理权限" else "代码权限", style = MaterialTheme.typography.labelLarge)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(
                        selected = readOnly,
                        onClick = { readOnly = true },
                        enabled = !saving,
                        label = { Text(if (isSpaceManager) "只读（仅查阅）" else "只读（不改代码）") },
                    )
                    FilterChip(
                        selected = !readOnly,
                        onClick = { readOnly = false },
                        enabled = !saving,
                        label = { Text(if (isSpaceManager) "可写（管理与调度）" else "可写（允许修改）") },
                    )
                }

                OutlinedTextField(
                    value = instructions,
                    onValueChange = {
                        instructions = it
                        onClearError()
                    },
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 84.dp, max = 160.dp),
                    label = { Text("系统提示词（可选）") },
                    placeholder = { Text("告诉它它是谁、应该怎么工作…") },
                    enabled = !saving,
                )
            }

            Text("1:1 聊天记录保留", style = MaterialTheme.typography.labelLarge)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                RETENTION_PRESETS.forEach { (days, label) ->
                    FilterChip(
                        selected = !customRetentionMode && retentionPreset == days,
                        onClick = {
                            customRetentionMode = false
                            retentionPreset = days
                        },
                        enabled = !saving,
                        label = { Text(label) },
                    )
                }
                FilterChip(
                    selected = customRetentionMode,
                    onClick = { customRetentionMode = true },
                    enabled = !saving,
                    label = { Text("自定义") },
                )
            }
            if (customRetentionMode) {
                OutlinedTextField(
                    value = customDaysText,
                    onValueChange = { customDaysText = it.filter(Char::isDigit).take(3) },
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text("保留天数（1–365）") },
                    singleLine = true,
                    enabled = !saving,
                    isError = !customDaysValid,
                    supportingText = {
                        if (!customDaysValid) Text("请输入 1 到 365 之间的整数")
                    },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                )
            }
            Text(
                text = "超期后后台自动清理该 Bot 1:1 对话的历史展示记录与过期附件；不影响当前模型上下文。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            if (!error.isNullOrBlank()) {
                Text(
                    text = error,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                )
            }

            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f))

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (onDelete != null) {
                    TextButton(enabled = !saving, onClick = onDelete) {
                        Text("删除 Bot", color = MaterialTheme.colorScheme.error)
                    }
                } else {
                    Spacer(Modifier.width(1.dp))
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(enabled = !saving, onClick = onDismiss) { Text("取消") }
                    Button(
                        enabled = name.isNotBlank() && customDaysValid && !saving,
                        onClick = {
                            onSave(name, summary, runtimeId, instructions, readOnly, effectiveRetention)
                        },
                    ) {
                        Text(if (saving) "保存中…" else "保存")
                    }
                }
            }
        }
    }
}
