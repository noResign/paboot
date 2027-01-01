package com.noresign.paboot.ui

import android.Manifest
import android.content.pm.PackageManager
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.noresign.paboot.audio.PcmWavRecorder
import com.noresign.paboot.notify.ChatVisibility
import com.noresign.paboot.notify.NotificationPermission
import com.noresign.paboot.notify.RunNotifications
import com.noresign.paboot.ui.chat.AssistantTabContent
import com.noresign.paboot.ui.chat.ChatImagePrep
import com.noresign.paboot.ui.chat.ContextIndicator
import com.noresign.paboot.ui.chat.ForwardMessageSheet
import com.noresign.paboot.ui.chat.InputBar
import com.noresign.paboot.ui.chat.MentionCandidate
import com.noresign.paboot.ui.chat.MentionOverlayBar
import com.noresign.paboot.ui.chat.MessageList
import com.noresign.paboot.ui.chat.ModelPickerSheet
import com.noresign.paboot.ui.chat.PermissionDialog
import com.noresign.paboot.ui.chat.QuickPromptBar
import com.noresign.paboot.ui.chat.QuickPromptsSheet
import com.noresign.paboot.ui.chat.ReconnectBanner
import com.noresign.paboot.ui.chat.SessionOverviewSheet
import com.noresign.paboot.ui.chat.SessionPermissionsSheet
import com.noresign.paboot.ui.chat.VoiceInputOverlay
import com.noresign.paboot.ui.identity.clampPermissionMode
import com.noresign.paboot.ui.identity.permissionModeLabel
import com.noresign.paboot.ui.identity.permissionModeOptions
import com.noresign.paboot.viewmodel.ChatViewModel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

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
    viewModel: ChatViewModel = hiltViewModel(),
) {
    val messages by viewModel.messages.collectAsStateWithLifecycle()
    val sessionState by viewModel.sessionState.collectAsStateWithLifecycle()
    val historyState by viewModel.historyState.collectAsStateWithLifecycle()
    val mediaState by viewModel.media.state.collectAsStateWithLifecycle()
    val permissionState by viewModel.permissions.state.collectAsStateWithLifecycle()
    val agentsState by viewModel.agents.state.collectAsStateWithLifecycle()
    val configState by viewModel.config.state.collectAsStateWithLifecycle()
    val quickPromptState by viewModel.quickPrompts.state.collectAsStateWithLifecycle()
    val forwardState by viewModel.forward.state.collectAsStateWithLifecycle()
    val overviewState by viewModel.overview.state.collectAsStateWithLifecycle()

    val scope = rememberCoroutineScope()
    val streaming = sessionState.streaming
    val reconnecting = sessionState.reconnecting
    val error = sessionState.error
    val title = sessionState.title
    val directAgentId = sessionState.directAgentId
    val directAgentName = sessionState.directAgentName
    val isDirectBot = directAgentId != null
    val deletingSession = sessionState.deletingSession
    val contextUsage = sessionState.contextUsage
    val activeSessionId = sessionState.activeSessionId
    val currentSessionId = activeSessionId ?: sessionId

    val historyLoading = historyState.loading
    val hasMoreHistory = historyState.hasMore
    val loadingMoreHistory = historyState.loadingMore
    val loadMoreError = historyState.loadMoreError
    val prependEvent = historyState.prependEvent

    val attachments = mediaState.attachments
    val transcribing = mediaState.transcribing
    val voiceError = mediaState.voiceError

    val permission = permissionState.current
    val permissionSubmitting = permissionState.submitting
    val permissionInputError = permissionState.inputError

    val sessionAgents = agentsState.sessionAgents
    val roomCapacity = agentsState.roomCapacity
    val agentsSupported = agentsState.supported
    val workspaceAgents = agentsState.workspaceAgents
    val agentError = agentsState.error

    val runtime = configState.runtime
    val sessionPermissions = configState.permissions
    val sessionPermissionMode = configState.permissionMode
    val sessionMemoryMode = configState.memoryMode
    val bypassAllowed = configState.bypassAllowed
    val sessionModel = configState.model
    val sessionModelParameters = configState.modelParameters
    val models = configState.models
    val modelsLoading = configState.modelsLoading
    val modelsError = configState.modelsError
    val quota = configState.quota

    val quickPrompts = quickPromptState.prompts
    val quickPromptsSupported = quickPromptState.supported
    val quickPromptSaving = quickPromptState.saving
    val quickPromptError = quickPromptState.error

    val forwardTargets = forwardState.targets
    val forwardTargetsLoading = forwardState.loading
    val forwardSubmitting = forwardState.submitting
    val forwardError = forwardState.error

    val overviewItems = overviewState.items
    val overviewLoading = overviewState.loading
    val overviewSaving = overviewState.saving
    val overviewOrganizing = overviewState.organizing
    val overviewError = overviewState.error

    var chatTab by remember { mutableStateOf(ChatTab.Conversation) }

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
            quickPromptScopeKey?.let { viewModel.quickPrompts.barVisible(it, defaultVisible = isDirectBot) }
                ?: isDirectBot,
        )
    }

    fun applyQuickPromptText(text: String) {
        input = TextFieldValue(text = text, selection = TextRange(text.length))
        composerVisible = true
    }

    LaunchedEffect(runtime) {
        if (!runtime.isNullOrBlank()) viewModel.config.loadModels()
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
                    .onSuccess { viewModel.media.attachImage(it.bytes, it.contentType, uri) }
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
                viewModel.media.transcribe(audio.wav)
            }
        }
    }

    fun startRecording() {
        if (recording || transcribing) return
        if (!viewModel.media.hasAsrApiKey()) {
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
        viewModel.media.transcripts.collect { text ->
            input = appendVoiceTranscript(input, text)
        }
    }
    LaunchedEffect(voiceError) {
        voiceError?.let {
            Toast.makeText(context, it, Toast.LENGTH_SHORT).show()
            viewModel.media.consumeVoiceError()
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
        if (!streaming || viewModel.isNotificationPromptShown()) return@LaunchedEffect
        if (NotificationPermission.isGranted(context)) return@LaunchedEffect
        val permission = NotificationPermission.requiredPermission ?: return@LaunchedEffect
        viewModel.markNotificationPromptShown()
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
                                        viewModel.overview.load(currentSessionId, silent = false)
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
                                        viewModel.agents.refreshWorkspaceAgents()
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
                                        viewModel.quickPrompts.load()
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
                                            viewModel.config.updatePermissionMode(mode)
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
                                        viewModel.config.updateMemoryMode(mode)
                                    },
                                )
                            }
                            HorizontalDivider()
                            DropdownMenuItem(
                                text = { Text("模型：$modelDisplayLabel") },
                                onClick = {
                                    showSessionMenu = false
                                    viewModel.config.loadModels()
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
                                    viewModel.config.openPermissions()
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
                                viewModel.quickPrompts.load()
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
                                onRemoveAttachment = viewModel.media::removeAttachment,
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
                onResetContext = viewModel.agents::resetAgentContext,
                onAddAgent = viewModel.agents::addSessionAgent,
                onRemoveAgent = viewModel.agents::removeSessionAgent,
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
                    viewModel.forward.loadTargets()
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
        if (currentSessionId != null && agentsSupported) viewModel.agents.refreshWorkspaceAgents()
    }

    agentError?.let { message ->
        AlertDialog(
            onDismissRequest = viewModel.agents::clearError,
            title = { Text("Bot 操作失败") },
            text = { Text(message) },
            confirmButton = {
                TextButton(onClick = viewModel.agents::clearError) { Text("知道了") }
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
                        if (targetId != null) viewModel.agents.resetAgentContext(targetId)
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
                viewModel.quickPrompts.setBarVisible(quickPromptScopeKey, visible)
            },
            onPick = { applyQuickPromptText(it.content) },
            onCreate = viewModel.quickPrompts::create,
            onUpdate = viewModel.quickPrompts::update,
            onDelete = viewModel.quickPrompts::delete,
            onClearError = viewModel.quickPrompts::clearError,
            onDismiss = {
                viewModel.quickPrompts.clearError()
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
            onClearError = viewModel.forward::clearError,
            onDismiss = {
                viewModel.forward.clearError()
                forwardDraft = null
            },
            onSend = { target, note, editedConclusion, jump ->
                viewModel.forward.forward(target, note, editedConclusion) { sent ->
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
            onDecide = viewModel.permissions::decide,
        )
    }

    sessionPermissions?.let { state ->
        SessionPermissionsSheet(
            state = state,
            runtime = runtime,
            bypassAllowed = bypassAllowed,
            isDirectReadOnlyBot = isDirectReadOnlyBot,
            onUpdatePermissionMode = viewModel.config::updatePermissionMode,
            onRevokeGrant = viewModel.config::revokePermissionGrant,
            onRevokeAllGrants = viewModel.config::revokeAllPermissionGrants,
            onDismiss = viewModel.config::closePermissions,
        )
    }

    if (showModels) {
        ModelPickerSheet(
            models = models,
            modelsLoading = modelsLoading,
            modelsError = modelsError,
            sessionModel = sessionModel,
            activeModelId = activeModelId,
            activeModelOption = activeModelOption,
            sessionModelParameters = sessionModelParameters,
            hasMultipleProviders = hasMultipleProviders,
            quota = quota,
            onRetry = viewModel.config::loadModels,
            onSelectModel = viewModel.config::selectModel,
            onSelectModelAndParameter = viewModel.config::selectModelAndParameter,
            onDismiss = { showModels = false },
        )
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
            onDismissError = { viewModel.overview.clearError() },
            onAdd = { viewModel.overview.add(it) },
            onUpdate = { id, content -> viewModel.overview.update(id, content) },
            onDelete = { viewModel.overview.delete(it) },
            onOrganize = {
                viewModel.overview.organize {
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

/** 会话内的两个视图。群聊才有 tab 栏，单聊永远停在 Conversation。 */
private enum class ChatTab { Conversation, Assistants }
