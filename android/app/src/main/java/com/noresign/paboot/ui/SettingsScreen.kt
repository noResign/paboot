package com.noresign.paboot.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import com.noresign.paboot.ui.identity.permissionModeLabel
import com.noresign.paboot.ui.identity.permissionModeOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.scale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.Dp
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.noresign.paboot.BuildConfig
import com.noresign.paboot.data.local.SettingsStore
import com.noresign.paboot.data.update.AppUpdater
import com.noresign.paboot.notify.NotificationPermission
import com.noresign.paboot.notify.RunWatchCenter
import com.noresign.paboot.ui.update.UpdateHost
import com.noresign.paboot.viewmodel.DirectoryPickerUiState
import com.noresign.paboot.viewmodel.SettingsUiState
import com.noresign.paboot.viewmodel.SettingsViewModel
import com.noresign.paboot.viewmodel.UpdateUiState
import com.noresign.paboot.viewmodel.UpdateViewModel

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(
    onReconnect: () -> Unit,
    onManageWorkspaces: () -> Unit,
    onManageProviders: () -> Unit,
    onManageMcpSkills: (String?) -> Unit,
    bottomOverlayPadding: Dp = 0.dp,
    viewModel: SettingsViewModel = viewModel(),
    updateViewModel: UpdateViewModel = viewModel(),
) {
    val uiState by viewModel.uiState.collectAsState()
    val updateState by updateViewModel.uiState.collectAsState()
    val selectedWorkspaceId by viewModel.selectedWorkspaceId.collectAsState()
    val permissionModeError by viewModel.permissionModeError.collectAsState()
    val replyStyleError by viewModel.replyStyleError.collectAsState()
    val baseUrl = SettingsStore.baseUrl ?: ""
    val token = SettingsStore.token ?: ""
    val daemonVersion = (uiState as? SettingsUiState.Ready)?.version

    val context = LocalContext.current
    // 地址默认完全隐藏；眼睛按钮临时显示完整地址（不落盘）。
    var showAddress by remember { mutableStateOf(false) }
    var renameOpen by remember { mutableStateOf(false) }
    // Reply style: the custom-text editor is a dialog, not an inline field.
    var replyEditorOpen by remember { mutableStateOf(false) }
    var replyDraft by remember { mutableStateOf("") }
    var notificationsEnabled by remember { mutableStateOf(SettingsStore.backgroundNotifications) }
    var notificationsGranted by remember { mutableStateOf(NotificationPermission.isGranted(context)) }
    val notificationPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { notificationsGranted = NotificationPermission.isGranted(context) }

    // 从系统通知设置页返回时刷新授权状态（用户在那边开关了通知）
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
                .padding(start = 20.dp, top = 20.dp, end = 20.dp, bottom = 20.dp + bottomOverlayPadding),
            verticalArrangement = Arrangement.spacedBy(20.dp),
        ) {
            SectionTitle("连接")
            val name = SettingsStore.name
            InfoRow(
                "名称",
                when {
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
            InfoRow(
                "服务器地址",
                when {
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
            InfoRow("token", if (token.isBlank()) "未配置" else "••••••••")
            if (renameOpen) {
                RenameConnectionDialog(
                    initial = name.orEmpty(),
                    onDismiss = { renameOpen = false },
                    onSave = { next ->
                        // updateConnection 会同时更新当前生效的连接名（若地址匹配）。
                        SettingsStore.updateConnection(baseUrl, next, baseUrl, token)
                        renameOpen = false
                    },
                )
            }
            OutlinedButton(onClick = onReconnect, modifier = Modifier.fillMaxWidth()) {
                Text("重新连接")
            }

            when (val state = uiState) {
                is SettingsUiState.Loading -> CircularProgressIndicator()
                is SettingsUiState.Error -> {
                    Text(state.message, color = MaterialTheme.colorScheme.error)
                    OutlinedButton(onClick = viewModel::load) { Text("重试") }
                }
                is SettingsUiState.Ready -> {
                    SectionTitle("工作区")
                    val currentWorkspace = state.workspaces.find { it.id == selectedWorkspaceId }
                    val currentWorkspaceLabel = when {
                        currentWorkspace == null -> "未选择"
                        currentWorkspace.isPersonalSpace() -> workspaceDisplayName(currentWorkspace) ?: "个人空间"
                        else -> currentWorkspace.path
                    }
                    InfoRow(
                        "当前工作区",
                        currentWorkspaceLabel,
                        monospace = currentWorkspace?.isPersonalSpace() != true,
                    )
                    OutlinedButton(
                        onClick = onManageWorkspaces,
                        modifier = Modifier.fillMaxWidth(),
                    ) { Text("管理工作区") }

                    SectionTitle("模型 Provider")
                    Text(
                        "builtin runtime 与 Memory 共用 provider 目录；API key 只写入 daemon 本机。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    OutlinedButton(
                        onClick = onManageProviders,
                        modifier = Modifier.fillMaxWidth(),
                    ) { Text("管理模型 Provider") }

                    SectionTitle("MCP & 技能")
                    Text(
                        "自定义 MCP server（stdio 或远程）与技能；对所有 runtime 自动生效。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    OutlinedButton(
                        onClick = { onManageMcpSkills(selectedWorkspaceId) },
                        modifier = Modifier.fillMaxWidth(),
                    ) { Text("管理 MCP 与技能") }

                    // 语音识别的 Key 移到「模型 Provider」页（配模型时一起配），
                    // 这里只留一句指路，避免同一个 key 在两处各配一次。
                    Text(
                        "语音识别用的 DeepSeek Key 在「模型 Provider」里填写。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )

                    SectionTitle("新会话默认权限")
                    permissionModeOptions(null, state.bypassAllowed).forEach { (mode, desc) ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { viewModel.setDefaultPermissionMode(mode) }
                                .padding(vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            RadioButton(
                                selected = state.defaultPermissionMode == mode,
                                onClick = { viewModel.setDefaultPermissionMode(mode) },
                            )
                            Spacer(modifier = Modifier.width(8.dp))
                            Column(modifier = Modifier.weight(1f)) {
                                Text(permissionModeLabel(mode), style = MaterialTheme.typography.bodyMedium)
                                Text(
                                    desc,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }

                    permissionModeError?.let {
                        Text(
                            text = it,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.error,
                        )
                    }

                    SectionTitle("回复风格")
                    Text(
                        "对所有 runtime 与会话生效（计划任务的命令任务除外）。只约束 agent 怎么跟你说话，不影响执行。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    listOf(
                        Triple("brief", "简洁", "省措辞、不省信息，先结论后要点（推荐）"),
                        Triple("detailed", "详细", "讲全讲细，不刻意压缩"),
                        Triple("custom", "自定义", "用自己的风格提示词"),
                        Triple("off", "关闭", "不注入，用 agent 原生风格"),
                    ).forEach { (mode, title, desc) ->
                        val selectReplyMode: () -> Unit = {
                            if (mode == "custom") {
                                replyDraft = state.replyStyleCustom
                                replyEditorOpen = true
                            } else {
                                viewModel.setReplyStyleMode(mode)
                            }
                        }
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable(onClick = selectReplyMode)
                                .padding(vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            RadioButton(
                                selected = state.replyStyleMode == mode,
                                onClick = selectReplyMode,
                            )
                            Spacer(modifier = Modifier.width(8.dp))
                            Column(modifier = Modifier.weight(1f)) {
                                Text(title, style = MaterialTheme.typography.bodyMedium)
                                Text(
                                    if (mode == "custom" && state.replyStyleCustom.isNotEmpty()) {
                                        "已设置，点击编辑"
                                    } else {
                                        desc
                                    },
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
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
                                        // The theme's outline (#E3EAE6) is a hairline; on the
                                        // dialog surface it reads as no border at all.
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
                    replyStyleError?.let {
                        Text(
                            text = it,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.error,
                        )
                    }

                    SectionTitle("通知")
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 48.dp)
                                .toggleable(
                                    value = notificationsEnabled && notificationsGranted,
                                    role = Role.Switch,
                                    onValueChange = { applyNotifications(it) },
                                ),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                "后台任务提醒",
                                style = MaterialTheme.typography.bodyMedium,
                                modifier = Modifier.weight(1f),
                            )
                            Spacer(modifier = Modifier.width(12.dp))
                            Switch(
                                checked = notificationsEnabled && notificationsGranted,
                                onCheckedChange = null,
                                modifier = Modifier.scale(0.7f),
                            )
                        }
                        Text(
                            "任务完成、失败或需要审批时，若你不在该会话页就弹系统通知",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        if (notificationsEnabled && !notificationsGranted) {
                            Text(
                                text = "系统通知未授权，点击前往设置开启",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.primary,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { NotificationPermission.openSettings(context) }
                                    .padding(vertical = 8.dp),
                            )
                        }
                    }

                    // 没有配置更新通道（公开构建）时不显示入口
                    if (AppUpdater.enabled) {
                        SectionTitle("客户端更新")
                        val checking = updateState is UpdateUiState.Checking
                        OutlinedButton(
                            onClick = { updateViewModel.check() },
                            enabled = !checking,
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            if (checking) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(16.dp),
                                    strokeWidth = 2.dp,
                                )
                                Spacer(modifier = Modifier.width(8.dp))
                                Text("正在检查…")
                            } else {
                                Text("检查更新")
                            }
                        }
                    }
                }
            }

            SectionTitle("关于")
            InfoRow("App 版本", BuildConfig.VERSION_NAME)
            InfoRow("daemon 版本", daemonVersion ?: "未知")
        }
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
            // 默认文案面向「新增工作区」；浏览根等其它用途可覆盖（见 FilesScreen）。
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
                    // 切目录时保留上一级列表（标题旁转圈），不把整块内容换成加载态。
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

@Composable
private fun SectionTitle(text: String) {
    Text(text, style = MaterialTheme.typography.titleMedium)
}

@Composable
private fun InfoRow(
    label: String,
    value: String,
    monospace: Boolean = false,
    trailing: @Composable () -> Unit = {},
) {
    Column(modifier = Modifier.fillMaxWidth()) {
        Text(label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                value,
                style = if (monospace) {
                    MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace)
                } else {
                    MaterialTheme.typography.bodyMedium
                },
                maxLines = if (monospace) 3 else 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            trailing()
        }
    }
}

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
