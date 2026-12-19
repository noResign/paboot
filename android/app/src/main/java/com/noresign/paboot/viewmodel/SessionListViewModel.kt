package com.noresign.paboot.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.noresign.paboot.data.WorkspaceSelection
import com.noresign.paboot.data.local.SettingsStore
import com.noresign.paboot.data.repository.AgentRepository
import com.noresign.paboot.data.repository.SessionRepository
import com.noresign.paboot.data.repository.WorkspaceRepository
import com.noresign.paboot.network.daemon.dto.AgentProfileDto
import com.noresign.paboot.network.daemon.dto.SessionDto
import com.noresign.paboot.network.daemon.dto.WorkspaceDto
import com.noresign.paboot.network.http.NetworkResult
import com.noresign.paboot.model.session.SessionListModel
import com.noresign.paboot.model.session.SessionSectionPrefs
import com.noresign.paboot.model.session.groupByCwd
import com.noresign.paboot.util.friendlyError
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

sealed class SessionListUiState {
    object Loading : SessionListUiState()
    data class Content(val model: SessionListModel) : SessionListUiState()
    data class Error(val message: String) : SessionListUiState()
}

class SessionListViewModel(
    private val repository: SessionRepository = SessionRepository(),
    private val workspaceRepository: WorkspaceRepository = WorkspaceRepository(),
    private val agentRepository: AgentRepository = AgentRepository(),
) : ViewModel() {

    private val _uiState = MutableStateFlow<SessionListUiState>(SessionListUiState.Loading)
    val uiState = _uiState.asStateFlow()

    /** 当前工作区可 1:1 直聊的已启用 Bot 列表（横向头像条用）。 */
    private val _workspaceBots = MutableStateFlow<List<AgentProfileDto>>(emptyList())
    val workspaceBots = _workspaceBots.asStateFlow()

    /** `agentId → 最新一条 1:1 会话`；用于展示运行态与点击直达。 */
    private val _directSessionsByAgent = MutableStateFlow<Map<String, SessionDto>>(emptyMap())
    val directSessionsByAgent = _directSessionsByAgent.asStateFlow()

    /** 正在打开/创建 1:1 会话的 Bot id，防重入点击。 */
    private val _openingBotId = MutableStateFlow<String?>(null)
    val openingBotId = _openingBotId.asStateFlow()

    /** 当前工作区的会话可选独立分组开关。 */
    private val _sectionPrefs = MutableStateFlow(loadSectionPrefs(WorkspaceSelection.current()))
    val sectionPrefs = _sectionPrefs.asStateFlow()

    /** 最近一次原始会话列表，便于 Bots 刷新后重新过滤主 1:1 会话。 */
    private var rawSessions: List<SessionDto> = emptyList()

    /** 供顶栏工作区切换器使用；列表加载失败不清空，避免菜单突然变空。 */
    private val _workspaces = MutableStateFlow<List<WorkspaceDto>>(emptyList())
    val workspaces = _workspaces.asStateFlow()

    /** Transient message (e.g. delete failure), cleared after being shown. */
    private val _message = MutableStateFlow<String?>(null)
    val message = _message.asStateFlow()

    /** 下拉刷新指示器；只由手势驱动，进页面/切回来时的自动刷新不碰它。 */
    private val _refreshing = MutableStateFlow(false)
    val refreshing = _refreshing.asStateFlow()

    private val _renameSubmitting = MutableStateFlow(false)
    val renameSubmitting = _renameSubmitting.asStateFlow()
    private val _renameError = MutableStateFlow<String?>(null)
    val renameError = _renameError.asStateFlow()

    init {
        viewModelScope.launch { loadWorkspaces() }
        viewModelScope.launch {
            WorkspaceSelection.selectedId.collect { workspaceId ->
                _uiState.value = SessionListUiState.Loading
                _workspaceBots.value = emptyList()
                _directSessionsByAgent.value = emptyMap()
                fetch(workspaceId)
            }
        }
    }

    /** 切换工作区：只改全局选择，选中项变化会触发 session 重新拉取。 */
    fun selectWorkspace(workspace: WorkspaceDto) {
        if (!workspace.enabled) return
        if (WorkspaceSelection.current() == workspace.id) return
        WorkspaceSelection.select(workspace.id, workspace.path, workspace.family)
    }

    /** 从设置页新增/删除了工作区后回到本页时，刷新切换器里的列表。 */
    fun refreshWorkspaces() {
        viewModelScope.launch { loadWorkspaces() }
    }

    private suspend fun loadWorkspaces() {
        when (val r = workspaceRepository.listWorkspaces()) {
            is NetworkResult.Success -> {
                _workspaces.value = r.data
                // 没有选择、选中的工作区已被删除或取消激活时，落到启用的默认或首个工作区。
                val selected = WorkspaceSelection.current()
                val enabled = r.data.filter { it.enabled }
                val resolved = enabled.firstOrNull { it.id == selected }
                    ?: enabled.firstOrNull { it.isDefault }
                    ?: enabled.firstOrNull()
                if (resolved != null) {
                    // family 也要比：老版本只存了 id/path，升级后必须补一次，
                    // 否则个人空间的目录路径还会被当成普通工作区展示。
                    val stale = selected != resolved.id ||
                        WorkspaceSelection.selectedPath.value != resolved.path ||
                        WorkspaceSelection.selectedFamily.value != resolved.family
                    if (stale) {
                        WorkspaceSelection.select(resolved.id, resolved.path, resolved.family)
                    }
                } else if (selected != null) {
                    WorkspaceSelection.select(null)
                }
            }
            // 会话列表自己的请求会给出错误态；这里静默，避免顶栏菜单抢提示。
            is NetworkResult.Error -> Unit
        }
    }

    fun refresh() {
        viewModelScope.launch {
            _uiState.value = SessionListUiState.Loading
            fetch(WorkspaceSelection.current())
        }
    }

    /** Re-fetch without flashing the Loading spinner; keeps current list visible on failure. */
    fun refreshSilently() {
        viewModelScope.launch { refetchQuietly() }
    }

    /**
     * 下拉刷新。与 [refreshSilently] 拉的是同一份数据、走同一套错误处理（有内容时只弹
     * 一句提示，不退回错误页），区别只在转不转指示器——所以已经有内容时不会闪。
     */
    fun pullRefresh() {
        if (_refreshing.value) return
        viewModelScope.launch {
            _refreshing.value = true
            try {
                refetchQuietly()
            } finally {
                _refreshing.value = false
            }
        }
    }

    private suspend fun refetchQuietly() = fetchFor(
        WorkspaceSelection.current(),
        onError = { error ->
            if (_uiState.value !is SessionListUiState.Content) {
                _uiState.value = SessionListUiState.Error(friendlyError(error))
            } else {
                _message.value = friendlyError(error)
            }
        },
    )

    private suspend fun fetch(workspaceId: String?, onError: (NetworkResult.Error) -> Unit = { error ->
        _uiState.value = SessionListUiState.Error(friendlyError(error))
    }) = coroutineScope {
        val botsDeferred = if (workspaceId != null) {
            async { agentRepository.listByWorkspace(workspaceId) }
        } else {
            null
        }
        val sessionsDeferred = async { repository.listSessions(workspaceId) }

        if (botsDeferred != null) {
            when (val botsResult = botsDeferred.await()) {
                is NetworkResult.Success -> {
                    _workspaceBots.value = botsResult.data.filter { !it.isImplicit && it.enabled }
                }
                is NetworkResult.Error -> {
                    if (botsResult.code == 404) _workspaceBots.value = emptyList()
                }
            }
        } else {
            _workspaceBots.value = emptyList()
        }

        when (val r = sessionsDeferred.await()) {
            is NetworkResult.Success -> {
                rawSessions = r.data
                publishSessions()
            }
            is NetworkResult.Error -> {
                // 本地选中的工作区在 daemon 上已经不存在（换过 daemon、或在那边删掉了）：
                // 清掉本地选择，selectedId 的 collector 会用「不过滤」重拉一次。不处理就会
                // 停在一条不可重试的错误上——「重试」永远失败，用户也看不出该去哪。
                if (r.apiCode == "workspace_not_found" && workspaceId != null) {
                    WorkspaceSelection.select(null)
                    return@coroutineScope
                }
                onError(r)
            }
        }
    }

    private fun publishSessions() {
        val workspaceId = WorkspaceSelection.current()
        val prefs = loadSectionPrefs(workspaceId)
        _sectionPrefs.value = prefs
        val enabledBotIds = _workspaceBots.value.mapTo(mutableSetOf()) { it.id }
        val primaryByAgent = LinkedHashMap<String, SessionDto>()
        for (s in rawSessions.sortedByDescending { it.lastActiveAt }) {
            val agentId = s.directAgentId ?: continue
            if (agentId in enabledBotIds && agentId !in primaryByAgent) {
                primaryByAgent[agentId] = s
            }
        }
        _directSessionsByAgent.value = primaryByAgent
        val primaryIds = primaryByAgent.values.mapTo(mutableSetOf()) { it.id }
        val visibleSessions = rawSessions.filterNot { it.id in primaryIds }
        _uiState.value = SessionListUiState.Content(
            groupByCwd(visibleSessions, WorkspaceSelection.selectedPath.value, prefs),
        )
    }

    fun toggleSection(section: String) {
        val workspaceId = WorkspaceSelection.current()
        val current = _sectionPrefs.value
        val next = when (section) {
            "older" -> current.copy(older = !current.older)
            "cabinet" -> current.copy(cabinet = !current.cabinet)
            "tasks" -> current.copy(tasks = !current.tasks)
            else -> return
        }
        val enabled = when (section) {
            "older" -> next.older
            "cabinet" -> next.cabinet
            else -> next.tasks
        }
        SettingsStore.setSessionSectionEnabled(workspaceId, section, enabled)
        _sectionPrefs.value = next
        if (_uiState.value is SessionListUiState.Content) {
            publishSessions()
        }
    }

    private fun loadSectionPrefs(workspaceId: String?): SessionSectionPrefs = SessionSectionPrefs(
        older = SettingsStore.sessionSectionEnabled(workspaceId, "older", defaultEnabled = true),
        cabinet = SettingsStore.sessionSectionEnabled(workspaceId, "cabinet", defaultEnabled = true),
        tasks = SettingsStore.sessionSectionEnabled(workspaceId, "tasks", defaultEnabled = true),
    )

    /** 点击横向 Bots 条头像：已有 1:1 会话直接打开，否则请求 daemon 建或复用。 */
    fun openDirectBot(bot: AgentProfileDto, onOpened: (String) -> Unit) {
        val existing = _directSessionsByAgent.value[bot.id]
        if (existing != null) {
            onOpened(existing.id)
            return
        }
        val workspaceId = WorkspaceSelection.current()
        if (workspaceId == null) {
            _message.value = "请先选择一个工作区"
            return
        }
        if (_openingBotId.value != null) return
        _openingBotId.value = bot.id
        viewModelScope.launch {
            try {
                when (val r = repository.openOrCreateDirectSession(workspaceId, bot.id)) {
                    is NetworkResult.Success -> {
                        val session = r.data
                        rawSessions = listOf(session) + rawSessions.filterNot { it.id == session.id }
                        publishSessions()
                        onOpened(session.id)
                    }
                    is NetworkResult.Error -> _message.value = friendlyError(r)
                }
            } finally {
                _openingBotId.value = null
            }
        }
    }

    private suspend fun fetchFor(workspaceId: String?, onError: (NetworkResult.Error) -> Unit) = fetch(workspaceId, onError)

    fun delete(id: String) {
        viewModelScope.launch {
            when (val r = repository.deleteSession(id)) {
                is NetworkResult.Success -> {
                    rawSessions = rawSessions.filterNot { it.id == id }
                    if (_uiState.value is SessionListUiState.Content) {
                        publishSessions()
                    }
                    refresh()
                }
                is NetworkResult.Error -> {
                    _message.value = friendlyError(r)
                }
            }
        }
    }

    fun clearRenameError() {
        _renameError.value = null
    }

    fun rename(id: String, title: String, onSuccess: () -> Unit) {
        val trimmed = title.trim()
        if (trimmed.isEmpty() || _renameSubmitting.value) return
        _renameSubmitting.value = true
        _renameError.value = null
        viewModelScope.launch {
            try {
                when (val result = repository.renameSession(id, trimmed)) {
                    is NetworkResult.Success -> {
                        rawSessions = rawSessions.map { if (it.id == id) it.copy(title = trimmed) else it }
                        if (_uiState.value is SessionListUiState.Content) {
                            publishSessions()
                        }
                        onSuccess()
                        refreshSilently()
                    }
                    is NetworkResult.Error -> _renameError.value = friendlyError(result)
                }
            } finally {
                _renameSubmitting.value = false
            }
        }
    }

    fun consumeMessage() {
        _message.value = null
    }
}
