package com.noresign.paboot.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.noresign.paboot.data.PendingNewSession
import com.noresign.paboot.data.repository.AgentRepository
import com.noresign.paboot.data.repository.AsrRepository
import com.noresign.paboot.data.repository.AttachmentRepository
import com.noresign.paboot.data.repository.ChatRepository
import com.noresign.paboot.data.repository.MetaRepository
import com.noresign.paboot.data.repository.QuickPromptRepository
import com.noresign.paboot.data.repository.SessionRepository
import com.noresign.paboot.data.repository.WorkspaceRepository
import com.noresign.paboot.model.chat.ChatHistoryReconstructor
import com.noresign.paboot.model.chat.ChatMessageReducer
import com.noresign.paboot.model.chat.ChatUiMessage
import com.noresign.paboot.model.chat.ContextUsage
import com.noresign.paboot.model.chat.HistoryPrependEvent
import com.noresign.paboot.network.daemon.ChatStreamEvent
import com.noresign.paboot.network.daemon.SessionWatchEvent
import com.noresign.paboot.network.daemon.dto.CreateSessionRequest
import com.noresign.paboot.network.daemon.dto.CreateTurnRequest
import com.noresign.paboot.network.daemon.dto.MessageDto
import com.noresign.paboot.network.daemon.dto.NormalizedEvent
import com.noresign.paboot.network.daemon.dto.RunDto
import com.noresign.paboot.network.daemon.dto.SessionEventDto
import com.noresign.paboot.network.daemon.dto.SseFrame
import com.noresign.paboot.network.http.NetworkResult
import com.noresign.paboot.notify.ChatVisibility
import com.noresign.paboot.notify.RunWatchCenter
import com.noresign.paboot.util.friendlyError
import com.noresign.paboot.viewmodel.chat.ChatMediaController
import com.noresign.paboot.viewmodel.chat.ForwardSessionController
import com.noresign.paboot.viewmodel.chat.PermissionQueueController
import com.noresign.paboot.viewmodel.chat.QuickPromptController
import com.noresign.paboot.viewmodel.chat.RoomAgentsController
import com.noresign.paboot.viewmodel.chat.SessionConfigController
import com.noresign.paboot.viewmodel.chat.SessionOverviewController
import java.util.UUID
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject

class ChatViewModel(
    private val repository: ChatRepository = ChatRepository(),
    agentRepository: AgentRepository = AgentRepository(),
    private val sessionRepository: SessionRepository = SessionRepository(),
    quickPromptRepository: QuickPromptRepository = QuickPromptRepository(),
    metaRepository: MetaRepository = MetaRepository(),
    workspaceRepository: WorkspaceRepository = WorkspaceRepository(),
    attachmentRepository: AttachmentRepository = AttachmentRepository(),
    asrRepository: AsrRepository = AsrRepository(),
) : ViewModel() {

    /** 会话主状态（顶栏元数据、流式状态、上下文占用与全局错误）。 */
    data class SessionState(
        val activeSessionId: String? = null,
        val title: String? = null,
        /** 非空表示 1:1 直连某个 Bot 的会话，界面不提供拉人 / @ 加 Bot 入口。 */
        val directAgentId: String? = null,
        val directAgentName: String? = null,
        val streaming: Boolean = false,
        /** 断线自动重连中：界面据此显示横幅（此时 [streaming] 仍为 true）。 */
        val reconnecting: Boolean = false,
        /**
         * 会话级：当前上下文窗口占用（顶栏展示）。
         * 只在切换会话时清空——重连走 `?after=` 只回放缺口，缺口里没有 context 帧。
         */
        val contextUsage: ContextUsage? = null,
        val deletingSession: Boolean = false,
        val error: String? = null,
    )

    /** 历史加载与向上翻页状态。 */
    data class HistoryState(
        /** 进入会话后重建历史期间为 true：界面据此显示加载指示，而不是空白消息区。 */
        val loading: Boolean = false,
        /** 服务端还有更早的已提交历史页可向上翻页加载。 */
        val hasMore: Boolean = false,
        /** 正在向上拉取更早的历史消息页。 */
        val loadingMore: Boolean = false,
        /** 向上翻页失败时的轻量错误文案（顶部重试入口用）。 */
        val loadMoreError: String? = null,
        /** 每次旧消息成功插入顶部时递增，供列表保持当前阅读锚点。 */
        val prependEvent: HistoryPrependEvent = HistoryPrependEvent(),
    )

    private val _messages = MutableStateFlow<List<ChatUiMessage>>(emptyList())
    val messages = _messages.asStateFlow()

    private val _sessionState = MutableStateFlow(SessionState())
    val sessionState = _sessionState.asStateFlow()

    private val _historyState = MutableStateFlow(HistoryState())
    val historyState = _historyState.asStateFlow()

    private var nextBeforeSeq: Long? = null
    private var loadedOlderPages = false
    private var activeRunId: String? = null

    /** 内部读写沿用 `sessionId`；界面通过 [sessionState] 观察新会话何时拿到 id。 */
    private var sessionId: String?
        get() = _sessionState.value.activeSessionId
        set(value) {
            _sessionState.update { it.copy(activeSessionId = value) }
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

    // 新建会话时由 Sheet 传入的 runtime / Workspace
    private var initialRuntime: String? = null
    private var initialWorkspaceId: String? = null

    val overview = SessionOverviewController(
        scope = viewModelScope,
        repository = repository,
        currentSessionId = { sessionId },
        isStreaming = { _sessionState.value.streaming },
        ensureRoomStream = { sid ->
            if (roomStreamJob?.isActive != true) {
                openRoomStream(sid, after = roomCursor)
            }
        },
    )

    val quickPrompts = QuickPromptController(
        scope = viewModelScope,
        repository = quickPromptRepository,
        currentScope = {
            val directId = _sessionState.value.directAgentId
            val sid = sessionId
            when {
                !directId.isNullOrBlank() -> "agent" to directId
                !sid.isNullOrBlank() -> "session" to sid
                else -> null
            }
        },
    )

    val forward = ForwardSessionController(
        scope = viewModelScope,
        sessionRepository = sessionRepository,
        chatRepository = repository,
        currentSessionId = { sessionId },
        currentWorkspaceId = { sessionWorkspaceId ?: initialWorkspaceId },
    )

    val agents = RoomAgentsController(
        scope = viewModelScope,
        agentRepository = agentRepository,
        chatRepository = repository,
        workspaceRepository = workspaceRepository,
        currentSessionId = { sessionId },
        initialWorkspaceId = { initialWorkspaceId },
        onContextReset = { agentId ->
            if (_sessionState.value.directAgentId == agentId) {
                _sessionState.update { it.copy(contextUsage = null) }
                _messages.update { list ->
                    if (list.lastOrNull() is ChatUiMessage.Divider) list
                    else list + ChatUiMessage.Divider("上下文已清空")
                }
            }
        },
    )

    val config = SessionConfigController(
        scope = viewModelScope,
        sessionRepository = sessionRepository,
        chatRepository = repository,
        metaRepository = metaRepository,
        workspaceRepository = workspaceRepository,
        currentSessionId = { sessionId },
        onError = { msg -> _sessionState.update { it.copy(error = msg) } },
    )

    val permissions = PermissionQueueController(
        scope = viewModelScope,
        repository = repository,
        onError = { msg -> _sessionState.update { it.copy(error = msg) } },
    )

    val media = ChatMediaController(
        scope = viewModelScope,
        attachmentRepository = attachmentRepository,
        asrRepository = asrRepository,
    )

    fun load(sessionId: String?) {
        config.loadSecurityPolicy()
        // 切会话时先掐掉在途的流，否则旧会话的帧会灌进新会话。
        closeRoomStream()
        activeRunId = null
        config.resetForSession()
        quickPrompts.reset()
        overview.reset()
        permissions.clear()
        sessionWatchJob?.cancel()
        sessionWatchJob = null
        roomCursor = null
        turnSending = false
        sessionPurpose = null
        sessionWorkspaceId = null
        lastActiveAt = null
        knownRunIds = emptySet()
        _sessionState.update {
            it.copy(
                activeSessionId = sessionId,
                directAgentId = null,
                directAgentName = null,
                streaming = false,
                reconnecting = false,
                contextUsage = null,
            )
        }
        // 通知的抑制条件：用户此刻正看着这个会话（新会话先登记 null，拿到 id 后再更新）
        ChatVisibility.enter(sessionId)
        sessionId?.let { RunWatchCenter.clearFor(it) }
        if (sessionId == null) {
            PendingNewSession.take()?.let {
                initialRuntime = it.runtime
                initialWorkspaceId = it.workspaceId
                config.applyNewSessionDefaults(it.runtime, it.permissionMode)
            }
            agents.refreshWorkspaceAgents()
            return
        }
        viewModelScope.launch {
            _historyState.update {
                it.copy(loading = true, hasMore = false, loadingMore = false, loadMoreError = null)
            }
            nextBeforeSeq = null
            loadedOlderPages = false
            try {
                when (val r = repository.sessionDetail(sessionId, limit = CHAT_HISTORY_PAGE_SIZE)) {
                    is NetworkResult.Success -> {
                        val session = r.data.session
                        val directId = session.directAgentId
                        val directName = session.directAgentName
                        val resolvedTitle = if (directId != null && !directName.isNullOrBlank()) {
                            directName
                        } else {
                            session.title
                        }
                        _sessionState.update {
                            it.copy(
                                directAgentId = directId,
                                directAgentName = directName,
                                title = resolvedTitle,
                            )
                        }
                        config.applySessionSnapshot(session, updateRuntime = true, loadModelsIfNeeded = true)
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
                        _historyState.update { it.copy(hasMore = hasMoreFlag) }
                        nextBeforeSeq = nextSeq
                        _messages.value = rebuilt.messages
                        _sessionState.update {
                            it.copy(streaming = rebuilt.messages.any { m -> m is ChatUiMessage.Assistant && !m.done })
                        }
                        openRoomStream(sessionId, after = roomCursor)
                        startSessionWatch(sessionId)
                        agents.loadSessionAgents(sessionId)
                        overview.load(sessionId, silent = true)
                        quickPrompts.load()
                        session.workspaceId?.let { agents.loadWorkspaceAgents(it) } ?: agents.refreshWorkspaceAgents()
                    }
                    is NetworkResult.Error -> _sessionState.update { it.copy(error = friendlyError(r)) }
                }
            } finally {
                // 出错也要复位，否则指示器会一直转。
                _historyState.update { it.copy(loading = false) }
            }
        }
    }

    /** 向上翻页加载更早一页历史消息，并保持当前阅读位置不跳底。 */
    fun loadMoreHistory() {
        val sid = sessionId ?: return
        val cursor = nextBeforeSeq ?: return
        val h = _historyState.value
        if (!h.hasMore || h.loadingMore || h.loading) return
        _historyState.update { it.copy(loadingMore = true, loadMoreError = null) }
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
                        val prepended = ChatHistoryReconstructor.prependOlderPage(
                            currentMessages = _messages.value,
                            olderPage = rebuilt.messages,
                        )
                        knownRunIds = knownRunIds + r.data.runs.map { it.id }
                        nextBeforeSeq = nextCursor
                        loadedOlderPages = true
                        _historyState.update { prev ->
                            prev.copy(
                                hasMore = nextHasMore,
                                prependEvent = if (prepended.changed && prepended.addedCount > 0) {
                                    HistoryPrependEvent(
                                        nonce = prev.prependEvent.nonce + 1L,
                                        addedCount = prepended.addedCount,
                                    )
                                } else {
                                    prev.prependEvent
                                },
                            )
                        }
                        if (prepended.changed) {
                            _messages.value = prepended.messages
                        }
                    }
                    is NetworkResult.Error -> {
                        if (sessionId == sid && nextBeforeSeq == cursor) {
                            _historyState.update { it.copy(loadMoreError = friendlyError(r)) }
                        }
                    }
                }
            } finally {
                if (sessionId == sid) {
                    _historyState.update { it.copy(loadingMore = false) }
                }
            }
        }
    }

    /**
     * 订阅会话级提示流：别的端开始的 run、标题变化。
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
                event.session.title?.let { title -> _sessionState.update { it.copy(title = title) } }
                // 房间流已经在直播真相，不重复重建。
                if (roomStreamJob?.isActive == true || _sessionState.value.streaming) return
                val stale = lastActiveAt == null || event.session.lastActiveAt > (lastActiveAt ?: 0)
                if (event.session.runningRunId != null || stale) {
                    syncSessionFromDaemon(sid)
                }
            }
            is SessionEventDto.SessionUpdated -> {
                if (event.sessionId == sid) {
                    event.title?.let { title -> _sessionState.update { it.copy(title = title) } }
                }
            }
            is SessionEventDto.RunStarted -> {
                if (event.sessionId != sid || _historyState.value.loading) return
                if (
                    sessionPurpose != "cabinet" &&
                    event.run.taskSource != "panel" &&
                    event.run.taskSource != "summon"
                ) {
                    _messages.update { ChatMessageReducer.reconcileRunStartedUser(it, event.run) }
                }
                if (roomStreamJob?.isActive != true) {
                    openRoomStream(sid, after = roomCursor)
                }
            }
            is SessionEventDto.RunFinished -> {
                if (event.sessionId != sid || _historyState.value.loading) return
                if (roomStreamJob?.isActive != true) {
                    syncSessionFromDaemon(sid)
                }
            }
            // 内阁会议在移动端没有页面；类型同步即可。
            is SessionEventDto.PanelUpdated -> Unit
            is SessionEventDto.MembersChanged -> {
                if (event.sessionId == sid) agents.loadSessionAgents(sid)
            }
            is SessionEventDto.OverviewUpdated -> {
                if (event.sessionId == sid) overview.applyRemoteItems(event.items)
            }
        }
    }

    /** 重连后补偿：离线期间可能有 run 跑完，重新拉详情并重建历史。 */
    private fun syncSessionFromDaemon(sid: String) {
        viewModelScope.launch {
            if (sessionId != sid || roomStreamJob?.isActive == true || _sessionState.value.streaming) return@launch
            when (val r = repository.sessionDetail(sid, limit = CHAT_HISTORY_PAGE_SIZE)) {
                is NetworkResult.Success -> {
                    if (sessionId != sid || roomStreamJob?.isActive == true || _sessionState.value.streaming) {
                        return@launch
                    }
                    val session = r.data.session
                    val directId = session.directAgentId
                    val directName = session.directAgentName
                    val resolvedTitle = if (directId != null && !directName.isNullOrBlank()) {
                        directName
                    } else {
                        session.title
                    }
                    _sessionState.update {
                        it.copy(
                            directAgentId = directId,
                            directAgentName = directName,
                            title = resolvedTitle,
                        )
                    }
                    config.applySessionSnapshot(session, updateRuntime = false, loadModelsIfNeeded = false)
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
                        ChatHistoryReconstructor.mergeTailPageMessages(_messages.value, rebuilt.messages)
                    } else {
                        null
                    }
                    if (merged != null) {
                        _messages.value = merged
                    } else {
                        nextBeforeSeq = nextSeq
                        loadedOlderPages = false
                        _historyState.update {
                            it.copy(hasMore = hasMoreFlag, loadingMore = false, loadMoreError = null)
                        }
                        _messages.value = rebuilt.messages
                    }
                    _sessionState.update {
                        it.copy(streaming = _messages.value.any { m -> m is ChatUiMessage.Assistant && !m.done })
                    }
                    openRoomStream(sid, after = roomCursor)
                }
                is NetworkResult.Error -> Unit
            }
        }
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

    private suspend fun reconstructHistory(
        inputRuns: List<RunDto>,
        rawMessages: List<MessageDto>,
        suppressSyntheticTurnUsers: Boolean = false,
        updateSessionMeta: Boolean = true,
    ): ChatHistoryReconstructor.RebuiltHistory {
        val eventsByRunId = fetchRunEventsMap(inputRuns)
        val rebuilt = ChatHistoryReconstructor.reconstruct(
            inputRuns = inputRuns,
            rawMessages = rawMessages,
            eventsByRunId = eventsByRunId,
            suppressSyntheticTurnUsers = suppressSyntheticTurnUsers,
        )
        if (updateSessionMeta) {
            rebuilt.latestContextUsage?.let { usage ->
                _sessionState.update { it.copy(contextUsage = usage) }
            }
        }
        return rebuilt
    }

    fun send(text: String, mentions: List<String> = emptyList()) {
        if (media.hasUploadingAttachments() || turnSending) return
        val attachmentIds = media.uploadedAttachmentIds()
        val prompt = text.trim().ifEmpty {
            if (attachmentIds.isNotEmpty()) "请查看这些图片。" else ""
        }
        if (prompt.isEmpty()) return
        val resolvedMentions = if (_sessionState.value.directAgentId != null) {
            // 1:1 Bot 会话禁止 @ 拉其他人，避免正文里的 @ 触发 daemon 409。
            emptyList()
        } else {
            mentions.ifEmpty {
                ChatMessageReducer.extractMentionedAgentIds(prompt, agents.mentionCandidates())
            }
        }
        if (sessionId == null && _sessionState.value.title == null) {
            _sessionState.update { it.copy(title = prompt.take(60)) }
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
        _sessionState.update { it.copy(error = null, streaming = true) }
        turnSending = true

        val sessionIdAtSend = sessionId
        val runtime = initialRuntime
        val workspaceId = initialWorkspaceId
        val permissionMode = config.consumePendingPermissionMode()
        val cfg = config.state.value
        val model = if (sessionIdAtSend == null) cfg.model else null
        val modelParameters = if (sessionIdAtSend == null) cfg.modelParameters.ifEmpty { null } else null
        media.clearAttachments()
        initialRuntime = null
        initialWorkspaceId = null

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
                            _sessionState.update {
                                it.copy(error = friendlyError(created), streaming = hasActiveAssistant())
                            }
                            return@launch
                        }
                        is NetworkResult.Success -> {
                            val session = created.data.session
                            targetSessionId = session.id
                            _sessionState.update {
                                it.copy(
                                    activeSessionId = session.id,
                                    title = session.title ?: it.title,
                                )
                            }
                            config.applySessionSnapshot(session, updateRuntime = true, loadModelsIfNeeded = false)
                            sessionPurpose = session.purpose
                            ChatVisibility.enter(session.id)
                            RunWatchCenter.clearFor(session.id)
                            startSessionWatch(session.id)
                            agents.loadSessionAgents(session.id)
                            overview.load(session.id, silent = true)

                            val firstTurn = created.data.turn
                            if (firstTurn != null) {
                                _messages.update {
                                    ChatMessageReducer.stampTurnOnUserBubble(it, commandId, firstTurn.turnId)
                                }
                                ChatMessageReducer.describeDropped(firstTurn.dropped)?.let { msg ->
                                    _sessionState.update { it.copy(error = msg) }
                                }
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
                        _messages.update {
                            ChatMessageReducer.stampTurnOnUserBubble(it, commandId, sent.data.turnId)
                        }
                        ChatMessageReducer.describeDropped(sent.data.dropped)?.let { msg ->
                            _sessionState.update { it.copy(error = msg) }
                        }
                    }
                    is NetworkResult.Error -> {
                        _sessionState.update {
                            it.copy(error = friendlyError(sent), streaming = hasActiveAssistant())
                        }
                    }
                }
            } finally {
                turnSending = false
            }
        }
    }

    private fun hasActiveAssistant(): Boolean =
        _messages.value.any { it is ChatUiMessage.Assistant && !it.done }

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
                            if (_sessionState.value.reconnecting) {
                                _sessionState.update { it.copy(reconnecting = false) }
                            }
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
                if (_sessionState.value.streaming) {
                    _sessionState.update { it.copy(reconnecting = true) }
                }
                delay(minOf(10_000L, 1_000L shl minOf(attempt, 4)))
                cursor = roomCursor ?: cursor
            }
            if (gen == roomStreamGen) {
                _sessionState.update { it.copy(reconnecting = false) }
            }
        }
    }

    private fun closeRoomStream() {
        roomStreamGen++
        roomStreamJob?.cancel()
        roomStreamJob = null
        deltaFlushJob?.cancel()
        deltaFlushJob = null
        pendingTextDeltas.clear()
        _sessionState.update { it.copy(reconnecting = false) }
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
            ChatMessageReducer.TextDeltaChunk(runId, entry.agentId, entry.text.toString())
        }
        pendingTextDeltas.clear()
        _messages.update { ChatMessageReducer.applyTextDeltas(it, batch) }
    }

    private fun handleRoomFrame(sid: String, frame: SseFrame) {
        val e = frame.event
        if (e is NormalizedEvent.TextDelta && frame.runId.isNotBlank()) {
            val runId = frame.runId
            if (runId !in knownRunIds) knownRunIds = knownRunIds + runId
            activeRunId = runId
            if (!_sessionState.value.streaming) _sessionState.update { it.copy(streaming = true) }
            RunWatchCenter.watch(runId, sid, _sessionState.value.title)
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
            _messages.update { ChatMessageReducer.reconcileUserMessage(it, e) }
            return
        }
        if (e is NormalizedEvent.PermissionRequest) {
            permissions.enqueue(e)
            return
        }
        if (e is NormalizedEvent.Status && e.sessionId != null && sessionId == null) {
            sessionId = e.sessionId
        }
        val runId = frame.runId
        if (runId.isBlank()) return
        if (runId !in knownRunIds) knownRunIds = knownRunIds + runId

        val terminal = ChatMessageReducer.isTerminal(e)
        if (!terminal) {
            activeRunId = runId
            if (!_sessionState.value.streaming) _sessionState.update { it.copy(streaming = true) }
            RunWatchCenter.watch(runId, sid, _sessionState.value.title)
        }
        ChatMessageReducer.extractContextUsage(e)?.let { usage ->
            _sessionState.update { it.copy(contextUsage = usage) }
        }
        _messages.update { ChatMessageReducer.applyAssistantFrame(it, frame) }
        if (terminal) {
            val stillRunning = hasActiveAssistant()
            _sessionState.update { it.copy(streaming = stillRunning) }
            if (!stillRunning) {
                activeRunId = null
            }
        }
    }

    fun answerQuestion(
        toolUseId: String,
        answerText: String,
        answers: Map<String, List<String>>,
    ) {
        val answer = answerText.trim()
        if (answer.isEmpty()) return
        val question = ChatMessageReducer.findQuestion(_messages.value, toolUseId) ?: return
        val permissionId = question.permissionId
        if (permissionId != null) {
            // 阻塞式提问（builtin / Codex）：结构化答案通过权限端点回填 tool_result，run 继续。
            if (question.answered) return
            // 答案同时写回本地 block：直播中的卡片来自事件流，事件里没有答案，
            // 不写回的话要等重进会话（从持久化事件重建）才看得到勾选。
            _messages.update { ChatMessageReducer.setQuestionAnswered(it, toolUseId, true, answers) }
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
                        _messages.update { ChatMessageReducer.setQuestionAnswered(it, toolUseId, false) }
                        _sessionState.update { it.copy(error = friendlyError(r)) }
                    }
                }
            }
            return
        }
        // Claude 等 headless runtime：答案只能作为下一条消息发出去。
        if (_sessionState.value.streaming) return
        _messages.update { ChatMessageReducer.setQuestionAnswered(it, toolUseId, true) }
        send(answer)
    }

    /**
     * 1:1 会话清空聊天记录：优先原地清空，旧版 daemon 回退删除会话。
     * 回调 `removedSession` 为 `true` 表示整个会话已被删除（应退回会话列表），
     * 为 `false` 表示已原地清空并刷新当前会话。
     */
    fun deleteCurrentSession(onCleared: (removedSession: Boolean) -> Unit) {
        val id = sessionId ?: return
        if (_sessionState.value.deletingSession) return
        _sessionState.update { it.copy(deletingSession = true) }
        viewModelScope.launch {
            try {
                val isDirect = !_sessionState.value.directAgentId.isNullOrBlank()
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
                            val msg = if (r.code == 409 || r.apiCode == "run_in_progress") {
                                "该 Bot 正在回答中，请先停止后再清空聊天记录"
                            } else {
                                friendlyError(r)
                            }
                            _sessionState.update { it.copy(error = msg) }
                        }
                    }
                } else {
                    when (val r = sessionRepository.deleteSession(id)) {
                        is NetworkResult.Success -> {
                            closeRoomStream()
                            sessionWatchJob?.cancel()
                            onCleared(true)
                        }
                        is NetworkResult.Error -> _sessionState.update { it.copy(error = friendlyError(r)) }
                    }
                }
            } finally {
                _sessionState.update { it.copy(deletingSession = false) }
            }
        }
    }

    fun stop() {
        flushPendingTextDeltas()
        val sid = sessionId
        val rid = activeRunId
        _messages.update { list ->
            list.map { m ->
                if (m is ChatUiMessage.Assistant && !m.done) ChatMessageReducer.finalizeAssistant(m) else m
            }
        }
        activeRunId = null
        _sessionState.update { it.copy(streaming = false) }
        permissions.clear()
        viewModelScope.launch {
            if (sid != null) {
                repository.cancelSession(sid)
            } else if (rid != null) {
                repository.cancelRun(rid)
            }
        }
    }

    fun consumeError() {
        _sessionState.update { it.copy(error = null) }
    }

    override fun onCleared() {
        closeRoomStream()
        // 离开聊天页：不再算「用户正看着这个会话」
        ChatVisibility.exit(sessionId)
        super.onCleared()
    }

    private companion object {
        /** 高频 text_delta 批量合帧窗口（ms），平衡流式跟手度与 Compose 重组开销。 */
        const val DELTA_FLUSH_MS = 48L
        /** 首屏与向上翻页每次拉取的消息条数（与 Desktop / iOS 一致）。 */
        const val CHAT_HISTORY_PAGE_SIZE = 20
        const val BATCH_RUN_EVENTS_CHUNK = 50
    }
}
