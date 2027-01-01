package com.noresign.paboot.viewmodel

import android.net.Uri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.noresign.paboot.data.PendingNewSession
import com.noresign.paboot.data.repository.AsrRepository
import com.noresign.paboot.data.repository.AttachmentRepository
import com.noresign.paboot.data.repository.ChatRepository
import com.noresign.paboot.data.repository.MetaRepository
import com.noresign.paboot.data.repository.AgentRepository
import com.noresign.paboot.data.repository.QuickPromptRepository
import com.noresign.paboot.data.repository.SessionRepository
import com.noresign.paboot.data.repository.WorkspaceRepository
import com.noresign.paboot.ui.chat.buildForwardedPrompt
import com.noresign.paboot.ui.identity.clampPermissionMode
import com.noresign.paboot.network.daemon.dto.CreateSessionRequest
import com.noresign.paboot.network.daemon.dto.CreateTurnRequest
import com.noresign.paboot.network.daemon.dto.ModelOptionDto
import com.noresign.paboot.network.daemon.dto.QuickPromptDto
import com.noresign.paboot.network.daemon.dto.RuntimeQuotaDto
import com.noresign.paboot.network.daemon.dto.SessionDto
import com.noresign.paboot.network.daemon.dto.TurnDroppedAgentDto
import com.noresign.paboot.network.daemon.dto.AgentProfileDto
import com.noresign.paboot.network.daemon.dto.RoomCapacityDto
import com.noresign.paboot.network.daemon.dto.SessionAgentDto
import com.noresign.paboot.notify.ChatVisibility
import com.noresign.paboot.notify.RunWatchCenter
import com.noresign.paboot.util.formatTokens
import com.noresign.paboot.util.friendlyError
import com.noresign.paboot.util.friendlyMessage
import com.noresign.paboot.network.daemon.ChatStreamEvent
import com.noresign.paboot.network.daemon.SessionWatchEvent
import com.noresign.paboot.network.daemon.dto.SessionEventDto
import com.noresign.paboot.network.daemon.dto.SessionOverviewItemDto
import com.noresign.paboot.network.daemon.dto.SessionRunBriefDto
import com.noresign.paboot.model.chat.AttachmentDraft
import com.noresign.paboot.model.chat.ChatUiMessage
import com.noresign.paboot.model.chat.ContentBlock
import com.noresign.paboot.model.chat.ContextUsage
import com.noresign.paboot.model.chat.HistoryPrependEvent
import com.noresign.paboot.model.chat.TodoItem
import com.noresign.paboot.model.chat.UsageInfo
import com.noresign.paboot.model.chat.parseTodos
import com.noresign.paboot.network.daemon.dto.NormalizedEvent
import com.noresign.paboot.network.daemon.dto.PermissionGrantDto
import com.noresign.paboot.network.daemon.dto.SseFrame
import com.noresign.paboot.network.daemon.dto.MessageDto
import com.noresign.paboot.network.daemon.dto.RunDto
import com.noresign.paboot.network.http.NetworkResult
import java.util.UUID
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject

sealed class SessionPermissionsUiState {
    object Loading : SessionPermissionsUiState()
    data class Ready(
        val mode: String,
        val grants: List<PermissionGrantDto>,
    ) : SessionPermissionsUiState()
    data class Error(val message: String) : SessionPermissionsUiState()
}

class ChatViewModel(
    private val repository: ChatRepository = ChatRepository(),
    private val agentRepository: AgentRepository = AgentRepository(),
    private val sessionRepository: SessionRepository = SessionRepository(),
    private val quickPromptRepository: QuickPromptRepository = QuickPromptRepository(),
    private val metaRepository: MetaRepository = MetaRepository(),
    private val workspaceRepository: WorkspaceRepository = WorkspaceRepository(),
    private val attachmentRepository: AttachmentRepository = AttachmentRepository(),
    private val asrRepository: AsrRepository = AsrRepository(),
) : ViewModel() {

    private val _messages = MutableStateFlow<List<ChatUiMessage>>(emptyList())
    val messages = _messages.asStateFlow()

    private val _attachments = MutableStateFlow<List<AttachmentDraft>>(emptyList())
    val attachments = _attachments.asStateFlow()

    /** 语音转写请求中：输入区麦克风与浮层据此切换状态。 */
    private val _transcribing = MutableStateFlow(false)
    val transcribing = _transcribing.asStateFlow()

    /** 识别出的文本是事件而不是常驻状态：输入框文本仍归 ChatScreen 所有。 */
    private val _transcripts = MutableSharedFlow<String>(extraBufferCapacity = 1)
    val transcripts = _transcripts.asSharedFlow()

    private val _voiceError = MutableStateFlow<String?>(null)
    val voiceError = _voiceError.asStateFlow()

    private val _todos = MutableStateFlow<List<TodoItem>>(emptyList())
    val todos = _todos.asStateFlow()

    private val _streaming = MutableStateFlow(false)
    val streaming = _streaming.asStateFlow()

    /** 断线自动重连中：界面据此显示横幅（此时 [streaming] 仍为 true）。 */
    private val _reconnecting = MutableStateFlow(false)
    val reconnecting = _reconnecting.asStateFlow()

    /** 进入会话后重建历史期间为 true：界面据此显示加载指示，而不是空白消息区。 */
    private val _historyLoading = MutableStateFlow(false)
    val historyLoading = _historyLoading.asStateFlow()

    /** 服务端还有更早的已提交历史页可向上翻页加载。 */
    private val _hasMoreHistory = MutableStateFlow(false)
    val hasMoreHistory = _hasMoreHistory.asStateFlow()

    /** 正在向上拉取更早的历史消息页。 */
    private val _loadingMoreHistory = MutableStateFlow(false)
    val loadingMoreHistory = _loadingMoreHistory.asStateFlow()

    /** 向上翻页失败时的轻量错误文案（顶部重试入口用）。 */
    private val _loadMoreError = MutableStateFlow<String?>(null)
    val loadMoreError = _loadMoreError.asStateFlow()

    /** 每次旧消息成功插入顶部时递增，供列表保持当前阅读锚点。 */
    private val _prependEvent = MutableStateFlow(HistoryPrependEvent())
    val prependEvent = _prependEvent.asStateFlow()

    private var nextBeforeSeq: Long? = null
    private var loadedOlderPages = false

    private val _runId = MutableStateFlow<String?>(null)
    val runId = _runId.asStateFlow()

    private val _sessionTitle = MutableStateFlow<String?>(null)
    val sessionTitle = _sessionTitle.asStateFlow()

    private val _sessionRuntime = MutableStateFlow<String?>(null)
    val sessionRuntime = _sessionRuntime.asStateFlow()

    /** 非空表示 1:1 直连某个 Bot 的会话，界面不提供拉人 / @ 加 Bot 入口。 */
    private val _directAgentId = MutableStateFlow<String?>(null)
    val directAgentId = _directAgentId.asStateFlow()

    private val _directAgentName = MutableStateFlow<String?>(null)
    val directAgentName = _directAgentName.asStateFlow()

    private val _overviewItems = MutableStateFlow<List<SessionOverviewItemDto>>(emptyList())
    val overviewItems = _overviewItems.asStateFlow()

    private val _overviewLoading = MutableStateFlow(false)
    val overviewLoading = _overviewLoading.asStateFlow()

    private val _overviewSaving = MutableStateFlow(false)
    val overviewSaving = _overviewSaving.asStateFlow()

    private val _overviewOrganizing = MutableStateFlow(false)
    val overviewOrganizing = _overviewOrganizing.asStateFlow()

    private val _overviewError = MutableStateFlow<String?>(null)
    val overviewError = _overviewError.asStateFlow()

    /**
     * 会话成员（助手）。
     *
     * 空列表 + [agentsSupported] 为 false 表示老 daemon：UI 不显示任何 agent 入口，
     * 而不是显示一个空面板 —— 「这里什么都没有」和「这个版本没有这个功能」是两件事。
     */
    private val _sessionAgents = MutableStateFlow<List<SessionAgentDto>>(emptyList())
    val sessionAgents = _sessionAgents.asStateFlow()

    private val _agentsSupported = MutableStateFlow(false)
    val agentsSupported = _agentsSupported.asStateFlow()

    /** 房间容量（含 leader）；老 daemon 不发，为 null 时不做上限提示。 */
    private val _roomCapacity = MutableStateFlow<RoomCapacityDto?>(null)
    val roomCapacity = _roomCapacity.asStateFlow()

    /** 工作区里可被拉进会话的 agent（新建会话选人 / 添加成员时用）。 */
    private val _workspaceAgents = MutableStateFlow<List<AgentProfileDto>>(emptyList())
    val workspaceAgents = _workspaceAgents.asStateFlow()

    private val _agentError = MutableStateFlow<String?>(null)
    val agentError = _agentError.asStateFlow()

    /** 快捷输入短语列表（1:1 绑定 Bot，普通会话绑定当前会话）。 */
    private val _quickPrompts = MutableStateFlow<List<QuickPromptDto>>(emptyList())
    val quickPrompts = _quickPrompts.asStateFlow()

    private val _quickPromptsSupported = MutableStateFlow(true)
    val quickPromptsSupported = _quickPromptsSupported.asStateFlow()

    private val _quickPromptError = MutableStateFlow<String?>(null)
    val quickPromptError = _quickPromptError.asStateFlow()

    private val _quickPromptSaving = MutableStateFlow(false)
    val quickPromptSaving = _quickPromptSaving.asStateFlow()

    /** 转发结论时的目标会话列表。 */
    private val _forwardTargets = MutableStateFlow<List<SessionDto>>(emptyList())
    val forwardTargets = _forwardTargets.asStateFlow()

    private val _forwardTargetsLoading = MutableStateFlow(false)
    val forwardTargetsLoading = _forwardTargetsLoading.asStateFlow()

    private val _forwardSubmitting = MutableStateFlow(false)
    val forwardSubmitting = _forwardSubmitting.asStateFlow()

    private val _forwardError = MutableStateFlow<String?>(null)
    val forwardError = _forwardError.asStateFlow()

    private val _deletingSession = MutableStateFlow(false)
    val deletingSession = _deletingSession.asStateFlow()

    /**
     * 会话级：当前上下文窗口占用（顶栏展示）。
     *
     * 只在切换会话时清空——重连走 `?after=` 只回放缺口，缺口里没有 context 帧，
     * 一重置就再也补不回来，顶栏会永久空着。
     */
    private val _contextUsage = MutableStateFlow<ContextUsage?>(null)
    val contextUsage = _contextUsage.asStateFlow()

    private val _permission = MutableStateFlow<NormalizedEvent.PermissionRequest?>(null)
    val permission = _permission.asStateFlow()
    private val _permissionSubmitting = MutableStateFlow(false)
    val permissionSubmitting = _permissionSubmitting.asStateFlow()

    /**
     * 服务端对回答的校验失败（`bad_response`）——只在弹窗内展示。
     *
     * 这类错误必须贴着输入框说，不能走 [error] 的 snackbar：snackbar 在 Activity 的
     * Scaffold 里，被模态弹窗的遮罩压住，用户只会看到「点了没反应」。
     */
    private val _permissionInputError = MutableStateFlow<String?>(null)
    val permissionInputError = _permissionInputError.asStateFlow()

    // 并发工具调用会同时推多个 permission_request，排队逐个弹窗，避免后到的覆盖先到的
    private val permissionQueue = ArrayDeque<NormalizedEvent.PermissionRequest>()
    private val queuedPermissionIds = mutableSetOf<String>()

    private val _error = MutableStateFlow<String?>(null)
    val error = _error.asStateFlow()

    private val _sessionPermissions = MutableStateFlow<SessionPermissionsUiState?>(null)
    val sessionPermissions = _sessionPermissions.asStateFlow()

    private val _sessionPermissionMode = MutableStateFlow("auto")
    val sessionPermissionMode = _sessionPermissionMode.asStateFlow()

    private val _sessionMemoryMode = MutableStateFlow("normal")
    val sessionMemoryMode = _sessionMemoryMode.asStateFlow()

    /** Global policy: when false, the UI must not offer bypass. */
    private val _bypassAllowed = MutableStateFlow(true)
    val bypassAllowed = _bypassAllowed.asStateFlow()
    private var securityPolicyLoaded = false

    /** 会话当前使用的模型；`null` = 沿用电脑端 CLI 默认。 */
    private val _sessionModel = MutableStateFlow<String?>(null)
    val sessionModel = _sessionModel.asStateFlow()

    /** 模型参数（如 reasoningEffort）；空 map = 全部用默认。 */
    private val _sessionModelParameters = MutableStateFlow<Map<String, String>>(emptyMap())
    val sessionModelParameters = _sessionModelParameters.asStateFlow()

    private val _models = MutableStateFlow<List<ModelOptionDto>>(emptyList())
    val models = _models.asStateFlow()

    private val _modelsLoading = MutableStateFlow(false)
    val modelsLoading = _modelsLoading.asStateFlow()

    private val _modelsError = MutableStateFlow<String?>(null)
    val modelsError = _modelsError.asStateFlow()

    /** 订阅额度；只有订阅套餐登录才有数值，自己填 API key 的 runtime 恒为 null。 */
    private val _quota = MutableStateFlow<RuntimeQuotaDto?>(null)
    val quota = _quota.asStateFlow()
    private var quotaGeneration = 0L

    /** 目录对应的 runtime；同名时不重复请求。 */
    private var modelsRuntime: String? = null

    private val _activeSessionId = MutableStateFlow<String?>(null)
    val activeSessionId = _activeSessionId.asStateFlow()

    /** 内部读写沿用 `sessionId`；界面通过 [activeSessionId] 观察新会话何时拿到 id。 */
    private var sessionId: String?
        get() = _activeSessionId.value
        set(value) {
            _activeSessionId.value = value
        }
    /** 房间多路复用流：一个会话一条持久 SSE，接收所有助手帧与跨端 `user_message`。 */
    private var roomStreamJob: Job? = null
    private var roomStreamGen = 0
    private var roomCursor: Long? = null
    private var turnSending = false

    /** 高频 text_delta 短期缓冲：按 ~48ms 批量合帧写回 StateFlow，减少列表拷贝与 Compose 重组。 */
    private data class BufferedTextDelta(
        val agentId: String?,
        val text: StringBuilder = StringBuilder(),
    )
    private val pendingTextDeltas = LinkedHashMap<String, BufferedTextDelta>()
    private var deltaFlushJob: Job? = null

    /** 会话级提示流（别的端开始的 run / 标题变化）；与 room 流相互独立。 */
    private var sessionWatchJob: Job? = null
    /** 上次从服务端拿到的 recency，用来发现「离线期间跑完的 run」。 */
    private var lastActiveAt: Long? = null
    /** 已在聊天里渲染过的 run id（外部 run 去重用）。 */
    private var knownRunIds: Set<String> = emptySet()
    /** 会话用途（如 `cabinet`），避免把内阁内部提示词当成用户气泡。 */
    private var sessionPurpose: String? = null
    private var sessionWorkspaceId: String? = null

    // 新建会话时由 Sheet 传入的 runtime / Workspace / 权限模式
    private var initialRuntime: String? = null
    private var initialWorkspaceId: String? = null
    private var initialPermissionMode: String? = null

    private fun loadSecurityPolicy() {
        if (securityPolicyLoaded) return
        securityPolicyLoaded = true
        viewModelScope.launch {
            when (val r = workspaceRepository.config()) {
                is NetworkResult.Success -> {
                    _bypassAllowed.value = r.data.bypassAllowed
                    if (!r.data.bypassAllowed) {
                        _sessionPermissionMode.value =
                            clampPermissionMode(_sessionPermissionMode.value, false)
                        initialPermissionMode =
                            initialPermissionMode?.let { clampPermissionMode(it, false) }
                    }
                }
                is NetworkResult.Error -> securityPolicyLoaded = false
            }
        }
    }

    fun load(sessionId: String?) {
        loadSecurityPolicy()
        // 切会话时先掐掉在途的流，否则旧会话的帧会灌进新会话。
        closeRoomStream()
        _streaming.value = false
        _runId.value = null
        // 上下文占用属于上一个会话，必须先清；打开会话时由历史重建填回。
        _contextUsage.value = null
        // 待办列表同理：先在本地归约完最后一次 TodoWrite，再一次性写回，
        // 避免重建多个 run 时中间态在 UI 上闪现。
        _todos.value = emptyList()
        // 模型与目录同理：打开会话后从详情填回。
        _sessionModel.value = null
        _sessionModelParameters.value = emptyMap()
        _directAgentId.value = null
        _directAgentName.value = null
        _quickPrompts.value = emptyList()
        _quickPromptsSupported.value = true
        _quickPromptError.value = null
        _overviewItems.value = emptyList()
        _overviewLoading.value = false
        _overviewSaving.value = false
        _overviewOrganizing.value = false
        _overviewError.value = null
        _sessionPermissionMode.value = "auto"
        _sessionMemoryMode.value = "normal"
        _models.value = emptyList()
        _modelsError.value = null
        modelsRuntime = null
        _quota.value = null
        quotaGeneration += 1
        sessionWatchJob?.cancel()
        sessionWatchJob = null
        closeRoomStream()
        roomCursor = null
        turnSending = false
        sessionPurpose = null
        sessionWorkspaceId = null
        lastActiveAt = null
        knownRunIds = emptySet()
        this.sessionId = sessionId
        // 通知的抑制条件：用户此刻正看着这个会话（新会话先登记 null，拿到 id 后再更新）
        ChatVisibility.enter(sessionId)
        sessionId?.let { RunWatchCenter.clearFor(it) }
        if (sessionId == null) {
            PendingNewSession.take()?.let {
                initialRuntime = it.runtime
                _sessionRuntime.value = it.runtime ?: "claude"
                initialWorkspaceId = it.workspaceId
                initialPermissionMode = it.permissionMode?.let { mode ->
                    clampPermissionMode(mode, _bypassAllowed.value)
                }
                _sessionPermissionMode.value = initialPermissionMode ?: "auto"
            }
            refreshWorkspaceAgents()
            return
        }
        viewModelScope.launch {
            _historyLoading.value = true
            _hasMoreHistory.value = false
            _loadingMoreHistory.value = false
            _loadMoreError.value = null
            nextBeforeSeq = null
            loadedOlderPages = false
            try {
                when (val r = repository.sessionDetail(sessionId, limit = CHAT_HISTORY_PAGE_SIZE)) {
                    is NetworkResult.Success -> {
                        val session = r.data.session
                        val directId = session.directAgentId
                        val directName = session.directAgentName
                        _directAgentId.value = directId
                        _directAgentName.value = directName
                        _sessionTitle.value = if (directId != null && !directName.isNullOrBlank()) {
                            directName
                        } else {
                            session.title
                        }
                        _sessionRuntime.value = session.runtime
                        if (session.runtime.isNotBlank()) loadModels()
                        _sessionPermissionMode.value = clampPermissionMode(
                            session.permissionMode,
                            _bypassAllowed.value,
                        )
                        _sessionMemoryMode.value = session.memoryMode ?: "normal"
                        _sessionModel.value = session.model
                        _sessionModelParameters.value = session.modelParameters ?: emptyMap()
                        sessionPurpose = session.purpose
                        sessionWorkspaceId = session.workspaceId
                        lastActiveAt = session.lastActiveAt
                        knownRunIds = r.data.runs.map { it.id }.toSet()
                        val hasMoreFlag = r.data.hasMore == true
                        val nextSeq = r.data.nextBeforeSeq
                        val rebuilt = reconstructHistory(
                            inputRuns = r.data.runs,
                            rawMessages = r.data.messages,
                            suppressSyntheticTurnUsers = hasMoreFlag,
                            updateSessionMeta = true,
                        )
                        // 两者均为房间事件序号（events.room_seq / sessions.room_seq_floor），取较大值防清理后重放。
                        val detailSeq = r.data.roomSeq
                        val mergedCursor = maxOf(rebuilt.roomCursor ?: 0L, detailSeq ?: 0L)
                        roomCursor = mergedCursor.takeIf { it > 0L }
                        _hasMoreHistory.value = hasMoreFlag
                        nextBeforeSeq = nextSeq
                        _messages.value = rebuilt.messages
                        _streaming.value = rebuilt.messages.any { it is ChatUiMessage.Assistant && !it.done }
                        openRoomStream(sessionId, after = roomCursor)
                        startSessionWatch(sessionId)
                        loadSessionAgents(sessionId)
                        loadSessionOverview(sessionId, silent = true)
                        loadQuickPrompts()
                        session.workspaceId?.let { loadWorkspaceAgents(it) } ?: refreshWorkspaceAgents()
                    }
                    is NetworkResult.Error -> _error.value = friendlyError(r)
                }
            } finally {
                // 出错也要复位，否则指示器会一直转。
                _historyLoading.value = false
            }
        }
    }

    /** 向上翻页加载更早一页历史消息，并保持当前阅读位置不跳底。 */
    fun loadMoreHistory() {
        val sid = sessionId ?: return
        val cursor = nextBeforeSeq ?: return
        if (!_hasMoreHistory.value || _loadingMoreHistory.value || _historyLoading.value) return
        _loadingMoreHistory.value = true
        _loadMoreError.value = null
        viewModelScope.launch {
            try {
                when (val r = repository.sessionMessages(sid, beforeSeq = cursor, limit = CHAT_HISTORY_PAGE_SIZE)) {
                    is NetworkResult.Success -> {
                        if (sessionId != sid || nextBeforeSeq != cursor) return@launch
                        val nextHasMore = r.data.hasMore
                        val nextCursor = r.data.nextBeforeSeq
                        val rebuilt = reconstructHistory(
                            inputRuns = r.data.runs,
                            rawMessages = r.data.messages,
                            suppressSyntheticTurnUsers = nextHasMore,
                            updateSessionMeta = false,
                        )
                        if (sessionId != sid || nextBeforeSeq != cursor) return@launch
                        val prependedRealUserTurns = rebuilt.messages
                            .filterIsInstance<ChatUiMessage.User>()
                            .mapNotNull { msg -> if (msg.serverMessageId != null) msg.turnId else null }
                            .toSet()
                        val current = if (prependedRealUserTurns.isEmpty()) {
                            _messages.value
                        } else {
                            _messages.value.filterNot { msg ->
                                msg is ChatUiMessage.User &&
                                    msg.serverMessageId == null &&
                                    msg.turnId != null &&
                                    msg.turnId in prependedRealUserTurns
                            }
                        }
                        val existingIds = current.map { it.id }.toSet()
                        val existingServerIds = current
                            .filterIsInstance<ChatUiMessage.User>()
                            .mapNotNull { it.serverMessageId }
                            .toSet()
                        val existingRunIds = current
                            .filterIsInstance<ChatUiMessage.Assistant>()
                            .mapNotNull { it.runId }
                            .toSet()
                        val deduped = rebuilt.messages.filter { msg ->
                            if (msg.id in existingIds) return@filter false
                            when (msg) {
                                is ChatUiMessage.User -> {
                                    val mid = msg.serverMessageId
                                    mid == null || mid !in existingServerIds
                                }
                                is ChatUiMessage.Assistant -> {
                                    val rid = msg.runId
                                    rid == null || rid !in existingRunIds
                                }
                                is ChatUiMessage.Divider -> true
                            }
                        }
                        knownRunIds = knownRunIds + r.data.runs.map { it.id }
                        _hasMoreHistory.value = nextHasMore
                        nextBeforeSeq = nextCursor
                        loadedOlderPages = true
                        if (deduped.isNotEmpty() || current.size != _messages.value.size) {
                            _messages.value = deduped + current
                            if (deduped.isNotEmpty()) {
                                _prependEvent.update { prev ->
                                    HistoryPrependEvent(
                                        nonce = prev.nonce + 1L,
                                        addedCount = deduped.size,
                                    )
                                }
                            }
                        }
                    }
                    is NetworkResult.Error -> {
                        if (sessionId == sid && nextBeforeSeq == cursor) {
                            _loadMoreError.value = friendlyError(r)
                        }
                    }
                }
            } finally {
                if (sessionId == sid) {
                    _loadingMoreHistory.value = false
                }
            }
        }
    }

    /**
     * 订阅会话级提示流：别的端开始的 run、标题变化。
     *
     * 服务端每次连接先发 `state` 快照，所以断线重连不需要游标；404/401/403 视为永久结束。
     */
    private fun startSessionWatch(sessionId: String) {
        sessionWatchJob?.cancel()
        sessionWatchJob = viewModelScope.launch {
            var attempt = 0
            while (isActive && this@ChatViewModel.sessionId == sessionId) {
                var reached = false
                var fatal = false
                repository.sessionEvents(sessionId).collect { event ->
                    when (event) {
                        is SessionWatchEvent.Event -> {
                            reached = true
                            applySessionEvent(event.event)
                        }
                        is SessionWatchEvent.Failed -> {
                            if (event.httpCode == 401 || event.httpCode == 403 || event.httpCode == 404) {
                                fatal = true
                            }
                        }
                        SessionWatchEvent.Closed -> Unit
                    }
                }
                if (!isActive || fatal || this@ChatViewModel.sessionId != sessionId) break
                attempt = if (reached) 0 else attempt + 1
                delay(minOf(10_000L, 1_000L shl minOf(attempt, 4)))
            }
        }
    }

    private fun applySessionEvent(event: SessionEventDto) {
        val sid = sessionId ?: return
        when (event) {
            is SessionEventDto.State -> {
                if (event.session.id != sid) return
                event.session.title?.let { _sessionTitle.value = it }
                // 房间流已经在直播真相，不重复重建。
                if (roomStreamJob?.isActive == true || _streaming.value) return
                val stale = lastActiveAt == null || event.session.lastActiveAt > (lastActiveAt ?: 0)
                if (event.session.runningRunId != null || stale) {
                    syncSessionFromDaemon(sid)
                }
            }
            is SessionEventDto.SessionUpdated -> {
                if (event.sessionId == sid) event.title?.let { _sessionTitle.value = it }
            }
            is SessionEventDto.RunStarted -> {
                if (event.sessionId != sid || _historyLoading.value) return
                if (
                    sessionPurpose != "cabinet" &&
                    event.run.taskSource != "panel" &&
                    event.run.taskSource != "summon"
                ) {
                    reconcileRunStartedUser(event.run)
                }
                if (roomStreamJob?.isActive != true) {
                    openRoomStream(sid, after = roomCursor)
                }
            }
            is SessionEventDto.RunFinished -> {
                if (event.sessionId != sid || _historyLoading.value) return
                if (roomStreamJob?.isActive != true) {
                    syncSessionFromDaemon(sid)
                }
            }
            // 内阁会议在移动端没有页面；类型同步即可。
            is SessionEventDto.PanelUpdated -> Unit
            is SessionEventDto.MembersChanged -> {
                if (event.sessionId == sid) loadSessionAgents(sid)
            }
            is SessionEventDto.OverviewUpdated -> {
                if (event.sessionId == sid) {
                    _overviewItems.value = event.items
                }
            }
        }
    }

    /** 房间流可能滞后于 `run_started`；用提示兜底补齐缺失的用户气泡，避免重复或漏显。 */
    private fun reconcileRunStartedUser(run: SessionRunBriefDto) {
        val turnId = run.turnId
        _messages.update { list ->
            val exists = list.any { m ->
                m is ChatUiMessage.User &&
                    ((turnId != null && m.turnId == turnId) || m.runId == run.id)
            }
            if (exists) return@update list
            val localIdx = list.indexOfLast { m ->
                m is ChatUiMessage.User &&
                    m.turnId == null &&
                    m.serverMessageId == null &&
                    m.runId == null &&
                    m.text == run.prompt
            }
            if (localIdx >= 0) {
                list.mapIndexed { idx, m ->
                    if (idx == localIdx && m is ChatUiMessage.User) {
                        if (turnId != null) m.copy(turnId = turnId) else m.copy(runId = run.id)
                    } else {
                        m
                    }
                }
            } else {
                list + ChatUiMessage.User(
                    text = run.prompt,
                    at = run.startedAt,
                    attachmentIds = run.attachmentIds,
                    turnId = turnId,
                    runId = if (turnId == null) run.id else null,
                )
            }
        }
    }

    /** 重连后补偿：离线期间可能有 run 跑完，重新拉详情并重建历史。 */
    private fun syncSessionFromDaemon(sid: String) {
        viewModelScope.launch {
            if (sessionId != sid || roomStreamJob?.isActive == true || _streaming.value) return@launch
            when (val r = repository.sessionDetail(sid, limit = CHAT_HISTORY_PAGE_SIZE)) {
                is NetworkResult.Success -> {
                    if (sessionId != sid || roomStreamJob?.isActive == true || _streaming.value) return@launch
                    val session = r.data.session
                    val directId = session.directAgentId
                    val directName = session.directAgentName
                    _directAgentId.value = directId
                    _directAgentName.value = directName
                    _sessionTitle.value = if (directId != null && !directName.isNullOrBlank()) {
                        directName
                    } else {
                        session.title
                    }
                    _sessionPermissionMode.value = clampPermissionMode(
                        session.permissionMode,
                        _bypassAllowed.value,
                    )
                    _sessionMemoryMode.value = session.memoryMode ?: "normal"
                    _sessionModel.value = session.model
                    _sessionModelParameters.value = session.modelParameters ?: emptyMap()
                    sessionPurpose = session.purpose
                    sessionWorkspaceId = session.workspaceId
                    lastActiveAt = session.lastActiveAt
                    knownRunIds = knownRunIds + r.data.runs.map { it.id }
                    val hasMoreFlag = r.data.hasMore == true
                    val nextSeq = r.data.nextBeforeSeq
                    val rebuilt = reconstructHistory(
                        inputRuns = r.data.runs,
                        rawMessages = r.data.messages,
                        suppressSyntheticTurnUsers = hasMoreFlag,
                        updateSessionMeta = true,
                    )
                    // 两者均为房间事件序号（events.room_seq / sessions.room_seq_floor），取较大值防清理后重放。
                    val detailSeq = r.data.roomSeq
                    val mergedCursor = maxOf(rebuilt.roomCursor ?: 0L, detailSeq ?: 0L)
                    roomCursor = mergedCursor.takeIf { it > 0L }
                    val merged = if (loadedOlderPages) {
                        mergeTailPageMessages(_messages.value, rebuilt.messages)
                    } else {
                        null
                    }
                    if (merged != null) {
                        _messages.value = merged
                    } else {
                        _hasMoreHistory.value = hasMoreFlag
                        nextBeforeSeq = nextSeq
                        loadedOlderPages = false
                        _loadingMoreHistory.value = false
                        _loadMoreError.value = null
                        _messages.value = rebuilt.messages
                    }
                    _streaming.value = _messages.value.any { it is ChatUiMessage.Assistant && !it.done }
                    openRoomStream(sid, after = roomCursor)
                }
                is NetworkResult.Error -> Unit
            }
        }
    }

    /**
     * 把最新一页合并到已翻页列表尾部；若离线期间新增超过一页导致无重叠，返回 null，
     * 由调用方改用最新页并重置游标，避免中间出现静默消息断档。
     */
    private fun mergeTailPageMessages(
        existing: List<ChatUiMessage>,
        tail: List<ChatUiMessage>,
    ): List<ChatUiMessage>? {
        if (tail.isEmpty()) return existing
        val tailIds = tail.map { it.id }.toSet()
        val tailUserServerIds = tail.filterIsInstance<ChatUiMessage.User>().mapNotNull { it.serverMessageId }.toSet()
        val tailRunIds = tail.filterIsInstance<ChatUiMessage.Assistant>().mapNotNull { it.runId }.toSet()
        val overlapIdx = existing.indexOfFirst { msg ->
            msg.id in tailIds ||
                (msg is ChatUiMessage.User && msg.serverMessageId != null && msg.serverMessageId in tailUserServerIds) ||
                (msg is ChatUiMessage.Assistant && msg.runId != null && msg.runId in tailRunIds)
        }
        if (overlapIdx < 0) return null
        val prefix = existing.subList(0, overlapIdx)
        return prefix.filterNot { it.id in tailIds } + tail
    }

    private suspend fun fetchRunEventsMap(targetRuns: List<RunDto>): Map<String, List<SseFrame>> {
        if (targetRuns.isEmpty()) return emptyMap()
        val uniqueIds = targetRuns.map { it.id }.distinct()
        val batchResult = LinkedHashMap<String, List<SseFrame>>(uniqueIds.size)
        for (chunk in uniqueIds.chunked(BATCH_RUN_EVENTS_CHUNK)) {
            when (val res = repository.runEventsBatch(chunk)) {
                is NetworkResult.Success -> {
                    for (id in chunk) {
                        batchResult[id] = res.data.eventsByRunId[id].orEmpty()
                    }
                }
                is NetworkResult.Error -> Unit
            }
        }
        return batchResult
    }

    private data class RebuiltHistory(
        val messages: List<ChatUiMessage>,
        val roomCursor: Long?,
    )

    private data class TimelineEntry(
        val at: Long,
        val items: List<ChatUiMessage>,
    )

    /**
     * 以已提交的 `messages` 时间线为权威，用逐 run 的持久化事件替换为富卡片；
     * 同时兼容 `/api/chat` 非 turn run、失败/空文本 run 与无 run 的遗留会话。
     */
    private suspend fun reconstructHistory(
        inputRuns: List<RunDto>,
        rawMessages: List<MessageDto>,
        suppressSyntheticTurnUsers: Boolean = false,
        updateSessionMeta: Boolean = true,
    ): RebuiltHistory {
        val runs = inputRuns.sortedWith(
            compareBy<RunDto>({ it.answerCommittedSeq ?: Long.MAX_VALUE }, { it.startedAt }),
        )
        val eventsByRunId = fetchRunEventsMap(runs)

        var latestTodos = emptyList<TodoItem>()
        var cursor: Long? = null
        val derivedByRunId = mutableMapOf<String, ChatUiMessage.Assistant>()
        for (run in runs) {
            val active = run.status == "running"
            val frames = eventsByRunId[run.id]
            if (frames == null && !active) continue
            val assistant = if (frames != null) {
                for (frame in frames) {
                    val rs = frame.roomSeq
                    if (rs != null) cursor = maxOf(cursor ?: 0L, rs)
                }
                buildAssistantFromEvents(
                    events = frames,
                    finalize = !active,
                    trackContextUsage = updateSessionMeta,
                ) { latestTodos = it }
                    .copy(id = "a-${run.id}", runId = run.id, agentId = run.agentId)
            } else {
                ChatUiMessage.Assistant(
                    id = "a-${run.id}",
                    done = !active,
                    runId = run.id,
                    agentId = run.agentId,
                )
            }
            derivedByRunId[run.id] = assistant
        }

        val committedRows = rawMessages
            .filter {
                it.committedSeq != null && (
                    it.role == "user" ||
                        it.role == "assistant" ||
                        (it.role == "system" && it.content == CONTEXT_RESET_MARKER)
                    )
            }
            .sortedBy { it.committedSeq }

        val runByTurn = LinkedHashMap<String, RunDto>()
        val runByTask = HashMap<String, RunDto>()
        val runByAnswerSeq = HashMap<Long, RunDto>()
        for (run in runs) {
            val tid = run.turnId
            if (tid != null && tid !in runByTurn) runByTurn[tid] = run
            val taskId = run.taskId
            if (taskId != null) runByTask[taskId] = run
            val seq = run.answerCommittedSeq
            if (seq != null) runByAnswerSeq[seq] = run
        }

        val committedRunIds = mutableSetOf<String>()
        val matchedRunByRowIndex = mutableMapOf<Int, RunDto>()
        val lastCommittedAssistantIndexByTurn = mutableMapOf<String, Int>()
        committedRows.forEachIndexed { idx, row ->
            if (row.role != "assistant") return@forEachIndexed
            val run = row.taskId?.let { runByTask[it] }
                ?: row.committedSeq?.let { runByAnswerSeq[it] }
                ?: row.turnId?.let { tid ->
                    runs
                        .filter { candidate ->
                            candidate.id !in committedRunIds &&
                                candidate.turnId == tid &&
                                (row.agentId == null || candidate.agentId == row.agentId)
                        }
                        .minByOrNull { kotlin.math.abs((it.endedAt ?: it.startedAt) - row.createdAt) }
                }
            if (run != null) {
                committedRunIds += run.id
                matchedRunByRowIndex[idx] = run
                run.turnId?.let { lastCommittedAssistantIndexByTurn[it] = idx }
            } else {
                row.turnId?.let { lastCommittedAssistantIndexByTurn[it] = idx }
            }
        }

        val uncommittedRunsByTurn = mutableMapOf<String, MutableList<RunDto>>()
        for (run in runs) {
            val tid = run.turnId ?: continue
            if (run.id in committedRunIds) continue
            uncommittedRunsByTurn.getOrPut(tid) { mutableListOf() }.add(run)
        }

        val claimedRuns = mutableSetOf<String>()
        val renderedTurns = mutableSetOf<String>()
        val renderedRuns = mutableSetOf<String>()
        val timeline = mutableListOf<TimelineEntry>()

        fun flushTurnRuns(turnId: String, target: MutableList<ChatUiMessage>) {
            val extras = uncommittedRunsByTurn[turnId] ?: return
            for (extra in extras) {
                if (!renderedRuns.add(extra.id)) continue
                target += derivedByRunId[extra.id]
                    ?: ChatUiMessage.Assistant(done = extra.status != "running", runId = extra.id, agentId = extra.agentId)
            }
        }

        committedRows.forEachIndexed { idx, row ->
            if (row.role == "system" && row.content == CONTEXT_RESET_MARKER) {
                timeline += TimelineEntry(
                    row.createdAt,
                    listOf(
                        ChatUiMessage.Divider(
                            text = "上下文已清空",
                            id = if (row.id > 0) "sys-${row.id}" else "sys-${UUID.randomUUID()}",
                        ),
                    ),
                )
            } else if (row.role == "user") {
                val candidate = row.turnId?.let { runByTurn[it] } ?: runs
                    .filter { r ->
                        r.id !in claimedRuns &&
                            r.turnId != null &&
                            r.turnId !in renderedTurns &&
                            r.prompt == row.content
                    }
                    .minByOrNull { kotlin.math.abs(it.startedAt - row.createdAt) }
                val turnId = row.turnId ?: candidate?.turnId
                if (candidate != null) claimedRuns += candidate.id
                if (turnId != null) renderedTurns += turnId
                val items = mutableListOf<ChatUiMessage>(
                    ChatUiMessage.User(
                        text = row.content,
                        at = row.createdAt,
                        attachmentIds = candidate?.attachmentIds ?: emptyList(),
                        turnId = turnId,
                        serverMessageId = row.id.takeIf { it > 0 },
                    ),
                )
                if (turnId != null && turnId !in lastCommittedAssistantIndexByTurn) {
                    flushTurnRuns(turnId, items)
                }
                timeline += TimelineEntry(row.createdAt, items)
            } else {
                val run = matchedRunByRowIndex[idx]
                val items = mutableListOf<ChatUiMessage>()
                if (run != null) {
                    renderedRuns += run.id
                    run.turnId?.let { renderedTurns += it }
                    items += derivedByRunId[run.id] ?: ChatUiMessage.Assistant(
                        blocks = listOf(ContentBlock.Text(row.content)),
                        done = true,
                        runId = run.id,
                        agentId = row.agentId ?: run.agentId,
                    )
                } else {
                    items += ChatUiMessage.Assistant(
                        blocks = listOf(ContentBlock.Text(row.content)),
                        done = true,
                        agentId = row.agentId,
                        id = if (row.id > 0) "m-${row.id}" else "m-${UUID.randomUUID()}",
                    )
                }
                val tid = run?.turnId ?: row.turnId
                if (tid != null && lastCommittedAssistantIndexByTurn[tid] == idx) {
                    flushTurnRuns(tid, items)
                }
                timeline += TimelineEntry(row.createdAt, items)
            }
        }

        // 兼容非 turn run（`/api/chat` / 定时任务 / peer）与不完整快照。
        // 当存在更早分页（suppressSyntheticTurnUsers）时，不凭 turn run 补造用户提问，
        // 避免与旧页中的真实用户消息重复。
        for (run in runs) {
            val tid = run.turnId
            val items = mutableListOf<ChatUiMessage>()
            if (tid != null) {
                if (!suppressSyntheticTurnUsers && renderedTurns.add(tid)) {
                    items += ChatUiMessage.User(
                        text = run.prompt,
                        at = run.startedAt,
                        attachmentIds = run.attachmentIds,
                        runId = run.id,
                        turnId = tid,
                    )
                }
            } else if (run.id !in renderedRuns) {
                items += ChatUiMessage.User(
                    text = run.prompt,
                    at = run.startedAt,
                    attachmentIds = run.attachmentIds,
                    runId = run.id,
                )
            }
            if (renderedRuns.add(run.id)) {
                items += derivedByRunId[run.id]
                    ?: ChatUiMessage.Assistant(done = run.status != "running", runId = run.id, agentId = run.agentId)
            }
            if (items.isNotEmpty()) {
                val insertAt = timeline.indexOfFirst { it.at > run.startedAt }
                if (insertAt >= 0) timeline.add(insertAt, TimelineEntry(run.startedAt, items))
                else timeline += TimelineEntry(run.startedAt, items)
            }
        }

        val list = timeline.flatMap { it.items }.toMutableList()
        if (list.isEmpty() && rawMessages.isNotEmpty()) {
            rawMessages.forEach { m ->
                when {
                    m.role == "system" && m.content == CONTEXT_RESET_MARKER -> {
                        list += ChatUiMessage.Divider("上下文已清空")
                    }
                    m.role == "system" -> Unit
                    m.role == "user" -> {
                        list += ChatUiMessage.User(m.content, m.createdAt, serverMessageId = m.id.takeIf { it > 0 })
                    }
                    else -> {
                        list += ChatUiMessage.Assistant(
                            blocks = listOf(ContentBlock.Text(m.content)),
                            done = true,
                            agentId = m.agentId,
                        )
                    }
                }
            }
        }
        if (updateSessionMeta) {
            _todos.value = latestTodos
        }
        return RebuiltHistory(messages = list, roomCursor = cursor)
    }

    private fun buildAssistantFromEvents(
        events: List<SseFrame>,
        finalize: Boolean = true,
        trackContextUsage: Boolean = true,
        onTodos: (List<TodoItem>) -> Unit = {},
    ): ChatUiMessage.Assistant {
        var a = ChatUiMessage.Assistant()
        for (frame in events) {
            val e = frame.event
            if (e is NormalizedEvent.PermissionRequest) continue // 审批请求是瞬态，不进历史
            if (e is NormalizedEvent.UserMessage) continue
            if (e is NormalizedEvent.ToolUse && e.name == "TodoWrite") {
                val parsed = parseTodos(e.input)
                onTodos(parsed)
                a = a.copy(todos = parsed)
                continue
            }
            if (trackContextUsage) trackContext(e)
            a = updateAssistant(a, e)
        }
        return if (finalize) finalizeAssistant(a) else a
    }

    fun attachImage(bytes: ByteArray, contentType: String, previewUri: Uri) {
        if (_attachments.value.size >= 8) return
        val localId = UUID.randomUUID().toString()
        _attachments.update {
            it + AttachmentDraft(localId = localId, previewUri = previewUri, uploading = true)
        }
        viewModelScope.launch {
            when (val result = attachmentRepository.upload(bytes, contentType)) {
                is NetworkResult.Success -> _attachments.update { list ->
                    list.map {
                        if (it.localId == localId) {
                            it.copy(remoteId = result.data.id, uploading = false, error = null)
                        } else {
                            it
                        }
                    }
                }
                is NetworkResult.Error -> _attachments.update { list ->
                    list.map {
                        if (it.localId == localId) {
                            it.copy(uploading = false, error = friendlyError(result))
                        } else {
                            it
                        }
                    }
                }
            }
        }
    }

    fun removeAttachment(localId: String) {
        _attachments.update { list -> list.filterNot { it.localId == localId } }
    }

    /**
     * 语音转写：成功后只发文本事件，由界面填进输入框让用户确认；永不自动发送。
     * 过短录音在本地直接判为「未识别」，省一次网络请求。
     */
    fun transcribe(wav: ByteArray) {
        if (_transcribing.value) return
        if (wav.size < MIN_VOICE_BYTES) {
            _voiceError.value = friendlyMessage("asr_no_speech", null, "")
            return
        }
        _transcribing.value = true
        viewModelScope.launch {
            try {
                when (val result = asrRepository.transcribe(wav)) {
                    is NetworkResult.Success -> {
                        val text = result.data.text.trim()
                        if (text.isEmpty()) {
                            _voiceError.value = friendlyMessage("asr_no_speech", null, "")
                        } else {
                            _transcripts.emit(text)
                        }
                    }
                    is NetworkResult.Error -> _voiceError.value = friendlyError(result)
                }
            } finally {
                _transcribing.value = false
            }
        }
    }

    fun consumeVoiceError() {
        _voiceError.value = null
    }

    fun send(text: String, mentions: List<String> = emptyList()) {
        if (_attachments.value.any { it.uploading } || turnSending) return
        val attachmentIds = _attachments.value.mapNotNull { it.remoteId }
        val prompt = text.trim().ifEmpty {
            if (attachmentIds.isNotEmpty()) "请查看这些图片。" else ""
        }
        if (prompt.isEmpty()) return
        val resolvedMentions = if (_directAgentId.value != null) {
            // 1:1 Bot 会话禁止 @ 拉其他人，避免正文里的 @ 触发 daemon 409。
            emptyList()
        } else {
            mentions.ifEmpty {
                val allAgents = buildList {
                    val seen = mutableSetOf<String>()
                    _sessionAgents.value.forEach { if (seen.add(it.id)) add(it.id to it.name) }
                    _workspaceAgents.value.filter { it.enabled }.forEach { if (seen.add(it.id)) add(it.id to it.name) }
                }
                extractMentionedAgentIds(prompt, allAgents)
            }
        }
        if (sessionId == null && _sessionTitle.value == null) {
            _sessionTitle.value = prompt.take(60)
        }
        val commandId = UUID.randomUUID().toString()
        _messages.update {
            it + ChatUiMessage.User(
                text = prompt,
                at = System.currentTimeMillis(),
                attachmentIds = attachmentIds,
                commandId = commandId,
            )
        }
        _error.value = null
        _streaming.value = true
        turnSending = true

        val sessionIdAtSend = sessionId
        val runtime = initialRuntime
        val workspaceId = initialWorkspaceId
        val permissionMode = initialPermissionMode
        val model = if (sessionIdAtSend == null) _sessionModel.value else null
        val modelParameters = if (sessionIdAtSend == null) _sessionModelParameters.value.ifEmpty { null } else null
        _attachments.value = emptyList()
        initialRuntime = null
        initialWorkspaceId = null
        initialPermissionMode = null

        viewModelScope.launch {
            try {
                var targetSessionId = sessionIdAtSend
                if (targetSessionId == null) {
                    val created = repository.createSession(
                        CreateSessionRequest(
                            workspaceId = workspaceId,
                            runtime = runtime,
                            permissionMode = permissionMode,
                            model = model,
                            modelParameters = modelParameters,
                            title = prompt,
                            prompt = prompt,
                            mentions = resolvedMentions.ifEmpty { null },
                            commandId = commandId,
                            attachmentIds = attachmentIds.ifEmpty { null },
                        ),
                    )
                    when (created) {
                        is NetworkResult.Error -> {
                            _error.value = friendlyError(created)
                            _streaming.value = hasActiveAssistant()
                            return@launch
                        }
                        is NetworkResult.Success -> {
                            val session = created.data.session
                            targetSessionId = session.id
                            sessionId = session.id
                            _sessionTitle.value = session.title ?: _sessionTitle.value
                            if (session.runtime.isNotBlank()) _sessionRuntime.value = session.runtime
                            _sessionPermissionMode.value = clampPermissionMode(
                                session.permissionMode,
                                _bypassAllowed.value,
                            )
                            _sessionMemoryMode.value = session.memoryMode ?: "normal"
                            _sessionModel.value = session.model
                            _sessionModelParameters.value = session.modelParameters ?: emptyMap()
                            sessionPurpose = session.purpose
                            ChatVisibility.enter(session.id)
                            RunWatchCenter.clearFor(session.id)
                            startSessionWatch(session.id)
                            loadSessionAgents(session.id)
                            loadSessionOverview(session.id, silent = true)

                            val firstTurn = created.data.turn
                            if (firstTurn != null) {
                                stampTurnOnUserBubble(commandId, firstTurn.turnId)
                                describeDropped(firstTurn.dropped)?.let { _error.value = it }
                                roomCursor = 0L
                                openRoomStream(session.id, after = 0L)
                                return@launch
                            }
                        }
                    }
                }

                openRoomStream(targetSessionId, after = roomCursor)
                when (
                    val sent = repository.createTurn(
                        targetSessionId,
                        CreateTurnRequest(
                            prompt = prompt,
                            mentions = resolvedMentions.ifEmpty { null },
                            commandId = commandId,
                            attachmentIds = attachmentIds.ifEmpty { null },
                        ),
                    )
                ) {
                    is NetworkResult.Success -> {
                        stampTurnOnUserBubble(commandId, sent.data.turnId)
                        describeDropped(sent.data.dropped)?.let { _error.value = it }
                    }
                    is NetworkResult.Error -> {
                        _error.value = friendlyError(sent)
                        _streaming.value = hasActiveAssistant()
                    }
                }
            } finally {
                turnSending = false
            }
        }
    }

    private fun stampTurnOnUserBubble(commandId: String, turnId: String) {
        if (turnId.isBlank()) return
        _messages.update { list ->
            val hasOptimistic = list.any { it is ChatUiMessage.User && it.commandId == commandId }
            list.mapNotNull { message ->
                if (message is ChatUiMessage.User && message.commandId == commandId) {
                    message.copy(turnId = turnId)
                } else if (
                    hasOptimistic &&
                    message is ChatUiMessage.User &&
                    message.turnId == turnId &&
                    message.serverMessageId == null &&
                    message.commandId != commandId
                ) {
                    null
                } else {
                    message
                }
            }
        }
    }

    private fun hasActiveAssistant(): Boolean =
        _messages.value.any { it is ChatUiMessage.Assistant && !it.done }

    private fun extractMentionedAgentIds(text: String, agents: List<Pair<String, String>>): List<String> {
        if (agents.isEmpty() || !text.contains('@')) return emptyList()
        val ids = mutableListOf<String>()
        val seen = mutableSetOf<String>()
        for ((id, name) in agents) {
            val needle = "@$name"
            var from = 0
            while (true) {
                val at = text.indexOf(needle, from)
                if (at < 0) break
                val end = at + needle.length
                val prevOk = at == 0 || text[at - 1].isWhitespace() || !text[at - 1].isLetterOrDigit() && text[at - 1] != '_'
                val nextOk = end >= text.length || (!text[end].isLetterOrDigit() && text[end] != '_')
                if (prevOk && nextOk) {
                    if (seen.add(id)) ids += id
                    break
                }
                from = end
            }
        }
        return ids
    }

    private fun describeDropped(dropped: List<TurnDroppedAgentDto>): String? {
        if (dropped.isEmpty()) return null
        val details = dropped.joinToString("、") { item ->
            val reason = when (item.reason) {
                "room_full" -> "房间已满"
                "disabled" -> "已停用"
                "offline" -> "不在线"
                "writable_limit" -> "已有可写 Bot"
                else -> item.reason
            }
            if (reason.isBlank()) item.name else "${item.name}（$reason）"
        }
        return "未发给 $details"
    }

    /** 建立并维护房间多路复用流，断线时用 `roomCursor` 自动续传。 */
    private fun openRoomStream(sid: String, after: Long? = roomCursor) {
        if (roomStreamJob?.isActive == true && sessionId == sid) return
        val gen = ++roomStreamGen
        roomStreamJob?.cancel()
        roomStreamJob = viewModelScope.launch {
            var attempt = 0
            var cursor = after
            while (isActive && sessionId == sid && gen == roomStreamGen) {
                var reached = false
                var fatal = false
                repository.roomStream(sid, cursor).collect { evt ->
                    when (evt) {
                        is ChatStreamEvent.Frame -> {
                            reached = true
                            if (_reconnecting.value) _reconnecting.value = false
                            val rs = evt.frame.roomSeq
                            if (rs != null) {
                                cursor = maxOf(cursor ?: 0L, rs)
                                roomCursor = maxOf(roomCursor ?: 0L, rs)
                            }
                            handleRoomFrame(sid, evt.frame)
                        }
                        is ChatStreamEvent.Failed -> {
                            flushPendingTextDeltas()
                            if (evt.httpCode == 401 || evt.httpCode == 403 || evt.httpCode == 404) {
                                fatal = true
                            }
                        }
                        ChatStreamEvent.Closed -> flushPendingTextDeltas()
                    }
                }
                flushPendingTextDeltas()
                if (!isActive || fatal || sessionId != sid || gen != roomStreamGen) break
                attempt = if (reached) 0 else attempt + 1
                if (_streaming.value) _reconnecting.value = true
                delay(minOf(10_000L, 1_000L shl minOf(attempt, 4)))
                cursor = roomCursor ?: cursor
            }
            if (gen == roomStreamGen) _reconnecting.value = false
        }
    }

    private fun closeRoomStream() {
        roomStreamGen++
        roomStreamJob?.cancel()
        roomStreamJob = null
        deltaFlushJob?.cancel()
        deltaFlushJob = null
        pendingTextDeltas.clear()
        _reconnecting.value = false
    }

    private fun scheduleDeltaFlush() {
        if (deltaFlushJob?.isActive == true) return
        deltaFlushJob = viewModelScope.launch {
            delay(DELTA_FLUSH_MS)
            deltaFlushJob = null
            flushPendingTextDeltas()
        }
    }

    private fun flushPendingTextDeltas() {
        deltaFlushJob?.cancel()
        deltaFlushJob = null
        if (pendingTextDeltas.isEmpty()) return
        val batch = pendingTextDeltas.entries.map { (runId, entry) ->
            Triple(runId, entry.agentId, entry.text.toString())
        }
        pendingTextDeltas.clear()
        _messages.update { list ->
            val mutable = list.toMutableList()
            for ((runId, agentId, delta) in batch) {
                if (delta.isEmpty()) continue
                val idx = mutable.indexOfLast { it is ChatUiMessage.Assistant && it.runId == runId }
                val current = if (idx >= 0) {
                    mutable[idx] as ChatUiMessage.Assistant
                } else {
                    ChatUiMessage.Assistant(
                        done = false,
                        runId = runId,
                        agentId = agentId,
                    )
                }
                var updated = updateAssistant(current, NormalizedEvent.TextDelta(delta))
                if (agentId != null && updated.agentId == null) {
                    updated = updated.copy(agentId = agentId)
                }
                if (idx >= 0) {
                    mutable[idx] = updated
                } else {
                    mutable.add(updated)
                }
            }
            mutable
        }
    }

    private fun handleRoomFrame(sid: String, frame: SseFrame) {
        val e = frame.event
        if (e is NormalizedEvent.TextDelta && frame.runId.isNotBlank()) {
            val runId = frame.runId
            if (runId !in knownRunIds) knownRunIds = knownRunIds + runId
            _runId.value = runId
            _streaming.value = true
            RunWatchCenter.watch(runId, sid, _sessionTitle.value)
            val entry = pendingTextDeltas.getOrPut(runId) {
                BufferedTextDelta(agentId = frame.agentId)
            }
            entry.text.append(e.delta)
            scheduleDeltaFlush()
            return
        }
        // 非 delta 边界帧（工具/状态/结束/错误/提问等）先冲刷已攒正文，保持严格时间序。
        flushPendingTextDeltas()
        if (e is NormalizedEvent.UserMessage) {
            reconcileUserMessage(e)
            return
        }
        if (e is NormalizedEvent.PermissionRequest) {
            enqueuePermission(e)
            return
        }
        if (e is NormalizedEvent.Status && e.sessionId != null && sessionId == null) {
            sessionId = e.sessionId
        }
        val runId = frame.runId
        if (runId.isBlank()) return
        if (runId !in knownRunIds) knownRunIds = knownRunIds + runId

        val terminal = isTerminal(e)
        if (!terminal) {
            _runId.value = runId
            _streaming.value = true
            RunWatchCenter.watch(runId, sid, _sessionTitle.value)
        }
        if (e is NormalizedEvent.ToolUse && e.name == "TodoWrite") {
            _todos.value = parseTodos(e.input)
        }
        trackContext(e)
        _messages.update { list ->
            val idx = list.indexOfLast { it is ChatUiMessage.Assistant && it.runId == runId }
            val current = if (idx >= 0) {
                list[idx] as ChatUiMessage.Assistant
            } else {
                ChatUiMessage.Assistant(
                    done = false,
                    runId = runId,
                    agentId = frame.agentId,
                )
            }
            var updated = updateAssistant(current, e)
            if (frame.agentId != null && updated.agentId == null) {
                updated = updated.copy(agentId = frame.agentId)
            }
            if (terminal) {
                if (e is NormalizedEvent.Status && e.label == "succeeded" && updated.error != null) {
                    updated = updated.copy(error = null)
                }
                updated = finalizeAssistant(updated)
            }
            if (idx >= 0) {
                list.mapIndexed { i, m -> if (i == idx) updated else m }
            } else {
                list + updated
            }
        }
        if (terminal) {
            val stillRunning = hasActiveAssistant()
            _streaming.value = stillRunning
            if (!stillRunning) {
                _runId.value = null
            }
        }
    }

    private fun reconcileUserMessage(e: NormalizedEvent.UserMessage) {
        fun matches(m: ChatUiMessage): Boolean =
            m is ChatUiMessage.User && (
                (e.messageId > 0 && m.serverMessageId == e.messageId) ||
                    (e.turnId != null && m.turnId == e.turnId) ||
                    (e.runId != null && m.runId == e.runId) ||
                    (e.commandId != null && m.commandId == e.commandId)
                )

        _messages.update { list ->
            val idx = list.indexOfFirst(::matches)
            val existing = if (idx >= 0) list[idx] as ChatUiMessage.User else null
            val reconciled = ChatUiMessage.User(
                text = e.text,
                at = if (e.createdAt > 0) e.createdAt else existing?.at ?: System.currentTimeMillis(),
                attachmentIds = e.attachmentIds.ifEmpty { existing?.attachmentIds ?: emptyList() },
                turnId = e.turnId ?: existing?.turnId,
                runId = e.runId ?: existing?.runId,
                commandId = e.commandId ?: existing?.commandId,
                serverMessageId = e.messageId.takeIf { it > 0 } ?: existing?.serverMessageId,
            )
            if (idx >= 0) {
                list.mapIndexedNotNull { i, m ->
                    when {
                        i == idx -> reconciled
                        matches(m) -> null
                        else -> m
                    }
                }
            } else {
                list + reconciled
            }
        }
    }

    private fun isTerminal(e: NormalizedEvent): Boolean = when (e) {
        is NormalizedEvent.Status -> e.terminal == true
        is NormalizedEvent.Error -> e.terminal == true
        else -> false
    }

    fun openSessionPermissions() {
        val id = sessionId ?: return
        _sessionPermissions.value = SessionPermissionsUiState.Loading
        viewModelScope.launch {
            when (val r = sessionRepository.permissions(id)) {
                is NetworkResult.Success -> {
                    val mode = clampPermissionMode(r.data.mode, _bypassAllowed.value)
                    _sessionPermissionMode.value = mode
                    _sessionPermissions.value = SessionPermissionsUiState.Ready(
                        mode = mode,
                        grants = r.data.grants,
                    )
                }
                is NetworkResult.Error -> _sessionPermissions.value = SessionPermissionsUiState.Error(friendlyError(r))
            }
        }
    }

    fun closeSessionPermissions() {
        _sessionPermissions.value = null
    }

    /** 打开模型选择器时调用；目录只拉一次，失败则下次重试，额度每次刷新。 */
    fun loadModels() {
        val runtime = _sessionRuntime.value ?: return
        loadQuota()
        if (modelsRuntime == runtime) return
        _modelsLoading.value = true
        _modelsError.value = null
        viewModelScope.launch {
            when (val r = metaRepository.models(runtime)) {
                is NetworkResult.Success -> {
                    _models.value = r.data.models
                    modelsRuntime = runtime
                }
                is NetworkResult.Error -> {
                    _models.value = emptyList()
                    // 不写 modelsRuntime：用户点「重试」时还会再拉一次。
                    _modelsError.value = friendlyError(r)
                }
            }
            _modelsLoading.value = false
        }
    }

    /** 订阅额度是附带的展示：拉不到就当作没有，不该打断模型列表。 */
    private fun loadQuota() {
        val runtime = _sessionRuntime.value ?: return
        if (_quota.value?.runtime != runtime) _quota.value = null
        val gen = ++quotaGeneration
        viewModelScope.launch {
            val next = when (val q = metaRepository.quota(runtime)) {
                is NetworkResult.Success -> q.data.quota
                is NetworkResult.Error -> null
            }
            if (quotaGeneration == gen && _sessionRuntime.value == runtime) {
                _quota.value = next
            }
        }
    }

    /** 切换模型；新模型不支持的原参数会被丢弃（回到默认）。 */
    fun selectSessionModel(model: String?) {
        val supported = _models.value.find { it.id == model }?.parameters
        val next = _sessionModelParameters.value.filter { (key, value) ->
            supported?.find { it.id == key }?.values?.any { it.id == value } == true
        }
        updateSessionSelection(model, next)
    }

    /** 原子切换模型与单个参数（如推理强度）。 */
    fun selectSessionModelAndParameter(model: String?, parameterId: String, valueId: String?) {
        val supported = _models.value.find { it.id == model }?.parameters
        val next = _sessionModelParameters.value
            .filter { (key, value) ->
                supported?.find { it.id == key }?.values?.any { it.id == value } == true
            }
            .toMutableMap()
        if (valueId == null) next.remove(parameterId) else next[parameterId] = valueId
        updateSessionSelection(model, next)
    }

    /** 切换后续 run 的模型与参数；正在运行的那一轮不受影响。 */
    private fun updateSessionSelection(model: String?, parameters: Map<String, String>) {
        val id = sessionId
        if (id == null) {
            _sessionModel.value = model
            _sessionModelParameters.value = parameters
            return
        }
        viewModelScope.launch {
            when (val r = sessionRepository.updateSessionModel(id, model, parameters.ifEmpty { null })) {
                is NetworkResult.Success -> {
                    _sessionModel.value = r.data.model
                    _sessionModelParameters.value = r.data.modelParameters ?: emptyMap()
                }
                is NetworkResult.Error -> _error.value = friendlyError(r)
            }
        }
    }

    fun updateSessionMemoryMode(mode: String) {
        if (mode != "normal" && mode != "no_injection" && mode != "off") return
        val id = sessionId ?: return
        viewModelScope.launch {
            when (val r = repository.setSessionMemoryMode(id, mode)) {
                is NetworkResult.Success -> _sessionMemoryMode.value = mode
                is NetworkResult.Error -> _error.value = friendlyError(r)
            }
        }
    }

    fun updateSessionPermissionMode(mode: String) {
        val effective = clampPermissionMode(mode, _bypassAllowed.value)
        val id = sessionId
        if (id == null) {
            initialPermissionMode = effective
            _sessionPermissionMode.value = effective
            return
        }
        viewModelScope.launch {
            when (val r = sessionRepository.updatePermissionMode(id, effective)) {
                is NetworkResult.Success -> {
                    _sessionPermissionMode.value = effective
                    if (_sessionPermissions.value != null) openSessionPermissions()
                }
                is NetworkResult.Error -> _error.value = friendlyError(r)
            }
        }
    }

    fun revokePermissionGrant(toolName: String) {
        val id = sessionId ?: return
        viewModelScope.launch {
            when (val r = sessionRepository.deletePermissionGrant(id, toolName)) {
                is NetworkResult.Success -> openSessionPermissions()
                is NetworkResult.Error -> _error.value = friendlyError(r)
            }
        }
    }

    fun revokeAllPermissionGrants() {
        val id = sessionId ?: return
        viewModelScope.launch {
            when (val r = sessionRepository.deletePermissionGrants(id)) {
                is NetworkResult.Success -> openSessionPermissions()
                is NetworkResult.Error -> _error.value = friendlyError(r)
            }
        }
    }

    private fun updateAssistant(a: ChatUiMessage.Assistant, e: NormalizedEvent): ChatUiMessage.Assistant = when (e) {
        is NormalizedEvent.Status -> if (e.terminal == true) finalizeAssistant(a) else a
        is NormalizedEvent.TextDelta -> a.copy(blocks = appendText(endThinking(a.blocks), e.delta))
        // 思考正文不再下发（旧 daemon 仍可能发 delta）：保留卡片，不存文本。
        is NormalizedEvent.ThinkingDelta -> a.copy(blocks = keepThinking(a.blocks))
        is NormalizedEvent.ThinkingStart -> a.copy(
            blocks = endThinking(a.blocks) + ContentBlock.Thinking(active = true),
        )
        is NormalizedEvent.ToolUse -> if (e.name == "TodoWrite") {
            a.copy(todos = parseTodos(e.input))
        } else {
            a.copy(
                blocks = endThinking(a.blocks) +
                    ContentBlock.ToolUse(id = e.id, name = e.name, input = e.input, running = true),
            )
        }
        is NormalizedEvent.ToolResult -> a.copy(
            blocks = endThinking(a.blocks).map { b ->
                if (b is ContentBlock.ToolUse && b.id == e.toolUseId) {
                    b.copy(
                        result = e.content,
                        isError = e.isError == true,
                        interrupted = e.interrupted == true,
                        running = false,
                    )
                } else {
                    b
                }
            },
        )
        // 用量帧出现在一次模型回合的边界，即思考块已经结束。
        is NormalizedEvent.Usage -> a.copy(blocks = endThinking(a.blocks), usage = parseUsage(e) ?: a.usage)
        is NormalizedEvent.TurnEnd -> a.copy(blocks = endThinking(a.blocks))
        is NormalizedEvent.ContextCompacted -> a.copy(
            blocks = endThinking(a.blocks) +
                ContentBlock.Notice(
                    "更早的对话已压缩 · ${formatTokens(e.beforeTokens)} → ${formatTokens(e.afterTokens)} tokens",
                ),
        )
        is NormalizedEvent.Error ->
            if (e.terminal == true) {
                finalizeAssistant(a.copy(error = e.message))
            } else {
                a.copy(error = e.message, blocks = endThinking(a.blocks))
            }
        is NormalizedEvent.PermissionRequest -> a.copy(blocks = endThinking(a.blocks))
        is NormalizedEvent.UserMessage -> a
        is NormalizedEvent.Question -> a.copy(
            blocks = endThinking(a.blocks) +
                ContentBlock.Question(
                    toolUseId = e.toolUseId,
                    questions = e.questions,
                    answered = e.answerStatus == "allowed",
                    answerStatus = e.answerStatus,
                    answers = e.answers,
                    answerText = e.answerText,
                    permissionId = e.permissionId,
                ),
        )
    }

    /** 可见内容或回合边界到来时，结束最后一张思考卡片（停止转圈）。 */
    private fun endThinking(blocks: List<ContentBlock>): List<ContentBlock> {
        val last = blocks.lastOrNull()
        if (last !is ContentBlock.Thinking || !last.active) return blocks
        return blocks.dropLast(1) + last.copy(active = false)
    }

    /** 旧 daemon 仍会流式发 thinking_delta：保证卡片存在且处于进行中，不存内容。 */
    private fun keepThinking(blocks: List<ContentBlock>): List<ContentBlock> {
        val last = blocks.lastOrNull()
        return if (last is ContentBlock.Thinking) {
            if (last.active) blocks else blocks.dropLast(1) + last.copy(active = true)
        } else {
            blocks + ContentBlock.Thinking(active = true)
        }
    }

    /**
     * 收口一条助手回复：标 done，并把还没拿到结果的工具卡标成「中断」。
     *
     * daemon 也会在 run 结束时补发中断结果，但点「停止」时客户端已经提前掐了流、读不到那一帧，
     * 所以本地收口必须自己再关一遍，否则卡片会一直转圈。
     */
    private fun finalizeAssistant(a: ChatUiMessage.Assistant): ChatUiMessage.Assistant {
        val ended = endThinking(a.blocks)
        if (a.done && ended.none { it is ContentBlock.ToolUse && it.running }) {
            return if (ended === a.blocks) a else a.copy(blocks = ended)
        }
        return a.copy(
            done = true,
            blocks = ended.map { b ->
                if (b is ContentBlock.ToolUse && b.running) b.copy(running = false, interrupted = true) else b
            },
        )
    }

    private fun appendText(blocks: List<ContentBlock>, delta: String): List<ContentBlock> {
        val last = blocks.lastOrNull()
        return if (last is ContentBlock.Text) {
            blocks.dropLast(1) + last.copy(text = last.text + delta)
        } else {
            blocks + ContentBlock.Text(delta)
        }
    }

    /**
     * 会话级上下文占用：只认带 `contextTokens` 的帧。
     *
     * 字段缺省表示「本帧不含此信息」（例如运行时的传输层错误帧），必须保留上一个已知值，
     * 不能当成 0 或清空。
     */
    private fun trackContext(e: NormalizedEvent) {
        if (e !is NormalizedEvent.Usage) return
        val tokens = e.contextTokens ?: return
        _contextUsage.value = ContextUsage(tokens = tokens, window = e.contextWindow)
    }

    private fun parseUsage(u: NormalizedEvent.Usage): UsageInfo? {
        val obj = u.usage as? JsonObject
        val input = (obj?.get("input_tokens") as? JsonPrimitive)?.content?.toLongOrNull()
        val output = (obj?.get("output_tokens") as? JsonPrimitive)?.content?.toLongOrNull()
        if (input == null && output == null && u.costUsd == null) return null
        return UsageInfo(inputTokens = input, outputTokens = output, costUsd = u.costUsd)
    }

    fun answerQuestion(
        toolUseId: String,
        answerText: String,
        answers: Map<String, List<String>>,
    ) {
        val answer = answerText.trim()
        if (answer.isEmpty()) return
        val question = findQuestion(toolUseId) ?: return
        val permissionId = question.permissionId
        if (permissionId != null) {
            // 阻塞式提问（builtin / Codex）：结构化答案通过权限端点回填 tool_result，run 继续。
            if (question.answered) return
            // 答案同时写回本地 block：直播中的卡片来自事件流，事件里没有答案，
            // 不写回的话要等重进会话（从持久化事件重建）才看得到勾选。
            setQuestionAnswered(toolUseId, true, answers)
            viewModelScope.launch {
                val response = buildJsonObject {
                    put("answers", buildJsonObject {
                        answers.forEach { (id, labels) ->
                            put(id, buildJsonObject {
                                put("answers", JsonArray(labels.map { JsonPrimitive(it) }))
                            })
                        }
                    })
                }
                when (val r = repository.decidePermission(permissionId, "allow", null, response)) {
                    is NetworkResult.Success -> Unit
                    is NetworkResult.Error -> {
                        setQuestionAnswered(toolUseId, false)
                        _error.value = friendlyError(r)
                    }
                }
            }
            return
        }
        // Claude 等 headless runtime：答案只能作为下一条消息发出去。
        if (_streaming.value) return
        setQuestionAnswered(toolUseId, true)
        send(answer)
    }

    private fun findQuestion(toolUseId: String): ContentBlock.Question? {
        for (message in _messages.value) {
            if (message !is ChatUiMessage.Assistant) continue
            for (block in message.blocks) {
                if (block is ContentBlock.Question && block.toolUseId == toolUseId) return block
            }
        }
        return null
    }

    private fun setQuestionAnswered(
        toolUseId: String,
        answered: Boolean,
        answers: Map<String, List<String>>? = null,
    ) {
        _messages.update { list ->
            list.map { message ->
                if (message is ChatUiMessage.Assistant) {
                    message.copy(blocks = message.blocks.map { block ->
                        if (block is ContentBlock.Question && block.toolUseId == toolUseId) {
                            block.copy(
                                answered = answered,
                                answers = if (answers != null) answers else block.answers,
                            )
                        } else {
                            block
                        }
                    })
                } else {
                    message
                }
            }
        }
    }

    fun decidePermission(decision: String, reason: String? = null, response: JsonElement? = null) {
        val p = _permission.value ?: return
        if (_permissionSubmitting.value) return
        _permissionSubmitting.value = true
        _permissionInputError.value = null
        viewModelScope.launch {
            try {
                when (val r = repository.decidePermission(p.permissionId, decision, reason, response)) {
                    is NetworkResult.Success -> dismissPermission(p.permissionId)
                    is NetworkResult.Error -> {
                        // 回答没通过服务端校验：错误属于这次输入，回填进弹窗而不是 snackbar。
                        if (r.apiCode == "bad_response") {
                            _permissionInputError.value = friendlyError(r)
                        } else {
                            _error.value = friendlyError(r)
                        }
                        // Keep the input on transient failures so the operator can retry.
                        if (r.code == 404 || r.code == 409) dismissPermission(p.permissionId)
                    }
                }
            } finally {
                _permissionSubmitting.value = false
            }
        }
    }

    private fun enqueuePermission(req: NormalizedEvent.PermissionRequest) {
        // 已决（allowed/denied/timed_out）状态帧表示该请求不需要再审批：
        // 重连回放时跳过，运行中收到状态更新时还要把已排队的同 id 请求移除。
        if (req.status != null && req.status != "pending") {
            dismissPermission(req.permissionId)
            return
        }
        if (!queuedPermissionIds.add(req.permissionId)) return
        if (_permission.value == null) {
            _permissionInputError.value = null
            _permission.value = req
        } else {
            permissionQueue.addLast(req)
        }
    }

    private fun dismissPermission(permissionId: String) {
        queuedPermissionIds.remove(permissionId)
        val remaining = permissionQueue.filterNot { it.permissionId == permissionId }
        permissionQueue.clear()
        permissionQueue.addAll(remaining)
        if (_permission.value?.permissionId == permissionId) {
            // 弹窗换人：上一条请求的输入错误不能跟到下一条。
            _permissionInputError.value = null
            _permission.value = permissionQueue.removeFirstOrNull()
        }
    }

    // ── 会话里的助手（agent）────────────────────────────────────
    //
    // 404 一律当成「这台 daemon 还没有这个功能」：静默关掉入口，不弹错误。
    // 「这里什么都没有」和「这个版本没有这个东西」是两件事。

    fun loadSessionAgents(sessionId: String) {
        viewModelScope.launch {
            when (val r = agentRepository.sessionAgents(sessionId)) {
                is NetworkResult.Success -> {
                    _agentsSupported.value = true
                    _sessionAgents.value = r.data.agents
                    _roomCapacity.value = r.data.capacity
                    _agentError.value = null
                }
                is NetworkResult.Error -> {
                    if (r.code == 404) {
                        _agentsSupported.value = false
                        _sessionAgents.value = emptyList()
                        _roomCapacity.value = null
                    } else {
                        _agentError.value = r.message
                    }
                }
            }
        }
    }

    /** 工作区里可选的 agent（新建会话选人 / 添加成员）。 */
    fun loadWorkspaceAgents(workspaceId: String) {
        viewModelScope.launch {
            when (val r = agentRepository.listByWorkspace(workspaceId)) {
                is NetworkResult.Success -> {
                    _agentsSupported.value = true
                    _workspaceAgents.value = r.data
                }
                is NetworkResult.Error -> if (r.code != 404) _agentError.value = r.message
            }
        }
    }

    /**
     * 用当前会话所属工作区刷新候选 agent。
     *
     * 已有会话从它自己的记录取；新会话用待发送时选定的工作区。两者都没有时
     * 交给 workspaceRepository 决定（与服务端同样的兜底顺序）。
     */
    fun refreshWorkspaceAgents() {
        viewModelScope.launch {
            val id = sessionId?.let { repository.sessionDetail(it, limit = 1) }
                ?.let { if (it is NetworkResult.Success) it.data.session.workspaceId else null }
                ?: initialWorkspaceId
                ?: (workspaceRepository.config() as? NetworkResult.Success)?.data?.defaultWorkspaceId
            if (id != null) loadWorkspaceAgents(id)
        }
    }

    fun addSessionAgent(agentId: String) {
        val id = sessionId ?: return
        viewModelScope.launch {
            when (val r = agentRepository.addToSession(id, agentId)) {
                is NetworkResult.Success -> loadSessionAgents(id)
                is NetworkResult.Error -> _agentError.value = friendlyError(r)
            }
        }
    }

    fun removeSessionAgent(agentId: String) {
        val id = sessionId ?: return
        viewModelScope.launch {
            when (val r = agentRepository.removeFromSession(id, agentId)) {
                is NetworkResult.Success -> loadSessionAgents(id)
                is NetworkResult.Error -> _agentError.value = friendlyError(r)
            }
        }
    }

    /**
     * 清空某个 agent 在本会话的上下文。
     *
     * 清 paboot 侧的 thread / transcript 绑定，daemon 随后在后台不可恢复地删除 runtime 侧的会话记录
     * （UI 已先确认）。runtime 自己存的记忆（例如 Claude 的项目记忆）清不掉 —— 下次发言是新的 provider
     * 会话，但项目记忆仍会被它加载。
     */
    fun resetAgentContext(agentId: String) {
        val id = sessionId ?: return
        viewModelScope.launch {
            when (val r = agentRepository.resetContext(id, agentId)) {
                is NetworkResult.Success -> {
                    if (_directAgentId.value == agentId) {
                        _contextUsage.value = null
                        _messages.update { list ->
                            if (list.lastOrNull() is ChatUiMessage.Divider) list
                            else list + ChatUiMessage.Divider("上下文已清空")
                        }
                    }
                    loadSessionAgents(id)
                }
                is NetworkResult.Error -> _agentError.value = when (r.apiCode) {
                    "run_in_progress" -> "该 Bot 正在回答，等它结束后再清空上下文"
                    else -> r.message
                }
            }
        }
    }

    /**
     * 1:1 会话清空聊天记录：优先原地清空，旧版 daemon 回退删除会话。
     * 回调 `removedSession` 为 `true` 表示整个会话已被删除（应退回会话列表），
     * 为 `false` 表示已原地清空并刷新当前会话。
     */
    fun deleteCurrentSession(onCleared: (removedSession: Boolean) -> Unit) {
        val id = sessionId ?: return
        if (_deletingSession.value) return
        _deletingSession.value = true
        viewModelScope.launch {
            try {
                val isDirect = !_directAgentId.value.isNullOrBlank()
                if (isDirect) {
                    when (val r = sessionRepository.clearSessionHistory(id)) {
                        is NetworkResult.Success -> {
                            val clearedInPlace = r.data
                            closeRoomStream()
                            sessionWatchJob?.cancel()
                            if (clearedInPlace) {
                                load(id)
                                onCleared(false)
                            } else {
                                onCleared(true)
                            }
                        }
                        is NetworkResult.Error -> {
                            _error.value = if (r.code == 409 || r.apiCode == "run_in_progress") {
                                "该 Bot 正在回答中，请先停止后再清空聊天记录"
                            } else {
                                friendlyError(r)
                            }
                        }
                    }
                } else {
                    when (val r = sessionRepository.deleteSession(id)) {
                        is NetworkResult.Success -> {
                            closeRoomStream()
                            sessionWatchJob?.cancel()
                            onCleared(true)
                        }
                        is NetworkResult.Error -> _error.value = friendlyError(r)
                    }
                }
            } finally {
                _deletingSession.value = false
            }
        }
    }

    // ── 快捷输入（Quick Prompts）──────────────────────────────────────

    private fun currentQuickPromptScope(): Pair<String, String>? {
        val directId = _directAgentId.value
        if (!directId.isNullOrBlank()) return "agent" to directId
        val sid = sessionId
        if (!sid.isNullOrBlank()) return "session" to sid
        return null
    }

    fun loadQuickPrompts() {
        val (scopeType, scopeId) = currentQuickPromptScope() ?: return
        viewModelScope.launch {
            when (val r = quickPromptRepository.list(scopeType, scopeId)) {
                is NetworkResult.Success -> {
                    _quickPromptsSupported.value = true
                    _quickPrompts.value = r.data
                    _quickPromptError.value = null
                }
                is NetworkResult.Error -> {
                    if (r.code == 404) {
                        _quickPromptsSupported.value = false
                        _quickPrompts.value = emptyList()
                    } else {
                        _quickPromptError.value = friendlyError(r)
                    }
                }
            }
        }
    }

    fun createQuickPrompt(label: String, content: String, onSuccess: () -> Unit) {
        val (scopeType, scopeId) = currentQuickPromptScope() ?: return
        val trimmedContent = content.trim()
        if (trimmedContent.isEmpty() || _quickPromptSaving.value) return
        _quickPromptSaving.value = true
        _quickPromptError.value = null
        viewModelScope.launch {
            try {
                when (val r = quickPromptRepository.create(scopeType, scopeId, label.trim(), trimmedContent)) {
                    is NetworkResult.Success -> {
                        _quickPrompts.update { it + r.data }
                        onSuccess()
                    }
                    is NetworkResult.Error -> _quickPromptError.value = friendlyError(r)
                }
            } finally {
                _quickPromptSaving.value = false
            }
        }
    }

    fun updateQuickPrompt(id: String, label: String, content: String, onSuccess: () -> Unit) {
        val trimmedContent = content.trim()
        if (trimmedContent.isEmpty() || _quickPromptSaving.value) return
        _quickPromptSaving.value = true
        _quickPromptError.value = null
        viewModelScope.launch {
            try {
                when (val r = quickPromptRepository.update(id, label.trim(), trimmedContent)) {
                    is NetworkResult.Success -> {
                        _quickPrompts.update { list -> list.map { if (it.id == id) r.data else it } }
                        onSuccess()
                    }
                    is NetworkResult.Error -> _quickPromptError.value = friendlyError(r)
                }
            } finally {
                _quickPromptSaving.value = false
            }
        }
    }

    fun deleteQuickPrompt(id: String) {
        if (_quickPromptSaving.value) return
        _quickPromptSaving.value = true
        _quickPromptError.value = null
        viewModelScope.launch {
            try {
                when (val r = quickPromptRepository.delete(id)) {
                    is NetworkResult.Success -> _quickPrompts.update { list -> list.filterNot { it.id == id } }
                    is NetworkResult.Error -> _quickPromptError.value = friendlyError(r)
                }
            } finally {
                _quickPromptSaving.value = false
            }
        }
    }

    fun clearQuickPromptError() {
        _quickPromptError.value = null
    }

    // ── 转发结论到其他会话 ────────────────────────────────────────────

    fun loadForwardTargets() {
        _forwardError.value = null
        _forwardTargetsLoading.value = true
        viewModelScope.launch {
            try {
                val wsId = sessionWorkspaceId ?: initialWorkspaceId
                when (val r = sessionRepository.listSessions(wsId)) {
                    is NetworkResult.Success -> {
                        val currentId = sessionId
                        _forwardTargets.value = r.data
                            .filter { it.id != currentId && it.purpose != "task_config" }
                            .sortedByDescending { it.lastActiveAt }
                    }
                    is NetworkResult.Error -> _forwardError.value = friendlyError(r)
                }
            } finally {
                _forwardTargetsLoading.value = false
            }
        }
    }

    fun forwardToSession(
        target: SessionDto,
        note: String,
        conclusion: String,
        onSuccess: (SessionDto) -> Unit,
    ) {
        val prompt = buildForwardedPrompt(note, conclusion)
        if (prompt.isBlank() || _forwardSubmitting.value) return
        _forwardSubmitting.value = true
        _forwardError.value = null
        viewModelScope.launch {
            try {
                val req = CreateTurnRequest(
                    prompt = prompt,
                    mentions = emptyList(),
                    parseMentions = false,
                )
                when (val r = repository.createTurn(target.id, req)) {
                    is NetworkResult.Success -> onSuccess(target)
                    is NetworkResult.Error -> _forwardError.value = friendlyError(r)
                }
            } finally {
                _forwardSubmitting.value = false
            }
        }
    }

    fun clearForwardError() {
        _forwardError.value = null
    }

    fun clearAgentError() {
        _agentError.value = null
    }

    fun stop() {
        flushPendingTextDeltas()
        val sid = sessionId
        val rid = _runId.value
        _messages.update { list ->
            list.map { m -> if (m is ChatUiMessage.Assistant && !m.done) finalizeAssistant(m) else m }
        }
        _streaming.value = false
        _runId.value = null
        _permission.value = null
        _permissionInputError.value = null
        permissionQueue.clear()
        queuedPermissionIds.clear()
        viewModelScope.launch {
            if (sid != null) {
                repository.cancelSession(sid)
            } else if (rid != null) {
                repository.cancelRun(rid)
            }
        }
    }

    fun consumeError() {
        _error.value = null
    }

    // ── 会话概览（右上角简洁要点列表）────────────────────────────

    fun loadSessionOverview(sessionId: String? = this.sessionId, silent: Boolean = false) {
        val sid = sessionId ?: return
        if (!silent) _overviewLoading.value = true
        viewModelScope.launch {
            try {
                when (val r = repository.sessionOverview(sid)) {
                    is NetworkResult.Success -> {
                        if (this@ChatViewModel.sessionId == sid) {
                            _overviewItems.value = r.data.items
                            _overviewError.value = null
                        }
                    }
                    is NetworkResult.Error -> {
                        if (this@ChatViewModel.sessionId == sid && !silent && r.code != 404) {
                            _overviewError.value = friendlyError(r)
                        }
                    }
                }
            } finally {
                if (!silent) _overviewLoading.value = false
            }
        }
    }

    fun addOverviewItem(content: String) {
        val sid = sessionId ?: return
        val trimmed = content.trim()
        if (trimmed.isEmpty() || _overviewSaving.value) return
        _overviewSaving.value = true
        _overviewError.value = null
        viewModelScope.launch {
            try {
                when (val r = repository.addSessionOverviewItem(sid, trimmed)) {
                    is NetworkResult.Success -> {
                        if (this@ChatViewModel.sessionId == sid) {
                            _overviewItems.value = r.data.items
                        }
                    }
                    is NetworkResult.Error -> {
                        _overviewError.value = friendlyError(r)
                    }
                }
            } finally {
                _overviewSaving.value = false
            }
        }
    }

    fun updateOverviewItem(itemId: String, content: String) {
        val sid = sessionId ?: return
        val trimmed = content.trim()
        if (trimmed.isEmpty() || _overviewSaving.value) return
        _overviewSaving.value = true
        _overviewError.value = null
        viewModelScope.launch {
            try {
                when (val r = repository.updateSessionOverviewItem(sid, itemId, trimmed)) {
                    is NetworkResult.Success -> {
                        if (this@ChatViewModel.sessionId == sid) {
                            _overviewItems.value = r.data.items
                        }
                    }
                    is NetworkResult.Error -> {
                        _overviewError.value = friendlyError(r)
                    }
                }
            } finally {
                _overviewSaving.value = false
            }
        }
    }

    fun deleteOverviewItem(itemId: String) {
        val sid = sessionId ?: return
        if (_overviewSaving.value) return
        _overviewSaving.value = true
        _overviewError.value = null
        viewModelScope.launch {
            try {
                when (val r = repository.deleteSessionOverviewItem(sid, itemId)) {
                    is NetworkResult.Success -> {
                        if (this@ChatViewModel.sessionId == sid) {
                            _overviewItems.value = r.data.items
                        }
                    }
                    is NetworkResult.Error -> {
                        _overviewError.value = friendlyError(r)
                    }
                }
            } finally {
                _overviewSaving.value = false
            }
        }
    }

    fun organizeOverview(onDispatched: () -> Unit = {}) {
        val sid = sessionId ?: return
        if (_overviewOrganizing.value || _streaming.value) return
        _overviewOrganizing.value = true
        _overviewError.value = null
        viewModelScope.launch {
            try {
                when (val r = repository.organizeSessionOverview(sid)) {
                    is NetworkResult.Success -> {
                        if (roomStreamJob?.isActive != true) {
                            openRoomStream(sid, after = roomCursor)
                        }
                        onDispatched()
                    }
                    is NetworkResult.Error -> {
                        _overviewError.value = friendlyError(r)
                    }
                }
            } finally {
                _overviewOrganizing.value = false
            }
        }
    }

    fun clearOverviewError() {
        _overviewError.value = null
    }

    override fun onCleared() {
        closeRoomStream()
        // 离开聊天页：不再算「用户正看着这个会话」
        ChatVisibility.exit(sessionId)
        super.onCleared()
    }

    private companion object {
        /** 约 0.25s 的 16 kHz 16-bit 单声道 PCM；更短的录音直接判为「未识别」。 */
        const val MIN_VOICE_BYTES = 8_000
        const val CONTEXT_RESET_MARKER = "context_reset"
        /** 高频 text_delta 批量合帧窗口（ms），平衡流式跟手度与 Compose 重组开销。 */
        const val DELTA_FLUSH_MS = 48L
        /** 首屏与向上翻页每次拉取的消息条数（与 Desktop / iOS 一致）。 */
        const val CHAT_HISTORY_PAGE_SIZE = 20
        const val BATCH_RUN_EVENTS_CHUNK = 50
    }
}
