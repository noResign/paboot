package com.noresign.paboot.viewmodel

import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.noresign.paboot.data.WorkspaceSelection
import com.noresign.paboot.data.repository.AgentRepository
import com.noresign.paboot.data.repository.MetaRepository
import com.noresign.paboot.data.repository.WorkspaceRepository
import com.noresign.paboot.network.daemon.dto.AgentDto
import com.noresign.paboot.network.daemon.dto.AgentProfileDetailDto
import com.noresign.paboot.network.daemon.dto.AgentProfileDto
import com.noresign.paboot.network.daemon.dto.AgentProfileRequest
import com.noresign.paboot.network.daemon.dto.WorkspaceDto
import com.noresign.paboot.network.http.NetworkResult
import com.noresign.paboot.util.friendlyError
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject

sealed class BotManagementUiState {
    object Loading : BotManagementUiState()
    data class Ready(val bots: List<AgentProfileDto>) : BotManagementUiState()
    data class Error(val message: String) : BotManagementUiState()
}

@HiltViewModel
class BotManagementViewModel @Inject constructor(
    private val agentRepository: AgentRepository,
    private val workspaceRepository: WorkspaceRepository,
    private val metaRepository: MetaRepository,
) : ViewModel() {

    private val _uiState = MutableStateFlow<BotManagementUiState>(BotManagementUiState.Loading)
    val uiState = _uiState.asStateFlow()

    private val _workspaces = MutableStateFlow<List<WorkspaceDto>>(emptyList())
    val workspaces = _workspaces.asStateFlow()

    private val _selectedWorkspaceId = MutableStateFlow<String?>(null)
    val selectedWorkspaceId = _selectedWorkspaceId.asStateFlow()

    private val _runtimes = MutableStateFlow<List<AgentDto>>(emptyList())
    val runtimes = _runtimes.asStateFlow()

    private val _editingDetail = MutableStateFlow<AgentProfileDetailDto?>(null)
    val editingDetail = _editingDetail.asStateFlow()

    private val _detailLoading = MutableStateFlow(false)
    val detailLoading = _detailLoading.asStateFlow()

    private val _saving = MutableStateFlow(false)
    val saving = _saving.asStateFlow()

    private val _formError = MutableStateFlow<String?>(null)
    val formError = _formError.asStateFlow()

    private val _message = MutableStateFlow<String?>(null)
    val message = _message.asStateFlow()

    private var initialized = false

    fun init(initialWorkspaceId: String?) {
        if (initialized) return
        initialized = true
        viewModelScope.launch {
            loadRuntimes()
            loadWorkspacesAndBots(initialWorkspaceId)
        }
    }

    private suspend fun loadRuntimes() {
        when (val r = metaRepository.agents()) {
            is NetworkResult.Success -> _runtimes.value = r.data.agents.filter { it.available }
            is NetworkResult.Error -> Unit
        }
    }

    private suspend fun loadWorkspacesAndBots(initialWorkspaceId: String?) {
        _uiState.value = BotManagementUiState.Loading
        when (val ws = workspaceRepository.listWorkspaces()) {
            is NetworkResult.Success -> {
                val enabled = ws.data.filter { it.enabled }
                _workspaces.value = enabled
                val target = initialWorkspaceId?.takeIf { id -> enabled.any { it.id == id } }
                    ?: WorkspaceSelection.current()?.takeIf { id -> enabled.any { it.id == id } }
                    ?: enabled.firstOrNull { it.isDefault }?.id
                    ?: enabled.firstOrNull()?.id
                _selectedWorkspaceId.value = target
                if (target != null) {
                    fetchBots(target)
                } else {
                    _uiState.value = BotManagementUiState.Ready(emptyList())
                }
            }
            is NetworkResult.Error -> {
                _uiState.value = BotManagementUiState.Error(friendlyError(ws))
            }
        }
    }

    fun selectWorkspace(workspaceId: String) {
        if (_selectedWorkspaceId.value == workspaceId) return
        _selectedWorkspaceId.value = workspaceId
        viewModelScope.launch {
            _uiState.value = BotManagementUiState.Loading
            fetchBots(workspaceId)
        }
    }

    fun refresh() {
        val wsId = _selectedWorkspaceId.value
        viewModelScope.launch {
            if (wsId == null) {
                loadWorkspacesAndBots(null)
            } else {
                _uiState.value = BotManagementUiState.Loading
                fetchBots(wsId)
            }
        }
    }

    private suspend fun fetchBots(workspaceId: String) {
        when (val r = agentRepository.listByWorkspace(workspaceId, includeDisabled = true)) {
            is NetworkResult.Success -> {
                _uiState.value = BotManagementUiState.Ready(r.data.filter { !it.isImplicit })
            }
            is NetworkResult.Error -> {
                _uiState.value = BotManagementUiState.Error(friendlyError(r))
            }
        }
    }

    fun openEditor(botId: String) {
        _formError.value = null
        _detailLoading.value = true
        viewModelScope.launch {
            try {
                when (val r = agentRepository.detail(botId)) {
                    is NetworkResult.Success -> _editingDetail.value = r.data
                    is NetworkResult.Error -> _message.value = friendlyError(r)
                }
            } finally {
                _detailLoading.value = false
            }
        }
    }

    fun closeEditor() {
        _editingDetail.value = null
        _formError.value = null
    }

    fun createBot(
        name: String,
        summary: String,
        runtimeId: String,
        instructions: String,
        readOnly: Boolean,
        historyRetentionDays: Int?,
        onSuccess: () -> Unit,
    ) {
        val wsId = _selectedWorkspaceId.value ?: return
        val trimmedName = name.trim()
        if (trimmedName.isEmpty()) {
            _formError.value = "请输入 Bot 名称"
            return
        }
        if (_saving.value) return
        _saving.value = true
        _formError.value = null
        viewModelScope.launch {
            try {
                val isBuiltin = runtimeId == "builtin"
                val request = AgentProfileRequest(
                    name = trimmedName,
                    summary = summary.trim().ifEmpty { trimmedName },
                    kind = if (isBuiltin) "builtin" else "runtime",
                    runtime = if (isBuiltin) null else runtimeId,
                    instructions = instructions.trim(),
                    readOnly = readOnly,
                    historyRetentionDays = historyRetentionDays,
                )
                when (val r = agentRepository.create(wsId, request)) {
                    is NetworkResult.Success -> {
                        onSuccess()
                        fetchBots(wsId)
                    }
                    is NetworkResult.Error -> _formError.value = friendlyError(r)
                }
            } finally {
                _saving.value = false
            }
        }
    }

    fun updateBot(
        bot: AgentProfileDetailDto,
        name: String,
        summary: String,
        runtimeId: String,
        instructions: String,
        readOnly: Boolean,
        historyRetentionDays: Int?,
        onSuccess: () -> Unit,
    ) {
        val wsId = _selectedWorkspaceId.value ?: return
        val trimmedName = name.trim()
        if (trimmedName.isEmpty()) {
            _formError.value = "请输入 Bot 名称"
            return
        }
        if (_saving.value) return
        _saving.value = true
        _formError.value = null
        viewModelScope.launch {
            try {
                val isPeer = bot.kind == "peer"
                val isSpaceManager = bot.systemRole == "space_manager"
                val currentBackend = if (bot.kind == "builtin") "builtin" else bot.backend
                // 仅在 backend 实际变化时传 kind / runtime，避免 daemon 扫描该 Bot 的全部原生会话。
                val backendChanged = !isPeer && !isSpaceManager && runtimeId != currentBackend
                val patch = buildJsonObject {
                    put("name", JsonPrimitive(trimmedName))
                    put("summary", JsonPrimitive(summary.trim().ifEmpty { trimmedName }))
                    put(
                        "historyRetentionDays",
                        if (historyRetentionDays == null) JsonNull else JsonPrimitive(historyRetentionDays),
                    )
                    if (!isPeer) {
                        if (backendChanged) {
                            val isBuiltin = runtimeId == "builtin"
                            put("kind", JsonPrimitive(if (isBuiltin) "builtin" else "runtime"))
                            if (!isBuiltin) put("runtime", JsonPrimitive(runtimeId))
                        }
                        put("instructions", JsonPrimitive(instructions.trim()))
                        put("readOnly", JsonPrimitive(readOnly))
                    }
                }
                when (val r = agentRepository.updatePatch(bot.id, patch)) {
                    is NetworkResult.Success -> {
                        _editingDetail.value = null
                        onSuccess()
                        fetchBots(wsId)
                    }
                    is NetworkResult.Error -> _formError.value = friendlyError(r)
                }
            } finally {
                _saving.value = false
            }
        }
    }

    fun toggleBotEnabled(bot: AgentProfileDto) {
        val wsId = _selectedWorkspaceId.value ?: return
        if (_saving.value) return
        _saving.value = true
        viewModelScope.launch {
            try {
                val nextEnabled = !bot.enabled
                val patch = buildJsonObject {
                    put("enabled", JsonPrimitive(nextEnabled))
                }
                when (val r = agentRepository.updatePatch(bot.id, patch)) {
                    is NetworkResult.Success -> {
                        _message.value = if (nextEnabled) "已启用「${bot.name}」" else "已停用「${bot.name}」"
                        fetchBots(wsId)
                    }
                    is NetworkResult.Error -> _message.value = friendlyError(r)
                }
            } finally {
                _saving.value = false
            }
        }
    }

    fun deleteBot(botId: String, onSuccess: () -> Unit = {}) {
        val wsId = _selectedWorkspaceId.value ?: return
        if (_saving.value) return
        _saving.value = true
        viewModelScope.launch {
            try {
                when (val r = agentRepository.delete(botId)) {
                    is NetworkResult.Success -> {
                        if (_editingDetail.value?.id == botId) _editingDetail.value = null
                        onSuccess()
                        fetchBots(wsId)
                    }
                    is NetworkResult.Error -> _message.value = friendlyError(r)
                }
            } finally {
                _saving.value = false
            }
        }
    }

    fun clearFormError() {
        _formError.value = null
    }

    fun consumeMessage() {
        _message.value = null
    }
}
