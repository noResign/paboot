package com.noresign.paboot.ui

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.BackHandler
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import android.widget.Toast
import androidx.core.content.ContextCompat
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.foundation.lazy.LazyColumn
import com.noresign.paboot.network.daemon.dto.AgentProfileDto
import com.noresign.paboot.network.daemon.dto.RoomCapacityDto
import com.noresign.paboot.network.daemon.dto.SessionAgentDto
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import com.noresign.paboot.audio.PcmWavRecorder
import com.noresign.paboot.ui.chat.ChatImagePrep
import com.noresign.paboot.ui.chat.ForwardMessageSheet
import com.noresign.paboot.ui.chat.QuickPromptBar
import com.noresign.paboot.ui.chat.QuickPromptsSheet
import com.noresign.paboot.ui.chat.SessionOverviewSheet
import com.noresign.paboot.ui.identity.agentColor
import com.noresign.paboot.ui.identity.clampPermissionMode
import com.noresign.paboot.ui.identity.permissionModeLabel
import com.noresign.paboot.ui.identity.permissionModeOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.viewmodel.compose.viewModel
import com.noresign.paboot.ui.theme.LocalSemanticColors
import com.noresign.paboot.data.local.SecretStore
import com.noresign.paboot.data.local.SettingsStore
import com.noresign.paboot.notify.NotificationPermission
import com.noresign.paboot.notify.RunNotifications
import com.noresign.paboot.notify.ChatVisibility
import com.noresign.paboot.viewmodel.SessionPermissionsUiState
import com.noresign.paboot.ui.chat.InputBar
import com.noresign.paboot.ui.chat.MentionCandidate
import com.noresign.paboot.ui.chat.MentionOverlayBar
import com.noresign.paboot.ui.chat.MessageList
import com.noresign.paboot.ui.chat.VoiceInputOverlay
import com.noresign.paboot.ui.chat.PermissionDialog
import com.noresign.paboot.ui.chat.toolLabel
import com.noresign.paboot.model.chat.ContextUsage
import com.noresign.paboot.model.chat.runtimeQuotaBadge
import com.noresign.paboot.ui.component.ContextRing
import com.noresign.paboot.util.formatTokens
import com.noresign.paboot.viewmodel.ChatViewModel

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ChatScreen(
    sessionId: String?,
    onBack: () -> Unit,
    onReconnect: () -> Unit,
    onManageWorkspaces: () -> Unit,
    onManageBots: (String?) -> Unit,
    onManageProviders: () -> Unit,
    onManageMcpSkills: (String?) -> Unit,
    onOpenSession: (String) -> Unit,
    viewModel: ChatViewModel = viewModel(),
) {
    val messages by viewModel.messages.collectAsStateWithLifecycle()
    val attachments by viewModel.attachments.collectAsStateWithLifecycle()
    val streaming by viewModel.streaming.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    val historyLoading by viewModel.historyLoading.collectAsStateWithLifecycle()
    val hasMoreHistory by viewModel.hasMoreHistory.collectAsStateWithLifecycle()
    val loadingMoreHistory by viewModel.loadingMoreHistory.collectAsStateWithLifecycle()
    val loadMoreError by viewModel.loadMoreError.collectAsStateWithLifecycle()
    val prependEvent by viewModel.prependEvent.collectAsStateWithLifecycle()
    val permission by viewModel.permission.collectAsStateWithLifecycle()
    val error by viewModel.error.collectAsStateWithLifecycle()
    val title by viewModel.sessionTitle.collectAsStateWithLifecycle()
    val runtime by viewModel.sessionRuntime.collectAsStateWithLifecycle()
    val directAgentId by viewModel.directAgentId.collectAsStateWithLifecycle()
    val directAgentName by viewModel.directAgentName.collectAsStateWithLifecycle()
    val isDirectBot = directAgentId != null
    val quickPrompts by viewModel.quickPrompts.collectAsStateWithLifecycle()
    val quickPromptsSupported by viewModel.quickPromptsSupported.collectAsStateWithLifecycle()
    val quickPromptSaving by viewModel.quickPromptSaving.collectAsStateWithLifecycle()
    val quickPromptError by viewModel.quickPromptError.collectAsStateWithLifecycle()
    val forwardTargets by viewModel.forwardTargets.collectAsStateWithLifecycle()
    val forwardTargetsLoading by viewModel.forwardTargetsLoading.collectAsStateWithLifecycle()
    val forwardSubmitting by viewModel.forwardSubmitting.collectAsStateWithLifecycle()
    val forwardError by viewModel.forwardError.collectAsStateWithLifecycle()
    val deletingSession by viewModel.deletingSession.collectAsStateWithLifecycle()
    val contextUsage by viewModel.contextUsage.collectAsStateWithLifecycle()
    val permissionSubmitting by viewModel.permissionSubmitting.collectAsStateWithLifecycle()
    val permissionInputError by viewModel.permissionInputError.collectAsStateWithLifecycle()
    val sessionAgents by viewModel.sessionAgents.collectAsStateWithLifecycle()
    val roomCapacity by viewModel.roomCapacity.collectAsStateWithLifecycle()
    val agentsSupported by viewModel.agentsSupported.collectAsStateWithLifecycle()
    val workspaceAgents by viewModel.workspaceAgents.collectAsStateWithLifecycle()
    val agentError by viewModel.agentError.collectAsStateWithLifecycle()
    var chatTab by remember { mutableStateOf(ChatTab.Conversation) }
    val sessionPermissions by viewModel.sessionPermissions.collectAsStateWithLifecycle()
    val sessionPermissionMode by viewModel.sessionPermissionMode.collectAsStateWithLifecycle()
    val sessionMemoryMode by viewModel.sessionMemoryMode.collectAsStateWithLifecycle()
    val bypassAllowed by viewModel.bypassAllowed.collectAsStateWithLifecycle()
    val reconnecting by viewModel.reconnecting.collectAsStateWithLifecycle()
    val activeSessionId by viewModel.activeSessionId.collectAsStateWithLifecycle()
    val sessionModel by viewModel.sessionModel.collectAsStateWithLifecycle()
    val sessionModelParameters by viewModel.sessionModelParameters.collectAsStateWithLifecycle()
    val models by viewModel.models.collectAsStateWithLifecycle()
    val modelsLoading by viewModel.modelsLoading.collectAsStateWithLifecycle()
    val modelsError by viewModel.modelsError.collectAsStateWithLifecycle()
    val quota by viewModel.quota.collectAsStateWithLifecycle()
    val transcribing by viewModel.transcribing.collectAsStateWithLifecycle()
    val voiceError by viewModel.voiceError.collectAsStateWithLifecycle()
    val overviewItems by viewModel.overviewItems.collectAsStateWithLifecycle()
    val overviewLoading by viewModel.overviewLoading.collectAsStateWithLifecycle()
    val overviewSaving by viewModel.overviewSaving.collectAsStateWithLifecycle()
    val overviewOrganizing by viewModel.overviewOrganizing.collectAsStateWithLifecycle()
    val overviewError by viewModel.overviewError.collectAsStateWithLifecycle()
    val currentSessionId = activeSessionId ?: sessionId

    val snackbarHostState = remember { SnackbarHostState() }
    val context = LocalContext.current
    val focusManager = LocalFocusManager.current
    val keyboardController = LocalSoftwareKeyboardController.current
    // TextFieldValue 才能把语音识别结果追加到末尾并把光标放到末尾。
    var input by rememberSaveable(stateSaver = TextFieldValue.Saver) {
        mutableStateOf(TextFieldValue(""))
    }
    var selectedTab by rememberSaveable { mutableStateOf(MainTab.Sessions) }
    var composerVisible by rememberSaveable { mutableStateOf(true) }
    var showSessionTasks by remember { mutableStateOf(false) }
    // Hoisted so switching Files/Tasks/Settings and back does not reset the
    // transcript scroll and flash the first message before re-attaching to the bottom.
    val messageListState = rememberLazyListState()
    var scrollToBottomNonce by remember { mutableStateOf(0) }
    val tabStateHolder = rememberSaveableStateHolder()
    var showModels by remember { mutableStateOf(false) }
    var showSessionMenu by remember { mutableStateOf(false) }
    var showOverviewSheet by remember { mutableStateOf(false) }
    var showQuickPromptsSheet by remember { mutableStateOf(false) }
    var confirmDirectReset by remember { mutableStateOf(false) }
    var confirmDirectClearHistory by remember { mutableStateOf(false) }
    var forwardDraft by remember { mutableStateOf<Pair<String?, String>?>(null) }

    val quickPromptScopeKey = remember(directAgentId, currentSessionId) {
        directAgentId?.let { "agent:$it" } ?: currentSessionId?.let { "session:$it" }
    }
    var quickPromptBarVisible by remember(quickPromptScopeKey, isDirectBot) {
        mutableStateOf(
            quickPromptScopeKey?.let { SettingsStore.quickPromptBarVisible(it, defaultVisible = isDirectBot) }
                ?: isDirectBot,
        )
    }

    fun applyQuickPromptText(text: String) {
        input = TextFieldValue(text = text, selection = TextRange(text.length))
        composerVisible = true
    }

    LaunchedEffect(runtime) {
        if (!runtime.isNullOrBlank()) viewModel.loadModels()
    }

    // Resolve the actual active model (falling back to the runtime's default
    // catalogue entry ONLY when `sessionModel` is null; an explicit unknown model
    // id stays displayed as-is instead of being mislabelled as the default).
    val activeModelOption = if (sessionModel != null) {
        models.find { it.id == sessionModel }
    } else {
        models.find { it.isDefault } ?: models.firstOrNull()
    }
    val activeModelId = sessionModel ?: activeModelOption?.id
    val directWorkspaceAgent = directAgentId?.let { id -> workspaceAgents.find { it.id == id } }
    val isDirectReadOnlyBot = isDirectBot && (
        sessionAgents.find { it.id == directAgentId }?.readOnly
            ?: directWorkspaceAgent?.readOnly
            ?: false
    )
    val isDirectSpaceManagerOffline = isDirectBot &&
        directWorkspaceAgent != null &&
        directWorkspaceAgent.systemRole == "space_manager" &&
        directWorkspaceAgent.enabled &&
        !directWorkspaceAgent.online
    val primaryParam = activeModelOption?.parameters?.firstOrNull()
    val activeParamId = primaryParam?.let { param ->
        sessionModelParameters[param.id] ?: param.defaultId
    }
    val activeParameterLabel = primaryParam?.let { param ->
        activeParamId?.let { id -> param.values.find { it.id == id }?.label?.ifBlank { id } ?: id }
    }
    val distinctProviders = remember(models) {
        models.mapNotNull { option ->
            option.providerLabel?.takeIf { it.isNotBlank() }
                ?: option.id.substringBefore(':', "").takeIf { it.isNotEmpty() && option.id.contains(':') }
        }.distinct()
    }
    val hasMultipleProviders = distinctProviders.size >= 2
    val activeProviderName = if (hasMultipleProviders && activeModelOption != null) {
        activeModelOption.providerLabel?.takeIf { it.isNotBlank() }
            ?: activeModelOption.id.substringBefore(':', "").takeIf { it.isNotEmpty() && activeModelOption.id.contains(':') }
    } else {
        null
    }
    val baseModelLabel = listOfNotNull(
        activeModelOption?.let { it.label.ifBlank { it.id } } ?: sessionModel ?: "模型",
        activeParameterLabel,
    ).joinToString(" ")
    val modelDisplayLabel = if (activeProviderName != null) {
        "$activeProviderName · $baseModelLabel"
    } else {
        baseModelLabel
    }

    val notificationPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { }
    val imagePicker = rememberLauncherForActivityResult(
        ActivityResultContracts.PickMultipleVisualMedia(8)
    ) { uris ->
        uris.take(8).forEach { uri ->
            scope.launch {
                ChatImagePrep.prepare(context, uri)
                    .onSuccess { viewModel.attachImage(it.bytes, it.contentType, uri) }
                    .onFailure {
                        Toast.makeText(
                            context,
                            it.message ?: "图片处理失败",
                            Toast.LENGTH_SHORT,
                        ).show()
                    }
            }
        }
    }

    var recording by remember { mutableStateOf(false) }
    var cancelArmed by remember { mutableStateOf(false) }
    var voiceLevel by remember { mutableStateOf(0f) }
    val recorder = remember { PcmWavRecorder() }
    val micPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        Toast.makeText(
            context,
            if (granted) "已授权，请再次按住说话" else "没有麦克风权限，请在系统设置中开启",
            Toast.LENGTH_SHORT,
        ).show()
    }

    fun hasMicPermission(): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED

    fun stopRecording(cancel: Boolean) {
        if (!recording) return
        recording = false
        cancelArmed = false
        voiceLevel = 0f
        scope.launch {
            val audio = withContext(Dispatchers.IO) {
                if (cancel) {
                    recorder.cancel()
                    null
                } else {
                    recorder.stop()
                }
            }
            if (cancel) return@launch
            if (audio == null) {
                Toast.makeText(context, "没有识别到语音，请再说一次", Toast.LENGTH_SHORT).show()
            } else {
                viewModel.transcribe(audio.wav)
            }
        }
    }

    fun startRecording() {
        if (recording || transcribing) return
        if (!SecretStore.hasAsrApiKey()) {
            Toast.makeText(
                context,
                "请先在「模型 Provider」页配置 DeepSeek API Key",
                Toast.LENGTH_SHORT,
            ).show()
            return
        }
        if (!hasMicPermission()) {
            micPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
            return
        }
        cancelArmed = false
        voiceLevel = 0f
        val started = recorder.start(
            onLevel = { voiceLevel = it },
            onMaxDuration = { stopRecording(cancel = false) },
        )
        if (started) {
            recording = true
        } else {
            Toast.makeText(context, "无法启动录音", Toast.LENGTH_SHORT).show()
        }
    }

    val voiceLifecycle = LocalLifecycleOwner.current
    DisposableEffect(voiceLifecycle, recorder) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) {
                recorder.cancel()
                recording = false
                cancelArmed = false
                voiceLevel = 0f
            }
        }
        voiceLifecycle.lifecycle.addObserver(observer)
        onDispose {
            voiceLifecycle.lifecycle.removeObserver(observer)
            recorder.cancel()
        }
    }

    LaunchedEffect(Unit) {
        viewModel.transcripts.collect { text ->
            input = appendVoiceTranscript(input, text)
        }
    }
    LaunchedEffect(voiceError) {
        voiceError?.let {
            Toast.makeText(context, it, Toast.LENGTH_SHORT).show()
            viewModel.consumeVoiceError()
        }
    }

    LaunchedEffect(sessionId) {
        // 人已经进来了，这条会话的旧提醒就没用了
        sessionId?.let { RunNotifications.clear(context, it) }
        viewModel.load(sessionId)
    }
    // The view model remains alive while browsing files or settings, but the conversation
    // is no longer visible and must not suppress run notifications.
    LaunchedEffect(selectedTab, activeSessionId) {
        if (selectedTab == MainTab.Sessions) ChatVisibility.enter(activeSessionId)
        else ChatVisibility.exit(activeSessionId)
    }
    // 任务真的跑起来了才要通知权限：此刻用途最明确，也最不像「一进来就要权限」
    LaunchedEffect(streaming) {
        if (!streaming || SettingsStore.notificationPromptShown) return@LaunchedEffect
        if (NotificationPermission.isGranted(context)) return@LaunchedEffect
        val permission = NotificationPermission.requiredPermission ?: return@LaunchedEffect
        SettingsStore.notificationPromptShown = true
        notificationPermissionLauncher.launch(permission)
    }
    LaunchedEffect(error) {
        error?.let {
            snackbarHostState.showSnackbar(it)
            viewModel.consumeError()
        }
    }

    LaunchedEffect(isDirectBot) {
        if (isDirectBot && chatTab != ChatTab.Conversation) {
            chatTab = ChatTab.Conversation
        }
    }

    BackHandler(enabled = selectedTab != MainTab.Sessions) {
        selectedTab = MainTab.Sessions
    }

    if (selectedTab == MainTab.Sessions) Scaffold(
        topBar = {
            Column {
            TopAppBar(
                title = {
                    Column {
                        Text(title ?: "新会话", maxLines = 1, overflow = TextOverflow.Ellipsis)
                        // 顶栏只留 runtime：谁是主答对用户不可感知，不需要一个标签。
                        runtime?.let { runtimeName ->
                            Text(
                                text = runtimeName,
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                    }
                },
                actions = {
                    contextUsage?.let { ContextIndicator(it) }
                    Box {
                        IconButton(onClick = { showSessionMenu = true }) {
                            Icon(Icons.Rounded.Tune, contentDescription = "会话设置")
                        }
                        DropdownMenu(
                            expanded = showSessionMenu,
                            onDismissRequest = { showSessionMenu = false },
                        ) {
                            if (currentSessionId != null) {
                                DropdownMenuItem(
                                    text = { Text("会话概览") },
                                    onClick = {
                                        showSessionMenu = false
                                        viewModel.loadSessionOverview(currentSessionId, silent = false)
                                        showOverviewSheet = true
                                    },
                                )
                                HorizontalDivider()
                            }
                            if (isDirectBot && currentSessionId != null) {
                                DropdownMenuItem(
                                    text = { Text("清空上下文") },
                                    enabled = !streaming,
                                    onClick = {
                                        showSessionMenu = false
                                        confirmDirectReset = true
                                    },
                                )
                                DropdownMenuItem(
                                    text = {
                                        Text("清空聊天记录", color = MaterialTheme.colorScheme.error)
                                    },
                                    enabled = !streaming && !deletingSession,
                                    onClick = {
                                        showSessionMenu = false
                                        confirmDirectClearHistory = true
                                    },
                                )
                                HorizontalDivider()
                            } else if (!isDirectBot && agentsSupported && currentSessionId != null) {
                                // 只在 daemon 支持且非 1:1 Bot 会话时出现：1:1 会话禁止加人/扩成群聊，
                                // 显示入口点击后必报 409。
                                DropdownMenuItem(
                                    text = {
                                        Text("Bots：${sessionAgents.size} 个")
                                    },
                                    onClick = {
                                        showSessionMenu = false
                                        // 切到助手 tab；顺手刷新候选池，用户可能刚在
                                        // 别处建过新 agent，别让他看到过期的列表。
                                        viewModel.refreshWorkspaceAgents()
                                        chatTab = ChatTab.Assistants
                                    },
                                )
                                HorizontalDivider()
                            }
                            if (quickPromptsSupported && (currentSessionId != null || isDirectBot)) {
                                DropdownMenuItem(
                                    text = { Text("快捷输入") },
                                    onClick = {
                                        showSessionMenu = false
                                        viewModel.loadQuickPrompts()
                                        showQuickPromptsSheet = true
                                    },
                                )
                                HorizontalDivider()
                            }
                            Text(
                                "权限模式",
                                modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 4.dp),
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            if (isDirectReadOnlyBot) {
                                DropdownMenuItem(
                                    text = { Text("Read-only（Bot 只读已锁定）") },
                                    enabled = false,
                                    trailingIcon = {
                                        Icon(Icons.Rounded.Check, contentDescription = "当前权限模式")
                                    },
                                    onClick = {},
                                )
                            } else {
                                val effectiveMode = clampPermissionMode(sessionPermissionMode, bypassAllowed)
                                permissionModeOptions(runtime, bypassAllowed).forEach { (mode, _) ->
                                    DropdownMenuItem(
                                        text = { Text(permissionModeLabel(mode)) },
                                        trailingIcon = {
                                            if (effectiveMode == mode) {
                                                Icon(Icons.Rounded.Check, contentDescription = "当前权限模式")
                                            }
                                        },
                                        onClick = {
                                            showSessionMenu = false
                                            viewModel.updateSessionPermissionMode(mode)
                                        },
                                    )
                                }
                            }
                            HorizontalDivider()
                            listOf(
                                "normal" to "记忆：正常",
                                "no_injection" to "记忆：只记录，不注入",
                                "off" to "记忆：本会话关闭",
                            ).forEach { (mode, label) ->
                                DropdownMenuItem(
                                    text = { Text(label) },
                                    enabled = currentSessionId != null,
                                    trailingIcon = {
                                        if (sessionMemoryMode == mode) {
                                            Icon(Icons.Rounded.Check, contentDescription = "当前记忆模式")
                                        }
                                    },
                                    onClick = {
                                        showSessionMenu = false
                                        viewModel.updateSessionMemoryMode(mode)
                                    },
                                )
                            }
                            HorizontalDivider()
                            DropdownMenuItem(
                                text = { Text("模型：$modelDisplayLabel") },
                                onClick = {
                                    showSessionMenu = false
                                    viewModel.loadModels()
                                    showModels = true
                                },
                            )
                            HorizontalDivider()
                            DropdownMenuItem(
                                text = { Text("定时任务") },
                                enabled = currentSessionId != null,
                                onClick = {
                                    showSessionMenu = false
                                    showSessionTasks = true
                                },
                            )
                            DropdownMenuItem(
                                text = { Text("权限设置") },
                                enabled = activeSessionId != null,
                                onClick = {
                                    showSessionMenu = false
                                    viewModel.openSessionPermissions()
                                },
                            )
                        }
                    }
                },
            )
            // 群聊才有 tab 行：单聊里「对话 / 助手」没有区别，加一个永远只有一个
            // 选项的 tab 栏只是噪音（07-client §3.1）。
            if (!isDirectBot && sessionAgents.size > 1) {
                Row(
                    Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 4.dp),
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    ChatTab.entries.forEach { tab ->
                        val selected = chatTab == tab
                        Text(
                            text = if (tab == ChatTab.Assistants) {
                                "Bots · ${sessionAgents.size}"
                            } else {
                                "对话"
                            },
                            style = MaterialTheme.typography.labelLarge,
                            color = if (selected) {
                                MaterialTheme.colorScheme.primary
                            } else {
                                MaterialTheme.colorScheme.onSurfaceVariant
                            },
                            modifier = Modifier
                                .clip(RoundedCornerShape(8.dp))
                                .clickable { chatTab = tab }
                                .padding(horizontal = 10.dp, vertical = 4.dp),
                        )
                    }
                }
            }
            }
        },
        snackbarHost = { SnackbarHost(snackbarHostState) },
        bottomBar = {
            Column {
                if (reconnecting) {
                    ReconnectBanner()
                }
                if (isDirectSpaceManagerOffline) {
                    Surface(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable {
                                focusManager.clearFocus()
                                keyboardController?.hide()
                                selectedTab = MainTab.Settings
                            },
                        color = MaterialTheme.colorScheme.secondaryContainer,
                    ) {
                        Text(
                            text = "空间管家基于 Builtin 运行，点此前往「设置 → 模型」配置模型 Provider",
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSecondaryContainer,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                        )
                    }
                }
                val mentionCandidates = remember(isDirectBot, sessionAgents, workspaceAgents) {
                    if (isDirectBot) {
                        emptyList()
                    } else {
                        val memberIds = sessionAgents.mapTo(mutableSetOf()) { it.id }
                        buildList {
                            sessionAgents.forEach { add(MentionCandidate(it.id, it.name)) }
                            workspaceAgents
                                .filter { it.enabled && it.id !in memberIds }
                                .forEach { add(MentionCandidate(it.id, it.name)) }
                        }
                    }
                }
                if (composerVisible) {
                    MentionOverlayBar(
                        input = input,
                        candidates = mentionCandidates,
                        onInputChange = { input = it },
                    )
                    if (
                        quickPromptsSupported &&
                        quickPromptScopeKey != null &&
                        quickPromptBarVisible &&
                        (quickPrompts.isNotEmpty() || isDirectBot)
                    ) {
                        QuickPromptBar(
                            prompts = quickPrompts,
                            onPick = { applyQuickPromptText(it.content) },
                            onManage = {
                                viewModel.loadQuickPrompts()
                                showQuickPromptsSheet = true
                            },
                        )
                    }
                }
                FloatingBottomBar(
                    selected = MainTab.Sessions,
                    onSelect = { tab ->
                        focusManager.clearFocus()
                        keyboardController?.hide()
                        if (tab == MainTab.Sessions) onBack() else selectedTab = tab
                    },
                    composerVisible = composerVisible,
                    onToggle = {
                        if (composerVisible) {
                            focusManager.clearFocus()
                            keyboardController?.hide()
                        }
                        composerVisible = !composerVisible
                    },
                    composer = {
                        Box {
                            InputBar(
                                input = input,
                                streaming = streaming,
                                recording = recording,
                                transcribing = transcribing,
                                attachments = attachments,
                                uploading = attachments.any { it.uploading },
                                canAttach = true,
                                mentionAgents = mentionCandidates,
                                onPickImages = {
                                    imagePicker.launch(
                                        PickVisualMediaRequest(
                                            ActivityResultContracts.PickVisualMedia.ImageOnly,
                                        ),
                                    )
                                },
                                onRemoveAttachment = viewModel::removeAttachment,
                                onInputChange = { input = it },
                                onSend = {
                                    scrollToBottomNonce += 1
                                    viewModel.send(input.text)
                                    input = TextFieldValue("")
                                },
                                onStop = viewModel::stop,
                                onMicPress = { startRecording() },
                                onMicRelease = { stopRecording(cancel = false) },
                                onMicCancel = { stopRecording(cancel = true) },
                                onMicCancelArmed = { cancelArmed = it },
                            )
                            VoiceInputOverlay(
                                recording = recording,
                                transcribing = transcribing,
                                cancelArmed = cancelArmed,
                                level = voiceLevel,
                                modifier = Modifier.matchParentSize(),
                            )
                        }
                    },
                )
            }
        },
    ) { innerPadding ->
        if (chatTab == ChatTab.Assistants) {
            AssistantTabContent(
                agents = sessionAgents,
                workspaceAgents = workspaceAgents,
                capacity = roomCapacity,
                onResetContext = viewModel::resetAgentContext,
                onAddAgent = viewModel::addSessionAgent,
                onRemoveAgent = viewModel::removeSessionAgent,
                modifier = Modifier
                    .fillMaxSize()
                    .padding(top = innerPadding.calculateTopPadding()),
            )
        } else MessageList(
            messages = messages,
            streaming = streaming,
            loading = historyLoading,
            onAnswer = viewModel::answerQuestion,
            onForward = if (currentSessionId != null) {
                { speaker, text ->
                    viewModel.loadForwardTargets()
                    forwardDraft = speaker to text
                }
            } else {
                null
            },
            // 群聊里靠它把 agentId 翻成名字；只有一个助手时不显示标签（那是噪音）。
            agentNames = remember(sessionAgents) {
                if (sessionAgents.size > 1) sessionAgents.associate { it.id to it.name }
                else emptyMap<String, String>()
            },
            defaultSpeakerName = directAgentName,
            hasMoreHistory = hasMoreHistory,
            loadingMoreHistory = loadingMoreHistory,
            loadMoreError = loadMoreError,
            prependEvent = prependEvent,
            scrollToBottomNonce = scrollToBottomNonce,
            onLoadMoreHistory = viewModel::loadMoreHistory,
            bottomOverlayPadding = innerPadding.calculateBottomPadding(),
            listState = messageListState,
            modifier = Modifier
                .fillMaxSize()
                .padding(top = innerPadding.calculateTopPadding())
                .consumeWindowInsets(innerPadding)
                .clipToBounds()
                .pointerInput(Unit) {
                    detectTapGestures(onTap = {
                        focusManager.clearFocus()
                        keyboardController?.hide()
                    })
                },
        )
    } else Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        bottomBar = {
            FloatingBottomBar(
                selected = selectedTab,
                onSelect = { selectedTab = it },
            )
        },
    ) { innerPadding ->
        Box(
            Modifier.fillMaxSize()
                .padding(top = innerPadding.calculateTopPadding())
                .consumeWindowInsets(innerPadding)
        ) {
            tabStateHolder.SaveableStateProvider(selectedTab.name) {
                when (selectedTab) {
                    MainTab.Files -> FilesScreen(bottomOverlayPadding = innerPadding.calculateBottomPadding())
                    MainTab.Tasks -> TasksScreen(
                        onOpenSession = onOpenSession,
                        bottomOverlayPadding = innerPadding.calculateBottomPadding(),
                    )
                    MainTab.Settings -> SettingsScreen(
                        onReconnect,
                        onManageWorkspaces,
                        onManageBots,
                        onManageProviders,
                        onManageMcpSkills,
                        bottomOverlayPadding = innerPadding.calculateBottomPadding(),
                    )
                    MainTab.Sessions -> Unit
                }
            }
        }
    }

    // 会话里已有助手时，提前把工作区候选拉好：面板打开时才不会空一下。
    LaunchedEffect(currentSessionId, agentsSupported) {
        if (currentSessionId != null && agentsSupported) viewModel.refreshWorkspaceAgents()
    }

    agentError?.let { message ->
        AlertDialog(
            onDismissRequest = viewModel::clearAgentError,
            title = { Text("Bot 操作失败") },
            text = { Text(message) },
            confirmButton = {
                TextButton(onClick = viewModel::clearAgentError) { Text("知道了") }
            },
        )
    }

    if (confirmDirectReset && directAgentId != null) {
        val botLabel = directAgentName?.takeIf { it.isNotBlank() } ?: "该 Bot"
        AlertDialog(
            onDismissRequest = { confirmDirectReset = false },
            title = { Text("清空「$botLabel」的上下文？") },
            text = {
                Text(
                    "界面里的聊天记录会保留，但电脑端对应 runtime 的原生会话记录会被不可恢复地删除，" +
                        "下次发送消息将从全新上下文开始。",
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val targetId = directAgentId
                        confirmDirectReset = false
                        if (targetId != null) viewModel.resetAgentContext(targetId)
                    },
                ) { Text("清空上下文", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(onClick = { confirmDirectReset = false }) { Text("取消") }
            },
        )
    }

    if (confirmDirectClearHistory) {
        val botLabel = directAgentName?.takeIf { it.isNotBlank() } ?: "该 Bot"
        AlertDialog(
            onDismissRequest = { if (!deletingSession) confirmDirectClearHistory = false },
            title = { Text("清空与「$botLabel」的聊天记录？") },
            text = {
                Text(
                    "这会原地清空当前 1:1 会话的全部消息与附件，并不可恢复地删除电脑端对应的 runtime 原生会话记录。" +
                        "会话与快捷输入仍会保留。",
                )
            },
            confirmButton = {
                TextButton(
                    enabled = !deletingSession,
                    onClick = {
                        viewModel.deleteCurrentSession { removedSession ->
                            confirmDirectClearHistory = false
                            if (removedSession) onBack()
                        }
                    },
                ) { Text(if (deletingSession) "清空中…" else "清空记录", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(
                    enabled = !deletingSession,
                    onClick = { confirmDirectClearHistory = false },
                ) { Text("取消") }
            },
        )
    }

    if (showQuickPromptsSheet && quickPromptScopeKey != null) {
        val scopeDesc = if (isDirectBot) {
            "绑定到「${directAgentName?.takeIf { it.isNotBlank() } ?: "当前 Bot"}」，清空聊天记录后仍会保留。"
        } else {
            "绑定到当前会话，仅在本会话内生效。"
        }
        QuickPromptsSheet(
            scopeDescription = scopeDesc,
            prompts = quickPrompts,
            barVisible = quickPromptBarVisible,
            saving = quickPromptSaving,
            error = quickPromptError,
            onToggleBarVisible = { visible ->
                quickPromptBarVisible = visible
                SettingsStore.setQuickPromptBarVisible(quickPromptScopeKey, visible)
            },
            onPick = { applyQuickPromptText(it.content) },
            onCreate = viewModel::createQuickPrompt,
            onUpdate = viewModel::updateQuickPrompt,
            onDelete = viewModel::deleteQuickPrompt,
            onClearError = viewModel::clearQuickPromptError,
            onDismiss = {
                viewModel.clearQuickPromptError()
                showQuickPromptsSheet = false
            },
        )
    }

    forwardDraft?.let { (speaker, conclusion) ->
        ForwardMessageSheet(
            speakerName = speaker,
            initialConclusion = conclusion,
            targets = forwardTargets,
            loadingTargets = forwardTargetsLoading,
            submitting = forwardSubmitting,
            error = forwardError,
            onClearError = viewModel::clearForwardError,
            onDismiss = {
                viewModel.clearForwardError()
                forwardDraft = null
            },
            onSend = { target, note, editedConclusion, jump ->
                viewModel.forwardToSession(target, note, editedConclusion) { sent ->
                    forwardDraft = null
                    if (jump) {
                        onOpenSession(sent.id)
                    } else {
                        val targetLabel = sent.directAgentName?.takeIf { it.isNotBlank() }
                            ?: sent.title?.takeIf { it.isNotBlank() }
                            ?: "目标会话"
                        scope.launch { snackbarHostState.showSnackbar("已发送到「$targetLabel」") }
                    }
                }
            },
        )
    }

    permission?.let { req ->
        PermissionDialog(
            permission = req,
            runtime = runtime,
            submitting = permissionSubmitting,
            inputError = permissionInputError,
            onDecide = viewModel::decidePermission,
        )
    }

    sessionPermissions?.let { state ->
        ModalBottomSheet(onDismissRequest = viewModel::closeSessionPermissions) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(20.dp),
            ) {
                Text("会话权限", style = MaterialTheme.typography.titleLarge)
                Spacer(modifier = Modifier.height(12.dp))
                when (state) {
                    is SessionPermissionsUiState.Loading -> CircularProgressIndicator()
                    is SessionPermissionsUiState.Error -> {
                        Text(state.message, color = MaterialTheme.colorScheme.error)
                        TextButton(onClick = viewModel::closeSessionPermissions) { Text("关闭") }
                    }
                    is SessionPermissionsUiState.Ready -> {
                        val effectiveMode = if (isDirectReadOnlyBot) {
                            "readOnly"
                        } else {
                            clampPermissionMode(state.mode, bypassAllowed)
                        }
                        permissionModeOptions(runtime, bypassAllowed).forEach { (mode, desc) ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable(enabled = !isDirectReadOnlyBot) {
                                        viewModel.updateSessionPermissionMode(mode)
                                    }
                                    .padding(vertical = 6.dp),
                                verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
                            ) {
                                RadioButton(
                                    selected = effectiveMode == mode,
                                    enabled = !isDirectReadOnlyBot,
                                    onClick = {
                                        if (!isDirectReadOnlyBot) {
                                            viewModel.updateSessionPermissionMode(mode)
                                        }
                                    },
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
                        if (isDirectReadOnlyBot) {
                            Spacer(modifier = Modifier.height(6.dp))
                            Text(
                                "该 Bot 在 Bot 管理页设为只读，会话权限已锁定为 Read-only；如需修改文件或执行写命令，请前往「设置 → Bots」切换为可写。",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        Spacer(modifier = Modifier.height(16.dp))
                        Text("已授权工具", style = MaterialTheme.typography.titleSmall)
                        if (state.grants.isEmpty()) {
                            Text(
                                "暂无",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        } else {
                            state.grants.forEach { grant ->
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(vertical = 4.dp),
                                    verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
                                ) {
                                    Text(toolLabel(grant.toolName), modifier = Modifier.weight(1f))
                                    TextButton(onClick = { viewModel.revokePermissionGrant(grant.toolName) }) {
                                        Text("撤销")
                                    }
                                }
                            }
                            TextButton(onClick = viewModel::revokeAllPermissionGrants) { Text("全部撤销") }
                        }
                        Text(
                            "权限模式只对后续 Run 生效。撤销授权会重新询问后续请求，但不会撤回已批准的操作；Codex 权限扩展可持续到当前轮结束，需要立即收回时请停止运行。",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }

    if (showModels) {
        ModalBottomSheet(onDismissRequest = { showModels = false }) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(20.dp),
            ) {
                Text("模型", style = MaterialTheme.typography.titleLarge)
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    "切换后从下一轮开始生效；正在运行的任务不受影响。",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                // 订阅额度：只有订阅套餐登录才有数值，API key 登录不占位。
                runtimeQuotaBadge(quota)?.let { badge ->
                    Spacer(modifier = Modifier.height(6.dp))
                    Text(
                        badge.text,
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.semantics {
                            contentDescription = badge.detail.replace('\n', ' ')
                        },
                    )
                }
                Spacer(modifier = Modifier.height(12.dp))

                if (modelsLoading && models.isEmpty()) {
                    CircularProgressIndicator()
                } else {
                    modelsError?.let { message ->
                        Text(
                            message,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.error,
                        )
                        TextButton(onClick = { viewModel.loadModels() }) { Text("重试") }
                    }
                    if (models.isEmpty()) {
                        Text(
                            "当前 Runtime 暂无可选模型",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    } else if (hasMultipleProviders) {
                        val grouped = linkedMapOf<String, MutableList<com.noresign.paboot.network.daemon.dto.ModelOptionDto>>()
                        models.forEach { option ->
                            val key = option.providerLabel?.takeIf { it.isNotBlank() }
                                ?: option.id.substringBefore(':', "").takeIf { it.isNotEmpty() && option.id.contains(':') }
                                ?: "其他"
                            grouped.getOrPut(key) { mutableListOf() }.add(option)
                        }
                        grouped.entries.forEachIndexed { groupIndex, (providerName, groupModels) ->
                            if (groupIndex > 0) {
                                Spacer(modifier = Modifier.height(10.dp))
                            }
                            Text(
                                providerName,
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(vertical = 4.dp),
                            )
                            groupModels.forEach { option ->
                                val isSelected = activeModelId == option.id
                                val effortBadge = option.parameters.firstOrNull()?.let { param ->
                                    val id = if (isSelected) {
                                        sessionModelParameters[param.id] ?: param.defaultId
                                    } else {
                                        param.defaultId
                                    }
                                    id?.let { v -> param.values.find { it.id == v }?.label?.ifBlank { v } ?: v }
                                }
                                SelectionRadioRow(
                                    label = listOfNotNull(
                                        option.label.ifBlank { option.id },
                                        effortBadge,
                                    ).joinToString("  "),
                                    description = option.id,
                                    selected = isSelected,
                                    onClick = { viewModel.selectSessionModel(option.id) },
                                )
                            }
                        }
                    } else {
                        models.forEach { option ->
                            val isSelected = activeModelId == option.id
                            val effortBadge = option.parameters.firstOrNull()?.let { param ->
                                val id = if (isSelected) {
                                    sessionModelParameters[param.id] ?: param.defaultId
                                } else {
                                    param.defaultId
                                }
                                id?.let { v -> param.values.find { it.id == v }?.label?.ifBlank { v } ?: v }
                            }
                            SelectionRadioRow(
                                label = listOfNotNull(
                                    option.label.ifBlank { option.id },
                                    effortBadge,
                                ).joinToString("  "),
                                description = option.id,
                                selected = isSelected,
                                onClick = { viewModel.selectSessionModel(option.id) },
                            )
                        }
                    }

                    // 目录里声明的参数（例如 Thinking effort）。没有声明就不显示。
                    activeModelOption?.parameters?.forEach { parameter ->
                        Spacer(modifier = Modifier.height(16.dp))
                        Text(
                            parameterLabel(parameter.id, parameter.label),
                            style = MaterialTheme.typography.labelLarge,
                        )
                        val current = sessionModelParameters[parameter.id] ?: parameter.defaultId
                        parameter.values.forEach { value ->
                            SelectionRadioRow(
                                label = value.label.ifBlank { value.id },
                                description = null,
                                selected = current == value.id,
                                onClick = {
                                    viewModel.selectSessionModelAndParameter(
                                        activeModelOption.id,
                                        parameter.id,
                                        value.id,
                                    )
                                },
                            )
                        }
                    }

                    Spacer(modifier = Modifier.height(8.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (sessionModel != null) {
                            TextButton(
                                onClick = {
                                    viewModel.selectSessionModel(null)
                                    showModels = false
                                },
                            ) { Text("恢复 Runtime 默认") }
                        } else {
                            Spacer(modifier = Modifier.width(1.dp))
                        }
                        TextButton(onClick = { showModels = false }) { Text("完成") }
                    }
                }
            }
        }
    }

    if (showSessionTasks && currentSessionId != null) {
        SessionTasksSheet(
            sessionId = currentSessionId,
            onDismiss = { showSessionTasks = false },
            onManage = {
                showSessionTasks = false
                selectedTab = MainTab.Tasks
            },
        )
    }

    if (showOverviewSheet && currentSessionId != null) {
        SessionOverviewSheet(
            items = overviewItems,
            loading = overviewLoading,
            saving = overviewSaving,
            organizing = overviewOrganizing,
            organizeEnabled = !streaming && sessionPermissionMode != "readOnly",
            error = overviewError,
            onDismissError = { viewModel.clearOverviewError() },
            onAdd = { viewModel.addOverviewItem(it) },
            onUpdate = { id, content -> viewModel.updateOverviewItem(id, content) },
            onDelete = { viewModel.deleteOverviewItem(it) },
            onOrganize = {
                viewModel.organizeOverview {
                    Toast.makeText(context, "已让当前会话 Bot 整理概览", Toast.LENGTH_SHORT).show()
                }
            },
            onDismiss = { showOverviewSheet = false },
        )
    }
}

/** 把识别文本接到输入框末尾；仅两侧都是 ASCII 字母/数字时补一个空格。 */
private fun appendVoiceTranscript(current: TextFieldValue, text: String): TextFieldValue {
    val existing = current.text
    val separator = if (
        existing.isNotEmpty() &&
        text.isNotEmpty() &&
        existing.last().code < 128 &&
        text.first().code < 128 &&
        existing.last().isLetterOrDigit() &&
        text.first().isLetterOrDigit()
    ) {
        " "
    } else {
        ""
    }
    val updated = existing + separator + text
    return TextFieldValue(updated, selection = TextRange(updated.length))
}

@Composable
private fun SelectionRadioRow(
    label: String,
    description: String?,
    selected: Boolean,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RadioButton(selected = selected, onClick = onClick)
        Spacer(modifier = Modifier.width(8.dp))
        Column(modifier = Modifier.weight(1f)) {
            Text(label, style = MaterialTheme.typography.bodyMedium)
            if (description != null) {
                Text(
                    description,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

/** 已知参数 id 的中文名；新参数沿用 daemon 给的 fallback label。 */
private fun parameterLabel(id: String, fallback: String): String = when (id) {
    "reasoningEffort" -> "Thinking effort"
    else -> fallback.ifBlank { id }
}

/**
 * 断线重连中的提示条（设计规范 §7.5 的 `reconnecting` 态：琥珀转圈 + 文案）。
 * run 仍在电脑上跑，所以这里不打断阅读、也不清空消息，只提示"正在续上"。
 */
@Composable
private fun ReconnectBanner() {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surfaceVariant)
            .padding(horizontal = 16.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        CircularProgressIndicator(
            modifier = Modifier.size(14.dp),
            strokeWidth = 2.dp,
            color = LocalSemanticColors.current.warning,
        )
        Spacer(modifier = Modifier.width(8.dp))
        Text(
            text = "连接断开，正在重连…",
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

/**
 * 顶栏的上下文占用指示（docs/ui/mobile/pages/chat.md §6.3）：平时只占一个圆环，把宽度留给标题，
 * 点开才显示具体数值与百分比。
 *
 * 运行时不给窗口大小（Claude）时画不出比例，改用等宽小字显示占用量——一个空圆环会被读成
 * 「0%」，比不画还糟。
 */
@Composable
private fun ContextIndicator(usage: ContextUsage) {
    var expanded by remember { mutableStateOf(false) }
    // percent 是算出来的（自定义 getter），取一次复用，别每处再算一遍。
    val percent = usage.percent
    Box {
        IconButton(
            onClick = { expanded = true },
            modifier = Modifier.semantics { contentDescription = "上下文占用 ${usage.display}" },
        ) {
            if (percent != null) {
                ContextRing(percent = percent)
            } else {
                Text(
                    text = formatTokens(usage.tokens),
                    style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            DropdownMenuItem(
                text = { Text("上下文 ${usage.display}") },
                onClick = { expanded = false },
            )
        }
    }
}

/** 会话内的两个视图。群聊才有 tab 栏，单聊永远停在 Conversation。 */
private enum class ChatTab { Conversation, Assistants }

/**
 * 「助手」tab 的内容（不是 sheet）。
 *
 * 群聊里这是一等公民：用户要知道房间里有谁、谁现在能用。放在 tab 里而不是
 * 弹层里，是因为它需要能停留（切回来还在），并且和对话平级。
 */
@Composable
private fun AssistantTabContent(
    agents: List<SessionAgentDto>,
    workspaceAgents: List<AgentProfileDto>,
    onResetContext: (String) -> Unit,
    onAddAgent: (String) -> Unit,
    onRemoveAgent: (String) -> Unit,
    capacity: RoomCapacityDto? = null,
    modifier: Modifier = Modifier,
) {
    // 满员时只读地拒绝添加：让按钮可见但按下没反应，比先让用户点了再报错好。
    val roomFull = capacity != null && capacity.max > 0 && capacity.used >= capacity.max
    // 清空会不可恢复地删掉 runtime 侧的会话记录，必须先确认，文案与 Desktop / iOS 一致。
    var confirmReset by remember { mutableStateOf<SessionAgentDto?>(null) }
    confirmReset?.let { target ->
        AlertDialog(
            onDismissRequest = { confirmReset = null },
            title = { Text("清空「${target.name}」的上下文？") },
            text = {
                Text(
                    "它的历史记录会保留，但下一次发言会从新的上下文开始，相当于新开一段对话。\n\n" +
                        "runtime 侧的会话记录（例如 Claude 的 transcript、Codex 的 thread）会同时删除，无法恢复。\n\n" +
                        "这不会清掉 runtime 自己保存的记忆（例如 Claude 的项目记忆）—— 那部分不归 paboot 管。",
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmReset = null
                        onResetContext(target.id)
                    },
                ) { Text("清空上下文", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(onClick = { confirmReset = null }) { Text("取消") }
            },
        )
    }
    LazyColumn(modifier = modifier.padding(horizontal = 16.dp)) {
        item {
            Text(
                if (capacity != null) "${agents.size}/${capacity.max} 个 Bot" else "${agents.size} 个 Bot",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(vertical = 12.dp),
            )
        }
        items(agents, key = { it.id }) { agent ->
            Column(Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(
                        Modifier
                            .size(10.dp)
                            .clip(CircleShape)
                            .background(
                                if (agent.available) agentColor(agent.id) else MaterialTheme.colorScheme.outline,
                            ),
                    )
                    Spacer(Modifier.width(10.dp))
                    Column(Modifier.weight(1f)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(agent.name, style = MaterialTheme.typography.bodyLarge)
                            if (agent.heavy) {
                                Spacer(Modifier.width(6.dp))
                                Text(
                                    "外部 CLI",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.primary,
                                )
                            }
                        }
                        Text(
                            // 不可用要说清原因，否则用户只会看到「它不说话」。
                            if (!agent.available) {
                                if (agent.enabled) "当前离线" else "已停用"
                            } else {
                                agent.summary.ifBlank { agent.backend }
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = if (agent.available) {
                                MaterialTheme.colorScheme.onSurfaceVariant
                            } else {
                                MaterialTheme.colorScheme.error
                            },
                        )
                    }
                }
                Row(Modifier.padding(start = 20.dp)) {
                    if (agent.hasContext) {
                        TextButton(onClick = { confirmReset = agent }) { Text("清空上下文") }
                    }
                    TextButton(onClick = { onRemoveAgent(agent.id) }) { Text("移出") }
                }
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            }
        }
        val addable = workspaceAgents.filter { candidate -> agents.none { it.id == candidate.id } }
        if (addable.isNotEmpty()) {
            item {
                if (roomFull) {
                    Text(
                        "房间已满（${capacity?.max ?: 0} 个 Bot），先移出一个再加入",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(vertical = 12.dp),
                    )
                } else {
                    Text(
                        "可添加：${addable.joinToString("、") { it.name }}",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(vertical = 12.dp),
                    )
                }
                addable.forEach { candidate ->
                    TextButton(
                        onClick = { onAddAgent(candidate.id) },
                        enabled = candidate.available && !roomFull,
                    ) { Text("添加 ${candidate.name}") }
                }
            }
        }
    }
}
