package com.noresign.paboot.viewmodel

import android.net.Uri
import android.os.SystemClock
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.noresign.paboot.data.PendingNewSession
import com.noresign.paboot.data.repository.AsrRepository
import com.noresign.paboot.data.repository.AttachmentRepository
import com.noresign.paboot.data.repository.ChatRepository
import com.noresign.paboot.data.repository.MetaRepository
import com.noresign.paboot.data.repository.AgentRepository
import com.noresign.paboot.data.repository.SessionRepository
import com.noresign.paboot.data.repository.WorkspaceRepository
import com.noresign.paboot.ui.identity.clampPermissionMode
import com.noresign.paboot.network.daemon.dto.ModelOptionDto
import com.noresign.paboot.network.daemon.dto.AgentProfileDto
import com.noresign.paboot.network.daemon.dto.RoomCapacityDto
import com.noresign.paboot.network.daemon.dto.SessionAgentDto
import com.noresign.paboot.notify.ChatVisibility
import com.noresign.paboot.notify.RunWatchCenter
import com.noresign.paboot.util.ReconnectPolicy
import com.noresign.paboot.util.formatTokens
import com.noresign.paboot.util.friendlyError
import com.noresign.paboot.util.friendlyMessage
import com.noresign.paboot.network.daemon.ChatStreamEvent
import com.noresign.paboot.network.daemon.SessionWatchEvent
import com.noresign.paboot.network.daemon.dto.SessionEventDto
import com.noresign.paboot.network.daemon.dto.SessionRunBriefDto
import com.noresign.paboot.model.chat.AttachmentDraft
import com.noresign.paboot.model.chat.ChatUiMessage
import com.noresign.paboot.model.chat.ContentBlock
import com.noresign.paboot.model.chat.ContextUsage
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
import kotlinx.coroutines.flow.Flow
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
import kotlin.random.Random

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

    private val _runId = MutableStateFlow<String?>(null)
    val runId = _runId.asStateFlow()

    private val _sessionTitle = MutableStateFlow<String?>(null)
    val sessionTitle = _sessionTitle.asStateFlow()

    private val _sessionRuntime = MutableStateFlow<String?>(null)
    val sessionRuntime = _sessionRuntime.asStateFlow()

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

    private val _sessionPermissionMode = MutableStateFlow("ask")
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
    private var streamJob: Job? = null

    /** 会话级提示流（别的端开始的 run / 标题变化）；与 run 流相互独立。 */
    private var sessionWatchJob: Job? = null
    /** 上次从服务端拿到的 recency，用来发现「离线期间跑完的 run」。 */
    private var lastActiveAt: Long? = null
    /** 已在聊天里渲染过的 run id（外部 run 去重用）。 */
    private var knownRunIds: Set<String> = emptySet()

    /** 已收到的最大 `seq`，重连时作为 `?after=` 游标（-1 = 本轮还没收到任何帧）。 */
    private var lastSeq = -1L

    /** 流的代数：`cancel()` 存在取消不掉的窗口，靠它让旧循环彻底失效。 */
    private var streamGen = 0

    /** 用户主动停止 / 切会话 / 发新消息时置位，让在途的重连循环退出。 */
    private var giveUp = false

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
        // 切会话时先掐掉在途的流，否则旧 run 的帧会灌进新会话。
        cancelStream()
        // 上下文占用属于上一个会话，必须先清；打开会话时由历史重建填回。
        _contextUsage.value = null
        // 待办列表同理：先在本地归约完最后一次 TodoWrite，再一次性写回，
        // 避免重建多个 run 时中间态在 UI 上闪现。
        _todos.value = emptyList()
        // 模型与目录同理：打开会话后从详情填回。
        _sessionModel.value = null
        _sessionModelParameters.value = emptyMap()
        _sessionPermissionMode.value = "ask"
        _sessionMemoryMode.value = "normal"
        _models.value = emptyList()
        _modelsError.value = null
        modelsRuntime = null
        sessionWatchJob?.cancel()
        sessionWatchJob = null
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
                _sessionPermissionMode.value = initialPermissionMode ?: "ask"
            }
            return
        }
        viewModelScope.launch {
            _historyLoading.value = true
            try {
                when (val r = repository.sessionDetail(sessionId)) {
                    is NetworkResult.Success -> {
                        val session = r.data.session
                        _sessionTitle.value = session.title
                        _sessionRuntime.value = session.runtime
                        _sessionPermissionMode.value = clampPermissionMode(
                            session.permissionMode,
                            _bypassAllowed.value,
                        )
                        _sessionMemoryMode.value = session.memoryMode ?: "normal"
                        _sessionModel.value = session.model
                        _sessionModelParameters.value = session.modelParameters ?: emptyMap()
                        lastActiveAt = session.lastActiveAt
                        knownRunIds = r.data.runs.map { it.id }.toSet()
                        // runningRunId 来自另一个 module，无法直接智能转换，先取到局部变量
                        val runningRunId = session.runningRunId
                        _messages.value = reconstructHistory(r.data.runs, runningRunId, r.data.messages)
                        if (session.running && runningRunId != null) {
                            attach(runningRunId)
                        }
                        startSessionWatch(sessionId)
                        loadSessionAgents(sessionId)
                    }
                    is NetworkResult.Error -> _error.value = friendlyError(r)
                }
            } finally {
                // 出错也要复位，否则指示器会一直转。
                _historyLoading.value = false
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
                // 自己正在跑的 run 以 run 流为准，提示流不重复渲染。
                if (_streaming.value) return
                val stale = lastActiveAt == null || event.session.lastActiveAt > (lastActiveAt ?: 0)
                if (event.session.runningRunId != null || stale) {
                    syncSessionFromDaemon(sid)
                }
            }
            is SessionEventDto.SessionUpdated -> {
                if (event.sessionId == sid) event.title?.let { _sessionTitle.value = it }
            }
            is SessionEventDto.RunStarted -> appendExternalRun(sid, event.sessionId, event.run)
            is SessionEventDto.RunFinished -> appendExternalRun(sid, event.sessionId, event.run)
            // 内阁会议在移动端没有页面；类型同步即可。
            is SessionEventDto.PanelUpdated -> Unit
            is SessionEventDto.MembersChanged -> Unit
        }
    }

    /** 别的端发起的 run：补上用户气泡后 attach 到它的流（已结束也会全量回放）。 */
    private fun appendExternalRun(sid: String, eventSessionId: String, run: SessionRunBriefDto) {
        if (eventSessionId != sid || _streaming.value) return
        // 历史正在加载：消息马上会被重建覆盖，此时按提示补气泡只是猜测；而这期间
        // knownRunIds 还是空的，正好会让「已知的 run」看起来像未知的。
        if (_historyLoading.value) return
        // knownRunIds 在拉详情后会按 runs 重建，重进会话的历史也由此去重。
        if (run.id in knownRunIds) return
        knownRunIds = knownRunIds + run.id
        _messages.update {
            it + ChatUiMessage.User(run.prompt, run.startedAt, run.attachmentIds) +
                ChatUiMessage.Assistant()
        }
        attach(run.id)
    }

    /** 重连后补偿：离线期间可能有 run 跑完，重新拉详情并重建历史。 */
    private fun syncSessionFromDaemon(sid: String) {
        viewModelScope.launch {
            if (sessionId != sid || _streaming.value) return@launch
            when (val r = repository.sessionDetail(sid)) {
                is NetworkResult.Success -> {
                    if (sessionId != sid || _streaming.value) return@launch
                    val session = r.data.session
                    _sessionTitle.value = session.title
                    _sessionPermissionMode.value = clampPermissionMode(
                        session.permissionMode,
                        _bypassAllowed.value,
                    )
                    _sessionMemoryMode.value = session.memoryMode ?: "normal"
                    _sessionModel.value = session.model
                    _sessionModelParameters.value = session.modelParameters ?: emptyMap()
                    lastActiveAt = session.lastActiveAt
                    knownRunIds = r.data.runs.map { it.id }.toSet()
                    val runningRunId = session.runningRunId
                    _messages.value = reconstructHistory(r.data.runs, runningRunId, r.data.messages)
                    if (session.running && runningRunId != null) {
                        attach(runningRunId)
                    }
                }
                is NetworkResult.Error -> Unit
            }
        }
    }

    /**
     * 用「run + 逐 run 回放 events」重建完整历史（含工具卡 / 用量），
     * 而不是只看聚合后的 messages。正在运行的 run 留空、交给 attach() 续流。
     */
    private suspend fun reconstructHistory(
        runs: List<RunDto>,
        runningRunId: String?,
        messages: List<MessageDto>,
    ): List<ChatUiMessage> {
        val list = mutableListOf<ChatUiMessage>()
        var latestTodos = emptyList<TodoItem>()
        // 群聊：同一个 turn 的多个 run 共用一条用户消息，只有第一个 run 负责画它。
        val seenTurns = mutableSetOf<String>()
        for (run in runs) {
            val turnId = run.turnId
            if (turnId == null || seenTurns.add(turnId)) {
                list += ChatUiMessage.User(run.prompt, run.startedAt, run.attachmentIds)
            }
            // 群聊的发言人归属挂在 run 上：重建历史时把它带到气泡上，
            // 名字由会话成员表在渲染层解析。
            val speaker = run.agentId
            if (run.id == runningRunId) {
                // 运行中：attach() 会追加并续流
                list += ChatUiMessage.Assistant(agentId = speaker)
            } else {
                when (val ev = repository.runEvents(run.id)) {
                    is NetworkResult.Success ->
                        list += buildAssistantFromEvents(ev.data.events) { latestTodos = it }
                            .copy(agentId = speaker)
                    is NetworkResult.Error ->
                        list += ChatUiMessage.Assistant(done = true, agentId = speaker)
                }
            }
        }
        // 兜底：没有任何 run（历史遗留数据）时，退回聚合 messages
        if (list.isEmpty() && messages.isNotEmpty()) {
            list += messages.map { m ->
                if (m.role == "user") ChatUiMessage.User(m.content, m.createdAt)
                else ChatUiMessage.Assistant(
                    blocks = listOf(ContentBlock.Text(m.content)),
                    done = true,
                    agentId = m.agentId,
                )
            }
        }
        // 只在整段历史归约完成后写一次，避免跨 run 的中间态闪现。
        _todos.value = latestTodos
        return list
    }

    private fun buildAssistantFromEvents(
        events: List<SseFrame>,
        onTodos: (List<TodoItem>) -> Unit = {},
    ): ChatUiMessage.Assistant {
        var a = ChatUiMessage.Assistant()
        for (frame in events) {
            val e = frame.event
            if (e is NormalizedEvent.PermissionRequest) continue // 审批请求是瞬态，不进历史
            if (e is NormalizedEvent.ToolUse && e.name == "TodoWrite") {
                onTodos(parseTodos(e.input))
                continue
            }
            // 重建这条路不经过 applyEvent，所以上下文占用要在这里也喂一次，
            // 否则打开会话时顶栏会一直空着，直到下一次模型调用。
            trackContext(e)
            a = updateAssistant(a, e)
        }
        return finalizeAssistant(a)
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

    fun send(text: String) {
        if (_attachments.value.any { it.uploading }) return
        val attachmentIds = _attachments.value.mapNotNull { it.remoteId }
        val prompt = text.trim().ifEmpty {
            if (attachmentIds.isNotEmpty()) "请查看这些图片。" else ""
        }
        if (prompt.isEmpty() || _streaming.value) return
        if (sessionId == null && _sessionTitle.value == null) {
            _sessionTitle.value = prompt.take(60)
        }
        _messages.update {
            it + ChatUiMessage.User(prompt, System.currentTimeMillis(), attachmentIds) +
                ChatUiMessage.Assistant()
        }
        _error.value = null
        // 一次性新会话选项在下面清零；重发要用同样的 body，先捕获到局部量。
        val sessionIdAtSend = sessionId
        val runtime = initialRuntime
        val workspaceId = initialWorkspaceId
        val permissionMode = initialPermissionMode
        val model = if (sessionIdAtSend == null) _sessionModel.value else null
        val modelParameters = if (sessionIdAtSend == null) _sessionModelParameters.value.ifEmpty { null } else null
        // 同一次发送（含重发）共用一个 commandId，让「请求刚发出就断、run id 都没拿到」
        // 能按同一 id 重发，daemon 重连到已起的 run，而不是起第二个。
        val commandId = UUID.randomUUID().toString()
        val chatFlow: () -> Flow<ChatStreamEvent> = {
            repository.chatStream(
                sessionId = sessionIdAtSend,
                prompt = prompt,
                runtime = runtime,
                workspaceId = workspaceId,
                permissionMode = permissionMode,
                model = model,
                modelParameters = modelParameters,
                attachmentIds = attachmentIds.ifEmpty { null },
                commandId = commandId,
            )
        }
        // 新 run：seq 空间是新的，runId 要等首帧 status 才知道
        startStream(
            initialFlow = chatFlow(),
            runId = null,
            initialAfter = null,
            resendChat = chatFlow,
        )
        _attachments.value = emptyList()
        initialRuntime = null
        initialWorkspaceId = null
        initialPermissionMode = null
    }

    private fun attach(runId: String) {
        if (_streaming.value) return
        _messages.update { list ->
            val last = list.lastOrNull()
            if (last is ChatUiMessage.Assistant && !last.done) list else list + ChatUiMessage.Assistant()
        }
        // 全量回放该 run 的事件（历史重建时运行中的 run 是留空的）
        startStream(
            initialFlow = repository.runStream(runId, after = null),
            runId = runId,
            initialAfter = null,
        )
    }

    /**
     * 跑一条流，并在断线时自动续接。
     *
     * daemon 侧 run 与连接解耦（断开不杀进程），事件按 `(run_id, seq)` 落库，所以「流断了」
     * 几乎总能靠 `GET /api/runs/:id/stream?after=<lastSeq>` 续上：回放缺口后继续直播，
     * 不重建消息列表，也就不会闪烁或重复。
     *
     * @param initialFlow 首轮用的流：新会话是 `/api/chat`，重连已有 run 是 `/api/runs/:id/stream`
     * @param runId 已知的 run id；新会话传 null（首帧 `status` 才会带出来）
     * @param initialAfter 首轮的 `?after=` 游标
     * @param resendChat 连 run id 都没拿到时按同一 `commandId` 重发的流工厂；只有新会话「发送」提供
     */
    private fun startStream(
        initialFlow: Flow<ChatStreamEvent>,
        runId: String?,
        initialAfter: Long?,
        resendChat: (() -> Flow<ChatStreamEvent>)? = null,
    ) {
        streamJob?.cancel()
        val gen = ++streamGen
        _streaming.value = true
        _reconnecting.value = false
        giveUp = false
        lastSeq = -1L

        streamJob = viewModelScope.launch {
            var currentRunId = runId
            var after = initialAfter
            var flow = initialFlow
            var attempt = 0
            var unreachableSince: Long? = null

            while (isActive && !giveUp && gen == streamGen) {
                var terminal = false
                var failure: ChatStreamEvent.Failed? = null
                var frames = 0
                val startedAt = SystemClock.elapsedRealtime()

                flow.collect { evt ->
                    when (evt) {
                        is ChatStreamEvent.Frame -> {
                            frames++
                            // 收到帧说明链路已恢复，横幅撤掉（重连成功但没终局事件时靠这里收尾）
                            if (_reconnecting.value) _reconnecting.value = false
                            if (evt.frame.seq > lastSeq) lastSeq = evt.frame.seq
                            handleFrame(evt)
                            if (isTerminal(evt.frame.event)) terminal = true
                        }
                        is ChatStreamEvent.Failed -> failure = evt
                        is ChatStreamEvent.Closed -> Unit
                    }
                }
                if (!isActive || giveUp || gen != streamGen) return@launch
                // 健康判定只看流本身活了多久，不含下面探测的耗时（探测要等连接超时，会误判）
                val streamMs = SystemClock.elapsedRealtime() - startedAt

                // 新会话的 run id 来自首帧 status；首轮就失败时会拿不到。
                // 已终局就不必探测了 —— 少一次无谓的请求。
                val resumable = currentRunId ?: _runId.value
                val probed = if (terminal || resumable == null) null else repository.isRunActive(resumable)
                val now = SystemClock.elapsedRealtime()
                if (probed == null) {
                    if (unreachableSince == null) unreachableSince = now
                } else {
                    unreachableSince = null
                }

                // 连 run id 都没拿到（请求刚发出就断了）。有 commandId 就能按同一 id 重发，
                // daemon 会重连到已起的 run（或起一个，若首个请求根本没到）；否则无从续接，
                // 只能让用户重发。退避预算用完或错误不值得重试（如 400）才放弃。
                val unreachableMs = unreachableSince?.let { now - it } ?: 0L
                val decision = when {
                    !terminal && resumable == null && resendChat != null &&
                        !ReconnectPolicy.isNonRetryable(failure?.httpCode) &&
                        unreachableMs < ReconnectPolicy.UNREACHABLE_BUDGET_MS ->
                        ReconnectPolicy.Decision.Retry(ReconnectPolicy.backoffMs(attempt, Random.nextDouble()))
                    !terminal && resumable == null -> ReconnectPolicy.Decision.GiveUp
                    else -> ReconnectPolicy.decide(
                        terminal = terminal,
                        httpCode = failure?.httpCode,
                        runActive = probed,
                        unreachableMs = unreachableMs,
                        attempt = attempt,
                        jitter = Random.nextDouble(),
                    )
                }

                when (decision) {
                    ReconnectPolicy.Decision.Finished -> {
                        finish()
                        return@launch
                    }
                    ReconnectPolicy.Decision.Settled -> {
                        // run 已经从 daemon 消失（结束 / 重启 / 被看门狗取消）。
                        // 通常尾部事件在这一轮 connect 时就回放完了；但如果这一轮压根没连上
                        // （failure != null），缺的尾部得用一次性回放补上，否则消息会截断。
                        if (failure != null && resumable != null) {
                            val r = repository.runEvents(resumable, if (lastSeq >= 0) lastSeq else null)
                            if (r is NetworkResult.Success) {
                                r.data.events.forEach { handleFrame(ChatStreamEvent.Frame(it)) }
                            }
                        }
                        finish()
                        return@launch
                    }
                    ReconnectPolicy.Decision.GiveUp -> {
                        // 走同一张文案表：daemon 的错误码在这里才第一次变成人能看懂的话
                        // （例如 runtime_unavailable → 「该 Agent 未安装…」）。
                        _error.value = failure
                            ?.let { friendlyMessage(it.apiCode, it.httpCode, it.message) }
                            ?: if (resumable == null) "请求未送达，请重新发送" else "连接已断开"
                        finish(clearPermissions = false, markDone = false)
                        return@launch
                    }
                    is ReconnectPolicy.Decision.Retry -> {
                        // 这一轮收到过帧、或流活过了健康阈值，就认为退避该归零；
                        // 反之（连上就被掐断）才加长退避
                        attempt = if (frames > 0 || streamMs > ReconnectPolicy.HEALTHY_ATTEMPT_MS) {
                            0
                        } else {
                            attempt + 1
                        }
                        _reconnecting.value = true
                        delay(decision.delayMs)
                        after = if (lastSeq >= 0) lastSeq else initialAfter
                        flow = if (resumable != null) {
                            currentRunId = resumable
                            repository.runStream(resumable, after)
                        } else {
                            // resumable == null 时按同一 commandId 重发（见上面的判定）
                            resendChat!!()
                        }
                    }
                }
            }
        }
    }

    /** 掐断在途的流（含在途的重连循环），不碰 run 本身。 */
    private fun cancelStream() {
        giveUp = true
        streamGen++
        streamJob?.cancel()
        streamJob = null
        _reconnecting.value = false
        _streaming.value = false
    }

    private fun handleFrame(evt: ChatStreamEvent.Frame) {
        val frame = evt.frame
        _runId.value = frame.runId
        // 这是本端自己发起的 run，先记下来：run_finished 的会话事件可能在 done 之后才到，
        // 那时 knownRunIds 只含「拉详情时见过的 run」，会被当成别的端的 run，从而重复追加
        // 一条用户气泡并全量回放一次。
        if (frame.runId.isNotBlank() && frame.runId !in knownRunIds) {
            knownRunIds = knownRunIds + frame.runId
        }
        val e = frame.event
        if (e is NormalizedEvent.Status) e.runtime?.let { _sessionRuntime.value = it }
        if (e is NormalizedEvent.Status && e.sessionId != null && sessionId == null) {
            sessionId = e.sessionId
            ChatVisibility.enter(sessionId)
            sessionId?.let { RunWatchCenter.clearFor(it) }
            // 新会话是在这里才拿到 id 的，没走过「打开已有会话」那条路径；
            // 不补上会话提示流，首轮生成的标题只会改动列表，页面标题要重进才同步。
            sessionId?.let { startSessionWatch(it) }
        }
        // 登记后台监听：离开会话页（或锁屏后进程被回收）时，审批 / 完成仍能弹通知。
        // 同一 run 重复登记只更新标题，daemon 允许同一 run 有多个订阅者。
        // 终局帧不登记：run 即将收口，登记等于立刻又发起一条注定落空的连接。
        val terminal = isTerminal(e)
        if (!terminal) {
            sessionId?.let { RunWatchCenter.watch(frame.runId, it, _sessionTitle.value) }
        }
        when (e) {
            is NormalizedEvent.PermissionRequest -> enqueuePermission(e)
            else -> applyEvent(e)
        }
        if (terminal) {
            // 非终态 error 是"过程中的告警"（如 Codex 偶尔的模型列表刷新失败），运行最终
            // 成功时不该在一条好回答上留一条红字；失败时那条 error 事件本身就是结论。
            if (e is NormalizedEvent.Status && e.label == "succeeded") clearLastAssistantError()
            finish()
        }
    }

    private fun clearLastAssistantError() {
        _messages.update { list ->
            val last = list.lastIndex
            if (last < 0) return@update list
            list.mapIndexed { i, m ->
                if (i == last && m is ChatUiMessage.Assistant && m.error != null) m.copy(error = null) else m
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

    /** 打开模型选择器时调用；目录只拉一次，失败则下次重试。 */
    fun loadModels() {
        val runtime = _sessionRuntime.value ?: return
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

    /** 切换模型；新模型不支持的原参数会被丢弃（回到默认）。 */
    fun selectSessionModel(model: String?) {
        val supported = _models.value.find { it.id == model }?.parameters
        val next = _sessionModelParameters.value.filter { (key, value) ->
            supported?.find { it.id == key }?.values?.any { it.id == value } == true
        }
        updateSessionSelection(model, next)
    }

    /** 设置某个模型参数；`valueId = null` 表示回到默认。 */
    fun selectSessionParameter(parameterId: String, valueId: String?) {
        val next = _sessionModelParameters.value.toMutableMap()
        if (valueId == null) next.remove(parameterId) else next[parameterId] = valueId
        updateSessionSelection(_sessionModel.value, next)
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

    /**
     * 结束当前流。[markDone] 为 false 时保留最后一条回复的"未完成"状态——放弃重连时用，
     * 否则被中断的回复会被标成已完成，用户既看不出区别也无法再续。
     */
    private fun finish(clearPermissions: Boolean = true, markDone: Boolean = true) {
        _streaming.value = false
        _reconnecting.value = false
        _runId.value = null
        if (clearPermissions) {
            _permission.value = null
            _permissionInputError.value = null
            permissionQueue.clear()
            queuedPermissionIds.clear()
        }
        _messages.update { list ->
            val lastIndex = list.lastIndex
            list.mapIndexed { i, m ->
                when {
                    i != lastIndex || m !is ChatUiMessage.Assistant -> m
                    markDone -> finalizeAssistant(m)
                    else -> {
                        // 流已经结束，卡片不能继续转（即使保留可续接的未完成状态）。
                        val blocks = endThinking(m.blocks)
                        if (blocks === m.blocks) m else m.copy(blocks = blocks)
                    }
                }
            }
        }
    }

    private fun applyEvent(e: NormalizedEvent) {
        if (e is NormalizedEvent.ToolUse && e.name == "TodoWrite") {
            _todos.value = parseTodos(e.input)
            return
        }
        trackContext(e)
        _messages.update { list ->
            val idx = list.indexOfLast { it is ChatUiMessage.Assistant }
            if (idx < 0) {
                list + ChatUiMessage.Assistant()
            } else {
                val mutable = list.toMutableList()
                mutable[idx] = updateAssistant(mutable[idx] as ChatUiMessage.Assistant, e)
                mutable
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
        is NormalizedEvent.ToolUse -> a.copy(
            blocks = endThinking(a.blocks) +
                ContentBlock.ToolUse(id = e.id, name = e.name, input = e.input, running = true),
        )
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
            val id = sessionId?.let { repository.sessionDetail(it) }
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
     * 只清 paboot 侧的 thread / transcript 绑定。runtime 自己存的记忆（例如
     * Claude 的项目记忆）清不掉 —— 下次发言是新的 provider 会话，但项目记忆仍会被它加载。
     */
    fun resetAgentContext(agentId: String) {
        val id = sessionId ?: return
        viewModelScope.launch {
            when (val r = agentRepository.resetContext(id, agentId)) {
                is NetworkResult.Success -> loadSessionAgents(id)
                is NetworkResult.Error -> _agentError.value = when (r.apiCode) {
                    "run_in_progress" -> "该助手正在回答，等它结束后再清空上下文"
                    else -> r.message
                }
            }
        }
    }

    fun clearAgentError() {
        _agentError.value = null
    }

    fun stop() {
        // 先取 runId：cancelStream() 会把 _runId 清掉
        val rid = _runId.value
        cancelStream()
        finish()
        if (rid != null) {
            viewModelScope.launch { repository.cancelRun(rid) }
        }
    }

    fun consumeError() {
        _error.value = null
    }

    override fun onCleared() {
        // 离开聊天页：不再算「用户正看着这个会话」
        ChatVisibility.exit(sessionId)
        super.onCleared()
    }

    private companion object {
        /** 约 0.25s 的 16 kHz 16-bit 单声道 PCM；更短的录音直接判为「未识别」。 */
        const val MIN_VOICE_BYTES = 8_000
    }
}
