package com.noresign.paboot.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.Extension
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.Forum
import androidx.compose.material.icons.rounded.Memory
import androidx.compose.material.icons.rounded.Notifications
import androidx.compose.material.icons.rounded.Shield
import androidx.compose.material.icons.rounded.SmartToy
import androidx.compose.material.icons.rounded.SystemUpdate
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.AlertDialog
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
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.hilt.navigation.compose.hiltViewModel
import com.noresign.paboot.BuildConfig
import com.noresign.paboot.data.local.SettingsStore
import com.noresign.paboot.data.update.AppUpdater
import com.noresign.paboot.notify.NotificationPermission
import com.noresign.paboot.notify.RunWatchCenter
import com.noresign.paboot.ui.identity.permissionModeLabel
import com.noresign.paboot.ui.identity.permissionModeOptions
import com.noresign.paboot.ui.update.UpdateHost
import com.noresign.paboot.viewmodel.DirectoryPickerUiState
import com.noresign.paboot.viewmodel.SettingsUiState
import com.noresign.paboot.viewmodel.SettingsViewModel
import com.noresign.paboot.viewmodel.UpdateUiState
import com.noresign.paboot.viewmodel.UpdateViewModel

private val REPLY_STYLE_OPTIONS = listOf(
    Triple("brief", "简洁", "省措辞、不省信息，先结论后要点（推荐）"),
    Triple("detailed", "详细", "讲全讲细，不刻意压缩"),
    Triple("custom", "自定义", "用自己的风格提示词"),
    Triple("off", "关闭", "不注入，用 agent 原生风格"),
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(
    onReconnect: () -> Unit,
    onManageWorkspaces: () -> Unit,
    onManageBots: (String?) -> Unit,
    onManageProviders: () -> Unit,
    onManageMcpSkills: (String?) -> Unit,
    bottomOverlayPadding: Dp = 0.dp,
    viewModel: SettingsViewModel = hiltViewModel(),
    updateViewModel: UpdateViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val updateState by updateViewModel.uiState.collectAsStateWithLifecycle()
    val selectedWorkspaceId by viewModel.selectedWorkspaceId.collectAsStateWithLifecycle()
    val permissionModeError by viewModel.permissionModeError.collectAsStateWithLifecycle()
    val replyStyleError by viewModel.replyStyleError.collectAsStateWithLifecycle()
    val baseUrl = SettingsStore.baseUrl ?: ""
    val token = SettingsStore.token ?: ""
    val daemonVersion = (uiState as? SettingsUiState.Ready)?.version

    val context = LocalContext.current
    var showAddress by remember { mutableStateOf(false) }
    var renameOpen by remember { mutableStateOf(false) }
    var permissionPickerOpen by remember { mutableStateOf(false) }
    var replyPickerOpen by remember { mutableStateOf(false) }
    var replyEditorOpen by remember { mutableStateOf(false) }
    var replyDraft by remember { mutableStateOf("") }
    var notificationsEnabled by remember { mutableStateOf(SettingsStore.backgroundNotifications) }
    var notificationsGranted by remember { mutableStateOf(NotificationPermission.isGranted(context)) }
    val notificationPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { notificationsGranted = NotificationPermission.isGranted(context) }

    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                notificationsGranted = NotificationPermission.isGranted(context)
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    fun applyNotifications(enabled: Boolean) {
        notificationsEnabled = enabled
        RunWatchCenter.setEnabled(context, enabled)
        if (!enabled || NotificationPermission.isGranted(context)) return
        val permission = NotificationPermission.requiredPermission
        if (permission != null && !SettingsStore.notificationPromptShown) {
            SettingsStore.notificationPromptShown = true
            notificationPermissionLauncher.launch(permission)
        } else {
            NotificationPermission.openSettings(context)
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(title = { Text("设置") })
        },
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .verticalScroll(rememberScrollState())
                .padding(start = 16.dp, top = 12.dp, end = 16.dp, bottom = 24.dp + bottomOverlayPadding),
            verticalArrangement = Arrangement.spacedBy(18.dp),
        ) {
            // 1. 连接
            SettingsGroup(title = "连接") {
                val name = SettingsStore.name
                SettingsKeyValueRow(
                    label = "名称",
                    value = when {
                        !name.isNullOrBlank() -> name
                        baseUrl.isBlank() -> "未配置"
                        else -> "未命名"
                    },
                    trailing = {
                        if (baseUrl.isNotBlank()) {
                            IconButton(onClick = { renameOpen = true }, modifier = Modifier.size(32.dp)) {
                                Icon(Icons.Rounded.Edit, contentDescription = "修改名称", modifier = Modifier.size(18.dp))
                            }
                        }
                    },
                )
                SettingsCardDivider()
                SettingsKeyValueRow(
                    label = "服务器地址",
                    value = when {
                        baseUrl.isBlank() -> "未配置"
                        showAddress -> baseUrl
                        else -> HIDDEN_ADDRESS
                    },
                    monospace = true,
                    trailing = {
                        if (baseUrl.isNotBlank()) {
                            IconButton(onClick = { showAddress = !showAddress }, modifier = Modifier.size(32.dp)) {
                                Icon(
                                    imageVector = if (showAddress) Icons.Rounded.VisibilityOff else Icons.Rounded.Visibility,
                                    contentDescription = if (showAddress) "隐藏地址" else "显示地址",
                                    modifier = Modifier.size(18.dp),
                                )
                            }
                        }
                    },
                )
                SettingsCardDivider()
                SettingsKeyValueRow(
                    label = "Token",
                    value = if (token.isBlank()) "未配置" else "••••••••",
                )
                SettingsCardDivider()
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable(onClick = onReconnect)
                        .padding(vertical = 13.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = "重新连接",
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.primary,
                    )
                }
            }

            when (val state = uiState) {
                is SettingsUiState.Loading -> {
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(14.dp),
                        color = MaterialTheme.colorScheme.surface,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f)),
                    ) {
                        Row(
                            modifier = Modifier.padding(14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                            Text(
                                "正在加载配置…",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
                is SettingsUiState.Error -> {
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(14.dp),
                        color = MaterialTheme.colorScheme.surface,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f)),
                    ) {
                        Row(
                            modifier = Modifier.padding(14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Text(
                                text = state.message,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.error,
                                modifier = Modifier.weight(1f),
                            )
                            TextButton(onClick = viewModel::load) { Text("重试") }
                        }
                    }
                }
                is SettingsUiState.Ready -> {
                    val currentWorkspace = state.workspaces.find { it.id == selectedWorkspaceId }
                    val currentWorkspaceName = workspaceDisplayName(currentWorkspace) ?: "未选择"
                    val currentReplyTitle = REPLY_STYLE_OPTIONS
                        .firstOrNull { it.first == state.replyStyleMode }?.second
                        ?: state.replyStyleMode

                    // 2. 工作区与能力
                    SettingsGroup(title = "工作区与能力") {
                        SettingsNavRow(
                            icon = Icons.Rounded.Folder,
                            title = "工作区",
                            subtitle = "主目录与附加目录",
                            trailingValue = currentWorkspaceName,
                            onClick = onManageWorkspaces,
                        )
                        SettingsCardDivider()
                        SettingsNavRow(
                            icon = Icons.Rounded.SmartToy,
                            title = "Bots",
                            subtitle = "1:1 对话、权限与保留天数",
                            onClick = { onManageBots(selectedWorkspaceId) },
                        )
                        SettingsCardDivider()
                        SettingsNavRow(
                            icon = Icons.Rounded.Memory,
                            title = "模型与语音",
                            subtitle = "Provider 与 DeepSeek 语音识别 Key",
                            onClick = onManageProviders,
                        )
                        SettingsCardDivider()
                        SettingsNavRow(
                            icon = Icons.Rounded.Extension,
                            title = "MCP & 技能",
                            subtitle = "自定义工具与技能",
                            onClick = { onManageMcpSkills(selectedWorkspaceId) },
                        )
                    }

                    // 3. 偏好
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        SettingsGroup(title = "偏好") {
                            SettingsNavRow(
                                icon = Icons.Rounded.Shield,
                                title = "新会话默认权限",
                                subtitle = "新建会话时的默认工具审批策略",
                                trailingValue = permissionModeLabel(state.defaultPermissionMode),
                                onClick = { permissionPickerOpen = true },
                            )
                            SettingsCardDivider()
                            SettingsNavRow(
                                icon = Icons.Rounded.Forum,
                                title = "回复风格",
                                subtitle = "约束 agent 的表达风格，不影响执行",
                                trailingValue = currentReplyTitle,
                                onClick = { replyPickerOpen = true },
                            )
                            SettingsCardDivider()
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 56.dp)
                                    .toggleable(
                                        value = notificationsEnabled && notificationsGranted,
                                        role = Role.Switch,
                                        onValueChange = { applyNotifications(it) },
                                    )
                                    .padding(horizontal = 14.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                SettingsRowIcon(Icons.Rounded.Notifications)
                                Column(modifier = Modifier.weight(1f)) {
                                    Text("后台任务提醒", style = MaterialTheme.typography.bodyMedium)
                                    Text(
                                        text = if (notificationsEnabled && !notificationsGranted) {
                                            "系统通知未授权，请在系统设置开启"
                                        } else {
                                            "离开会话时提醒任务完成或审批"
                                        },
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                                Switch(
                                    checked = notificationsEnabled && notificationsGranted,
                                    onCheckedChange = null,
                                    modifier = Modifier.scale(0.8f),
                                )
                            }
                            if (notificationsEnabled && !notificationsGranted) {
                                SettingsCardDivider()
                                SettingsNavRow(
                                    icon = Icons.Rounded.Notifications,
                                    title = "打开系统通知设置",
                                    subtitle = "前往系统设置允许 Paboot 通知",
                                    onClick = { NotificationPermission.openSettings(context) },
                                )
                            }
                        }

                        val prefError = listOfNotNull(permissionModeError, replyStyleError)
                            .filter { it.isNotBlank() }
                            .joinToString("\n")
                        if (prefError.isNotEmpty()) {
                            Text(
                                text = prefError,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.error,
                                modifier = Modifier.padding(horizontal = 4.dp),
                            )
                        }
                    }

                    if (permissionPickerOpen) {
                        ModalBottomSheet(onDismissRequest = { permissionPickerOpen = false }) {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 20.dp)
                                    .padding(bottom = 28.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Text("新会话默认权限", style = MaterialTheme.typography.titleLarge)
                                Spacer(Modifier.height(4.dp))
                                permissionModeOptions(null, state.bypassAllowed).forEach { (mode, desc) ->
                                    val selected = state.defaultPermissionMode == mode
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clickable {
                                                viewModel.setDefaultPermissionMode(mode)
                                                permissionPickerOpen = false
                                            }
                                            .padding(vertical = 10.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                                    ) {
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(
                                                text = permissionModeLabel(mode),
                                                style = MaterialTheme.typography.bodyLarge,
                                                color = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                                            )
                                            Text(
                                                text = desc,
                                                style = MaterialTheme.typography.bodySmall,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            )
                                        }
                                        if (selected) {
                                            Icon(
                                                Icons.Rounded.Check,
                                                contentDescription = "已选中",
                                                tint = MaterialTheme.colorScheme.primary,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }

                    if (replyPickerOpen) {
                        ModalBottomSheet(onDismissRequest = { replyPickerOpen = false }) {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 20.dp)
                                    .padding(bottom = 28.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Text("回复风格", style = MaterialTheme.typography.titleLarge)
                                Spacer(Modifier.height(4.dp))
                                REPLY_STYLE_OPTIONS.forEach { (mode, title, desc) ->
                                    val selected = state.replyStyleMode == mode
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clickable {
                                                replyPickerOpen = false
                                                if (mode == "custom") {
                                                    replyDraft = state.replyStyleCustom
                                                    replyEditorOpen = true
                                                } else {
                                                    viewModel.setReplyStyleMode(mode)
                                                }
                                            }
                                            .padding(vertical = 10.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                                    ) {
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(
                                                text = title,
                                                style = MaterialTheme.typography.bodyLarge,
                                                color = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                                            )
                                            Text(
                                                text = if (mode == "custom" && state.replyStyleCustom.isNotEmpty()) {
                                                    "已设置，点击编辑"
                                                } else {
                                                    desc
                                                },
                                                style = MaterialTheme.typography.bodySmall,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            )
                                        }
                                        if (selected) {
                                            Icon(
                                                Icons.Rounded.Check,
                                                contentDescription = "已选中",
                                                tint = MaterialTheme.colorScheme.primary,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }

                    if (replyEditorOpen) {
                        AlertDialog(
                            onDismissRequest = { replyEditorOpen = false },
                            title = { Text("自定义回复风格") },
                            text = {
                                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    OutlinedTextField(
                                        value = replyDraft,
                                        onValueChange = { if (it.length <= 2000) replyDraft = it },
                                        modifier = Modifier.fillMaxWidth(),
                                        placeholder = { Text("例如：先说结论再给要点，用大白话，少用术语") },
                                        minLines = 3,
                                        shape = RoundedCornerShape(10.dp),
                                        colors = OutlinedTextFieldDefaults.colors(
                                            unfocusedBorderColor = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.24f),
                                            focusedBorderColor = MaterialTheme.colorScheme.primary,
                                        ),
                                    )
                                    Text(
                                        "最多 2000 字；保存后对所有 runtime 与 agent 生效。",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            },
                            confirmButton = {
                                TextButton(
                                    onClick = {
                                        viewModel.saveReplyStyleCustom(replyDraft)
                                        replyEditorOpen = false
                                    },
                                    enabled = replyDraft.trim().isNotEmpty(),
                                ) { Text("保存") }
                            },
                            dismissButton = {
                                TextButton(onClick = { replyEditorOpen = false }) { Text("取消") }
                            },
                        )
                    }
                }
            }

            // 4. 关于
            SettingsGroup(title = "关于") {
                SettingsKeyValueRow("App 版本", BuildConfig.VERSION_NAME)
                SettingsCardDivider()
                SettingsKeyValueRow("daemon 版本", daemonVersion ?: "未知")
                if (AppUpdater.enabled) {
                    SettingsCardDivider()
                    val checking = updateState is UpdateUiState.Checking
                    SettingsNavRow(
                        icon = Icons.Rounded.SystemUpdate,
                        title = if (checking) "正在检查更新…" else "检查更新",
                        enabled = !checking,
                        onClick = { updateViewModel.check() },
                    )
                }
            }
        }
    }

    if (renameOpen) {
        RenameConnectionDialog(
            initial = SettingsStore.name.orEmpty(),
            onDismiss = { renameOpen = false },
            onSave = { next ->
                SettingsStore.updateConnection(baseUrl, next, baseUrl, token)
                renameOpen = false
            },
        )
    }

    UpdateHost(
        state = updateState,
        onDownload = updateViewModel::download,
        onInstall = updateViewModel::install,
        onRetry = updateViewModel::retry,
        onDismiss = updateViewModel::dismiss,
    )
}

@Composable
private fun SettingsGroup(
    title: String,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(
            text = title,
            style = MaterialTheme.typography.labelLarge,
            fontWeight = FontWeight.SemiBold,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(start = 4.dp),
        )
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(14.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f)),
        ) {
            Column(modifier = Modifier.fillMaxWidth(), content = content)
        }
    }
}

@Composable
private fun SettingsCardDivider() {
    HorizontalDivider(
        modifier = Modifier.padding(horizontal = 14.dp),
        color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f),
    )
}

@Composable
private fun SettingsRowIcon(icon: ImageVector) {
    Surface(
        modifier = Modifier.size(32.dp),
        shape = RoundedCornerShape(9.dp),
        color = MaterialTheme.colorScheme.primary.copy(alpha = 0.11f),
    ) {
        Box(contentAlignment = Alignment.Center) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.primary,
                modifier = Modifier.size(18.dp),
            )
        }
    }
}

@Composable
private fun SettingsKeyValueRow(
    label: String,
    value: String,
    monospace: Boolean = false,
    trailing: @Composable () -> Unit = {},
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.width(4.dp))
        Text(
            text = value,
            style = if (monospace) {
                MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace)
            } else {
                MaterialTheme.typography.bodyMedium
            },
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
            textAlign = androidx.compose.ui.text.style.TextAlign.End,
        )
        trailing()
    }
}

@Composable
private fun SettingsNavRow(
    icon: ImageVector,
    title: String,
    subtitle: String? = null,
    trailingValue: String? = null,
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        SettingsRowIcon(icon)
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (!subtitle.isNullOrBlank()) {
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        if (!trailingValue.isNullOrBlank()) {
            Text(
                text = trailingValue,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Icon(
            imageVector = Icons.AutoMirrored.Rounded.KeyboardArrowRight,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f),
            modifier = Modifier.size(18.dp),
        )
    }
}

@Composable
internal fun DirectoryPickerDialog(
    state: DirectoryPickerUiState,
    onDismiss: () -> Unit,
    onBrowse: (String) -> Unit,
    onToggleHidden: () -> Unit,
    onSelect: () -> Unit,
    title: String = "选择工作区目录",
    selectLabel: String? = null,
    selectEnabled: Boolean? = null,
) {
    when (state) {
        is DirectoryPickerUiState.Error -> {
            AlertDialog(
                onDismissRequest = onDismiss,
                title = { Text("目录加载失败") },
                text = { Text(state.message, color = MaterialTheme.colorScheme.error) },
                confirmButton = { TextButton(onClick = onDismiss) { Text("关闭") } },
            )
        }
        is DirectoryPickerUiState.Ready -> {
            val label = selectLabel ?: if (state.isWorkspace) "已是工作区" else "选择当前文件夹"
            val enabled = (selectEnabled ?: !state.isWorkspace) && !state.navigating
            AlertDialog(
                onDismissRequest = onDismiss,
                title = {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(title)
                        if (state.navigating) {
                            Spacer(modifier = Modifier.width(8.dp))
                            CircularProgressIndicator(
                                modifier = Modifier.size(16.dp),
                                strokeWidth = 2.dp,
                            )
                        }
                    }
                },
                text = {
                    key(state.path) {
                        Column(
                            modifier = Modifier
                                .heightIn(max = 420.dp)
                                .verticalScroll(rememberScrollState()),
                        ) {
                            Text(
                                state.path,
                                style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                            state.parent?.let { parent ->
                                TextButton(
                                    onClick = { onBrowse(parent) },
                                    enabled = !state.navigating,
                                ) { Text("返回上一级") }
                            }
                            TextButton(onClick = onToggleHidden, enabled = !state.navigating) {
                                Text(if (state.showHidden) "隐藏隐藏目录" else "显示隐藏目录")
                            }
                            state.entries.forEach { entry ->
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable(enabled = !state.navigating) { onBrowse(entry.path) }
                                        .padding(vertical = 8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        "📁 ${entry.name}",
                                        style = MaterialTheme.typography.bodyMedium,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f, fill = false),
                                    )
                                    if (entry.isWorkspace) {
                                        Spacer(modifier = Modifier.width(6.dp))
                                        Text(
                                            "已是工作区",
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
                    TextButton(onClick = onSelect, enabled = enabled) { Text(label) }
                },
                dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } },
            )
        }
    }
}

/** 地址隐藏态：不泄露任何主机/端口信息，点眼睛才显示真实地址。 */
private const val HIDDEN_ADDRESS = "••••••••"

/** 重命名连接：写回 SettingsStore（含当前生效的连接），不做重连。 */
@Composable
private fun RenameConnectionDialog(
    initial: String,
    onDismiss: () -> Unit,
    onSave: (String) -> Unit,
) {
    var draft by remember { mutableStateOf(initial) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("重命名连接") },
        text = {
            OutlinedTextField(
                value = draft,
                onValueChange = { draft = it },
                singleLine = true,
                label = { Text("名称") },
                placeholder = { Text("未命名") },
                modifier = Modifier.fillMaxWidth(),
            )
        },
        confirmButton = {
            TextButton(onClick = { onSave(draft.trim()) }) { Text("保存") }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("取消") }
        },
    )
}
