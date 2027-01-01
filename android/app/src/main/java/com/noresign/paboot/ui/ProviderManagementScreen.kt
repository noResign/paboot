package com.noresign.paboot.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import com.noresign.paboot.data.local.SecretStore
import com.noresign.paboot.model.chat.quotaRemainingPercent
import com.noresign.paboot.model.chat.quotaUnavailableLabel
import com.noresign.paboot.model.chat.resetCountdown
import com.noresign.paboot.network.daemon.dto.AgentDto
import com.noresign.paboot.network.daemon.dto.ProviderDto
import com.noresign.paboot.ui.identity.RuntimeIdentities
import com.noresign.paboot.ui.theme.LocalSemanticColors
import com.noresign.paboot.viewmodel.ProviderDraft
import com.noresign.paboot.viewmodel.ProviderUiState
import com.noresign.paboot.viewmodel.ProviderViewModel

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ProviderManagementScreen(
    onBack: () -> Unit,
    viewModel: ProviderViewModel = hiltViewModel(),
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    var editorTarget by remember { mutableStateOf<ProviderDto?>(null) }
    var editorOpen by remember { mutableStateOf(false) }
    var deleteTarget by remember { mutableStateOf<ProviderDto?>(null) }
    var showDefaultModelDialog by remember { mutableStateOf(false) }
    var showMemoryModelDialog by remember { mutableStateOf(false) }
    // 语音识别的 key 与下面的 provider 不是一回事：它存在本机（SecretStore），由手机直连
    // DeepSeek，不经过 daemon。放在同一页是因为「配模型」时它们属于同一件事。
    var asrKeyConfigured by remember { mutableStateOf(SecretStore.hasAsrApiKey()) }
    var showAsrKeyDialog by remember { mutableStateOf(false) }
    var asrKeyInput by remember { mutableStateOf("") }
    // Key 默认掩码；眼睛按钮临时显示明文，方便核对粘贴得对不对。
    var asrKeyVisible by remember { mutableStateOf(false) }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("模型 Provider") },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                    }
                },
                actions = {
                    TextButton(
                        onClick = {
                            editorTarget = null
                            editorOpen = true
                            viewModel.clearMessages()
                        },
                    ) { Text("+ 新增") }
                },
            )
        },
    ) { padding ->
        val orderedProviders = remember(state.providers) {
            state.providers.sortedByDescending { it.hasApiKey }
        }
        val availableDefaultChoices = remember(orderedProviders) {
            orderedProviders
                .filter { it.hasApiKey }
                .flatMap { provider ->
                    val providerName = provider.label.ifBlank { provider.id }
                    provider.models
                        .filter { it.enabled != false }
                        .map { model ->
                            Triple(
                                "${provider.id}:${model.id}",
                                model.label?.takeIf { it.isNotBlank() } ?: model.id,
                                providerName,
                            )
                        }
                }
        }
        val defaultModelDisplay = remember(state.defaultModel, availableDefaultChoices) {
            val current = state.defaultModel
            if (current.isNullOrBlank()) {
                "自动（首个已配置模型）"
            } else {
                availableDefaultChoices.find { it.first == current }?.let { (_, modelLabel, providerName) ->
                    "$modelLabel · $providerName"
                } ?: current
            }
        }
        val memoryModelDisplay = remember(state.memoryModel, availableDefaultChoices) {
            val current = state.memoryModel
            if (current.isNullOrBlank()) {
                "关闭（不自动整理）"
            } else {
                availableDefaultChoices.find { it.first == current }?.let { (_, modelLabel, providerName) ->
                    "$modelLabel · $providerName"
                } ?: current
            }
        }
        LazyColumn(
            modifier = Modifier.fillMaxSize().padding(padding),
            contentPadding = PaddingValues(start = 16.dp, top = 10.dp, end = 16.dp, bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (state.runtimesLoading || state.runtimes.isNotEmpty()) {
                item {
                    RuntimeQuotasCard(
                        runtimes = state.runtimes,
                        runtimesLoading = state.runtimesLoading,
                        quotas = state.runtimeQuotas,
                        onRefresh = { viewModel.refreshRuntimeQuotas() },
                    )
                }
            }
            if (availableDefaultChoices.isNotEmpty()) {
                item {
                    GlobalModelRolesCard(
                        defaultLabel = defaultModelDisplay,
                        memoryLabel = memoryModelDisplay,
                        busy = state.busy,
                        onPickDefault = { showDefaultModelDialog = true },
                        onPickMemory = { showMemoryModelDialog = true },
                    )
                }
            }
            state.error?.let { message ->
                item {
                    Text(
                        message,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error,
                    )
                }
            }
            state.notice?.let { message ->
                item {
                    Text(
                        message,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.primary,
                    )
                }
            }
            if (state.loading && state.providers.isEmpty()) {
                item {
                    Box(
                        modifier = Modifier.fillMaxWidth().padding(vertical = 32.dp),
                        contentAlignment = Alignment.Center,
                    ) { CircularProgressIndicator() }
                }
            } else if (state.providers.isEmpty()) {
                item {
                    Box(
                        modifier = Modifier.fillMaxWidth().padding(vertical = 48.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            "还没有 Provider，点右上角「+ 新增」添加一个。",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
            items(orderedProviders, key = { it.id }) { provider ->
                ProviderCard(
                    provider = provider,
                    defaultModel = state.defaultModel,
                    memoryModel = state.memoryModel,
                    busy = state.busy,
                    onEdit = {
                        editorTarget = provider
                        editorOpen = true
                        viewModel.clearMessages()
                    },
                    onTest = { viewModel.test(provider) },
                    onRefresh = { viewModel.refreshModels(provider) },
                    onDelete = { deleteTarget = provider },
                )
            }
            // 语音识别：唯一不走 daemon 的一项，所以放在 provider 列表之后单独说明。
            item {
                AsrKeySection(
                    configured = asrKeyConfigured,
                    onChange = {
                        asrKeyInput = ""
                        asrKeyVisible = false
                        showAsrKeyDialog = true
                    },
                    onClear = {
                        SecretStore.asrApiKey = null
                        asrKeyConfigured = false
                    },
                )
            }
        }
    }

    if (showAsrKeyDialog) {
        AlertDialog(
            onDismissRequest = {
                showAsrKeyDialog = false
                asrKeyInput = ""
            },
            title = { Text("DeepSeek API Key") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        "仅用于语音识别，保存在本机；识别请求由手机直接发往 DeepSeek。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    OutlinedTextField(
                        value = asrKeyInput,
                        onValueChange = { asrKeyInput = it },
                        singleLine = true,
                        visualTransformation = if (asrKeyVisible) {
                            VisualTransformation.None
                        } else {
                            PasswordVisualTransformation()
                        },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                        placeholder = { Text("sk-…") },
                        trailingIcon = {
                            IconButton(onClick = { asrKeyVisible = !asrKeyVisible }) {
                                Icon(
                                    imageVector = if (asrKeyVisible) {
                                        Icons.Rounded.VisibilityOff
                                    } else {
                                        Icons.Rounded.Visibility
                                    },
                                    contentDescription = if (asrKeyVisible) "隐藏 API Key" else "显示 API Key",
                                )
                            }
                        },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            },
            confirmButton = {
                TextButton(
                    enabled = asrKeyInput.isNotBlank(),
                    onClick = {
                        SecretStore.asrApiKey = asrKeyInput.trim()
                        asrKeyConfigured = SecretStore.hasAsrApiKey()
                        showAsrKeyDialog = false
                        asrKeyInput = ""
                    },
                ) { Text("保存") }
            },
            dismissButton = {
                TextButton(
                    onClick = {
                        showAsrKeyDialog = false
                        asrKeyInput = ""
                    },
                ) { Text("取消") }
            },
        )
    }

    if (showDefaultModelDialog || showMemoryModelDialog) {
        val isMemoryDialog = showMemoryModelDialog
        val currentSelection = if (isMemoryDialog) state.memoryModel else state.defaultModel
        val choices = remember(state.providers) {
            state.providers
                .filter { it.hasApiKey }
                .flatMap { provider ->
                    val providerName = provider.label.ifBlank { provider.id }
                    provider.models
                        .filter { it.enabled != false }
                        .map { model ->
                            Triple(
                                "${provider.id}:${model.id}",
                                model.label?.takeIf { it.isNotBlank() } ?: model.id,
                                providerName,
                            )
                        }
                }
        }
        val multiProvider = choices.map { it.third }.distinct().size >= 2
        val dismiss = {
            showDefaultModelDialog = false
            showMemoryModelDialog = false
        }
        val onChoose: (String?) -> Unit = { id ->
            if (isMemoryDialog) viewModel.setMemoryModel(id) else viewModel.setDefaultModel(id)
            dismiss()
        }
        AlertDialog(
            onDismissRequest = dismiss,
            title = { Text(if (isMemoryDialog) "记忆模型" else "默认模型") },
            text = {
                Column(
                    modifier = Modifier.verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onChoose(null) }
                            .padding(vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        RadioButton(
                            selected = currentSelection.isNullOrBlank(),
                            onClick = { onChoose(null) },
                        )
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(
                            if (isMemoryDialog) "关闭（不自动整理）" else "自动（首个已配置模型）",
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                    choices.forEach { (qualifiedId, modelLabel, providerName) ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { onChoose(qualifiedId) }
                                .padding(vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            RadioButton(
                                selected = currentSelection == qualifiedId,
                                onClick = { onChoose(qualifiedId) },
                            )
                            Spacer(modifier = Modifier.width(8.dp))
                            Column {
                                Text(modelLabel, style = MaterialTheme.typography.bodyMedium)
                                if (multiProvider) {
                                    Text(
                                        providerName,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = dismiss) { Text("关闭") }
            },
        )
    }

    if (editorOpen) {
        ProviderEditorDialog(
            provider = editorTarget,
            busy = state.busy,
            onDismiss = { editorOpen = false },
            onSave = { draft ->
                viewModel.save(editorTarget, draft)
                editorOpen = false
            },
        )
    }
    deleteTarget?.let { provider ->
        AlertDialog(
            onDismissRequest = { deleteTarget = null },
            title = { Text("删除 Provider") },
            text = {
                Text("删除「${provider.label.ifBlank { provider.id }}」？历史会话保留，但之后使用该模型的 run 会失败。")
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        viewModel.delete(provider)
                        deleteTarget = null
                    },
                ) { Text("删除", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(onClick = { deleteTarget = null }) { Text("取消") }
            },
        )
    }
}

@Composable
private fun GlobalModelRolesCard(
    defaultLabel: String,
    memoryLabel: String,
    busy: Boolean,
    onPickDefault: () -> Unit,
    onPickMemory: () -> Unit,
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        shape = RoundedCornerShape(12.dp),
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("默认模型", style = MaterialTheme.typography.titleSmall)
                    Text(
                        defaultLabel,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                TextButton(onClick = onPickDefault, enabled = !busy) { Text("选择") }
            }
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("记忆模型", style = MaterialTheme.typography.titleSmall)
                    Text(
                        memoryLabel,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                TextButton(onClick = onPickMemory, enabled = !busy) { Text("选择") }
            }
        }
    }
}

@Composable
private fun RuntimeQuotasCard(
    runtimes: List<AgentDto>,
    runtimesLoading: Boolean,
    quotas: Map<String, ProviderUiState.RuntimeQuotaEntry>,
    onRefresh: () -> Unit,
) {
    val anyLoading = runtimesLoading || quotas.values.any { it.loading }
    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        shape = RoundedCornerShape(12.dp),
    ) {
        Column(
            modifier = Modifier.padding(start = 14.dp, end = 14.dp, top = 10.dp, bottom = 12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    "已接入 Runtime",
                    style = MaterialTheme.typography.titleSmall,
                    modifier = Modifier.weight(1f),
                )
                TextButton(onClick = onRefresh, enabled = !anyLoading) {
                    Text(if (anyLoading) "刷新中…" else "刷新额度")
                }
            }
            if (runtimesLoading && runtimes.isEmpty()) {
                Text(
                    "正在检测本机已接入的 Runtime…",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                runtimes.forEachIndexed { index, agent ->
                    if (index > 0) {
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    }
                    val identity = RuntimeIdentities.of(agent.id)
                    val entry = quotas[agent.id]
                    val quota = entry?.quota
                    val planType = quota?.planType?.takeIf { it.isNotBlank() }
                    val windows = if (quota != null && quota.billing == "subscription" && quota.supported) {
                        quota.windows.filter { it.utilization.isFinite() && (it.label.isNotBlank() || it.id.isNotBlank()) }
                    } else {
                        emptyList()
                    }
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(7.dp),
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(8.dp)
                                    .clip(CircleShape)
                                    .background(identity.color),
                            )
                            Text(
                                identity.displayName.ifBlank { agent.name },
                                style = MaterialTheme.typography.bodyMedium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            if (planType != null) {
                                ProviderBadge(
                                    text = planType,
                                    containerColor = MaterialTheme.colorScheme.surfaceVariant,
                                    contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                        when {
                            entry == null || entry.loading -> {
                                Text(
                                    "查询中…",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            windows.isNotEmpty() -> {
                                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    windows.forEach { window ->
                                        val label = window.label.ifBlank { window.id.ifBlank { "额度" } }
                                        val left = quotaRemainingPercent(window)
                                        val reset = resetCountdown(window.resetsAt)
                                        val leftColor = when {
                                            left == 0 -> MaterialTheme.colorScheme.error
                                            left <= 20 -> LocalSemanticColors.current.warning
                                            else -> MaterialTheme.colorScheme.primary
                                        }
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        ) {
                                            Text(
                                                label,
                                                style = MaterialTheme.typography.labelSmall,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                                modifier = Modifier.weight(1f),
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                            Text(
                                                "剩 $left%",
                                                style = MaterialTheme.typography.labelMedium,
                                                color = leftColor,
                                            )
                                            if (reset.isNotEmpty()) {
                                                Text(
                                                    reset,
                                                    style = MaterialTheme.typography.labelSmall,
                                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                            else -> {
                                Text(
                                    quotaUnavailableLabel(quota, entry.failedCode),
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ProviderCard(
    provider: ProviderDto,
    defaultModel: String?,
    memoryModel: String?,
    busy: Boolean,
    onEdit: () -> Unit,
    onTest: () -> Unit,
    onRefresh: () -> Unit,
    onDelete: () -> Unit,
) {
    val enabledModels = provider.models.count { it.enabled != false }
    val supportsImages = provider.models.any { it.supportsImages == true }
    val defaultModelLabel = provider.models.firstOrNull { "${provider.id}:${it.id}" == defaultModel }
        ?.let { it.label?.takeIf { l -> l.isNotBlank() } ?: it.id }
    val memoryModelLabel = provider.models.firstOrNull { "${provider.id}:${it.id}" == memoryModel }
        ?.let { it.label?.takeIf { l -> l.isNotBlank() } ?: it.id }
    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        shape = RoundedCornerShape(12.dp),
    ) {
        Column(
            modifier = Modifier.padding(start = 14.dp, end = 14.dp, top = 13.dp, bottom = 8.dp),
            verticalArrangement = Arrangement.spacedBy(7.dp),
        ) {
            Row(verticalAlignment = Alignment.Top) {
                Column(modifier = Modifier.weight(1f)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            provider.label.ifBlank { provider.id },
                            style = MaterialTheme.typography.titleSmall,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Spacer(modifier = Modifier.width(7.dp))
                        ProviderBadge(
                            text = providerKindLabel(provider.kind),
                            containerColor = MaterialTheme.colorScheme.surfaceVariant,
                            contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        if (provider.builtin) {
                            Spacer(modifier = Modifier.width(5.dp))
                            ProviderBadge(
                                text = "内置",
                                containerColor = MaterialTheme.colorScheme.primaryContainer,
                                contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                            )
                        }
                    }
                    if (showProviderId(provider)) {
                        Text(
                            provider.id,
                            style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                KeyStatus(provider)
            }
            Text(
                provider.baseUrl,
                style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                StatChip("${provider.models.size} 个模型")
                StatChip("$enabledModels 已启用")
                if (supportsImages) StatChip("图片")
                defaultModelLabel?.let { StatChip("默认 · $it") }
                memoryModelLabel?.let { StatChip("记忆 · $it") }
            }
            HorizontalDivider(
                modifier = Modifier.padding(top = 3.dp),
                color = MaterialTheme.colorScheme.outlineVariant,
            )
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(2.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TextButton(onClick = onEdit, enabled = !busy) {
                    Text(if (provider.hasApiKey) "编辑" else "配置 Key")
                }
                if (provider.hasApiKey) {
                    TextButton(onClick = onTest, enabled = !busy) { Text("测试") }
                    TextButton(onClick = onRefresh, enabled = !busy) { Text("刷新") }
                }
                Spacer(modifier = Modifier.weight(1f))
                if (!provider.builtin) {
                    TextButton(onClick = onDelete, enabled = !busy) {
                        Text("删除", color = MaterialTheme.colorScheme.error)
                    }
                }
            }
        }
    }
}

@Composable
private fun KeyStatus(provider: ProviderDto) {
    val colors = LocalSemanticColors.current
    val color = if (provider.hasApiKey) colors.success else colors.warning
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(color.copy(alpha = 0.10f))
            .padding(horizontal = 8.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        Box(
            modifier = Modifier
                .size(6.dp)
                .clip(CircleShape)
                .background(color),
        )
        Text(
            text = if (provider.hasApiKey) {
                "Key 已配置${provider.apiKeySource?.let { " · $it" } ?: ""}"
            } else {
                "未配置 Key"
            },
            style = MaterialTheme.typography.labelSmall,
            color = color,
        )
    }
}

@Composable
private fun ProviderBadge(text: String, containerColor: Color, contentColor: Color) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(containerColor)
            .padding(horizontal = 7.dp, vertical = 2.dp),
    ) {
        Text(text, style = MaterialTheme.typography.labelSmall, color = contentColor)
    }
}

/**
 * 语音识别用的 DeepSeek Key。
 *
 * 它不属于上面的 provider 目录：provider 的 key 写在 daemon 本机、由 daemon 调用；
 * 这个 key 留在手机（加密存储），识别请求由手机直接发往 DeepSeek。放在同一页是因为
 * 「我在配模型」时这也是模型配置的一部分，不再让用户在设置页里分两处找。
 */
@Composable
private fun AsrKeySection(
    configured: Boolean,
    onChange: () -> Unit,
    onClear: () -> Unit,
) {
    Column(modifier = Modifier.padding(top = 6.dp)) {
        Text(
            "语音识别",
            style = MaterialTheme.typography.titleSmall,
            modifier = Modifier.padding(bottom = 4.dp),
        )
        Card(
            modifier = Modifier.fillMaxWidth(),
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            shape = RoundedCornerShape(12.dp),
        ) {
            Column(
                modifier = Modifier.padding(start = 14.dp, end = 14.dp, top = 13.dp, bottom = 8.dp),
                verticalArrangement = Arrangement.spacedBy(7.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            "DeepSeek",
                            style = MaterialTheme.typography.titleSmall,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            "按住说话时的识别服务",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    AsrKeyStatus(configured)
                }
                Text(
                    "Key 只保存在本机，识别请求由手机直接发往 DeepSeek，不经过 daemon。",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                HorizontalDivider(
                    modifier = Modifier.padding(top = 3.dp),
                    color = MaterialTheme.colorScheme.outlineVariant,
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    TextButton(onClick = onChange) {
                        Text(if (configured) "更换 API Key" else "设置 API Key")
                    }
                    Spacer(modifier = Modifier.weight(1f))
                    if (configured) {
                        TextButton(onClick = onClear) {
                            Text("清除", color = MaterialTheme.colorScheme.error)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun AsrKeyStatus(configured: Boolean) {
    val colors = LocalSemanticColors.current
    val color = if (configured) colors.success else colors.warning
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(color.copy(alpha = 0.10f))
            .padding(horizontal = 8.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        Box(
            modifier = Modifier
                .size(6.dp)
                .clip(CircleShape)
                .background(color),
        )
        Text(
            text = if (configured) "Key 已配置" else "未配置 Key",
            style = MaterialTheme.typography.labelSmall,
            color = color,
        )
    }
}

@Composable
private fun StatChip(text: String) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(MaterialTheme.colorScheme.surfaceVariant)
            .padding(horizontal = 8.dp, vertical = 3.dp),
    ) {
        Text(
            text,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun ProviderEditorDialog(
    provider: ProviderDto?,
    busy: Boolean,
    onDismiss: () -> Unit,
    onSave: (ProviderDraft) -> Unit,
) {
    var id by remember(provider) { mutableStateOf(provider?.id ?: "") }
    var kind by remember(provider) { mutableStateOf(provider?.kind ?: "openai") }
    var label by remember(provider) { mutableStateOf(provider?.label ?: "") }
    var baseUrl by remember(provider) { mutableStateOf(provider?.baseUrl ?: "") }
    var apiKey by remember(provider) { mutableStateOf("") }
    var apiKeyVisible by remember(provider) { mutableStateOf(false) }
    var clearKey by remember(provider) { mutableStateOf(false) }
    var modelIds by remember(provider) {
        mutableStateOf(provider?.models?.joinToString("\n") { it.id } ?: "")
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(if (provider == null) "新增 Provider" else "编辑 Provider")
                Text(
                    provider?.let { it.label.ifBlank { it.id } } ?: "填写连接信息和模型目录",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        },
        text = {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text("协议类型", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(
                        selected = kind == "openai",
                        onClick = { kind = "openai" },
                        label = { Text("OpenAI-compatible") },
                    )
                    FilterChip(
                        selected = kind == "anthropic",
                        onClick = { kind = "anthropic" },
                        label = { Text("Anthropic") },
                    )
                }
                OutlinedTextField(
                    value = id,
                    onValueChange = { id = it },
                    enabled = provider == null,
                    label = { Text("ID") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = label,
                    onValueChange = { label = it },
                    label = { Text("显示名称") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = baseUrl,
                    onValueChange = { baseUrl = it },
                    label = { Text("Base URL") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = apiKey,
                    onValueChange = {
                        apiKey = it
                        clearKey = false
                    },
                    label = {
                        Text(
                            when {
                                provider?.hasApiKey == true -> "API Key（留空不修改）"
                                provider == null -> "API Key（可选）"
                                else -> "API Key"
                            },
                        )
                    },
                    singleLine = true,
                    visualTransformation = if (apiKeyVisible) {
                        VisualTransformation.None
                    } else {
                        PasswordVisualTransformation()
                    },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                    trailingIcon = {
                        IconButton(onClick = { apiKeyVisible = !apiKeyVisible }) {
                            Icon(
                                imageVector = if (apiKeyVisible) {
                                    Icons.Rounded.VisibilityOff
                                } else {
                                    Icons.Rounded.Visibility
                                },
                                contentDescription = if (apiKeyVisible) "隐藏 API Key" else "显示 API Key",
                            )
                        }
                    },
                    modifier = Modifier.fillMaxWidth(),
                )
                if (provider?.hasApiKey == true) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Switch(
                            checked = clearKey,
                            onCheckedChange = {
                                clearKey = it
                                if (it) apiKey = ""
                            },
                        )
                        Spacer(modifier = Modifier.width(8.dp))
                        Text("清除已保存的 Key", style = MaterialTheme.typography.bodySmall)
                    }
                }
                OutlinedTextField(
                    value = modelIds,
                    onValueChange = { modelIds = it },
                    label = { Text("模型 ID") },
                    supportingText = { Text("每行一个。已有模型会保留 Tools / 图片 / 上下文配置。") },
                    minLines = 2,
                    maxLines = 5,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        },
        confirmButton = {
            TextButton(
                enabled = !busy,
                onClick = {
                    onSave(
                        ProviderDraft(
                            id = id.trim(),
                            kind = kind,
                            label = label.trim(),
                            baseUrl = baseUrl.trim(),
                            apiKey = apiKey.trim(),
                            clearKey = clearKey,
                            modelIds = modelIds,
                        ),
                    )
                },
            ) { Text(if (busy) "保存中…" else "保存") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } },
    )
}

private fun providerKindLabel(kind: String): String =
    if (kind == "anthropic") "Anthropic" else "OpenAI-compatible"

private fun normalizedProviderLabel(value: String): String =
    value.replace(Regex("[\\s_-]+"), "").lowercase()

private fun showProviderId(provider: ProviderDto): Boolean =
    normalizedProviderLabel(provider.id) != normalizedProviderLabel(provider.label.ifBlank { provider.id })
