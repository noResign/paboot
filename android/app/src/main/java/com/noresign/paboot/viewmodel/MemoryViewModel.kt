package com.noresign.paboot.viewmodel

import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.noresign.paboot.data.repository.MemoryRepository
import com.noresign.paboot.network.daemon.dto.AgentProfileDto
import com.noresign.paboot.network.daemon.dto.MemoryBriefDto
import com.noresign.paboot.network.daemon.dto.MemoryEpisodeDto
import com.noresign.paboot.network.daemon.dto.MemoryItemDto
import com.noresign.paboot.network.daemon.dto.MemoryStatusDto
import com.noresign.paboot.network.daemon.dto.WorkspaceMemoryDto
import com.noresign.paboot.network.http.NetworkResult
import com.noresign.paboot.util.friendlyError
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

sealed class MemoryUiState {
    object Loading : MemoryUiState()
    data class Content(
        val items: List<MemoryItemDto>,
        val status: MemoryStatusDto?,
        val settings: WorkspaceMemoryDto? = null,
        val brief: MemoryBriefDto? = null,
        val briefAgentId: String? = null,
        val bots: List<AgentProfileDto> = emptyList(),
        val episodes: List<MemoryEpisodeDto> = emptyList(),
    ) : MemoryUiState()
    data class Error(val message: String) : MemoryUiState()
}

/** Memory v2：L1 画像预览、L2 记忆浏览 / 编辑确认 / 忘记、L3 会话足迹。 */
@HiltViewModel
class MemoryViewModel @Inject constructor(
    private val repository: MemoryRepository,
) : ViewModel() {

    private val _state = MutableStateFlow<MemoryUiState>(MemoryUiState.Loading)
    val state = _state.asStateFlow()

    private val _busy = MutableStateFlow(false)
    val busy = _busy.asStateFlow()

    private val _message = MutableStateFlow<String?>(null)
    val message = _message.asStateFlow()

    private var workspaceId: String? = null
    private var selectedBriefAgentId: String? = null
    private var briefGeneration: Int = 0

    fun load(workspaceId: String, refresh: Boolean = false) {
        if (this.workspaceId != workspaceId) {
            selectedBriefAgentId = null
        }
        this.workspaceId = workspaceId
        if (!refresh && _state.value is MemoryUiState.Content) return
        _state.value = MemoryUiState.Loading
        val generation = ++briefGeneration
        val targetBriefAgentId = selectedBriefAgentId
        viewModelScope.launch {
            val items = repository.list(workspaceId)
            val status = repository.status(workspaceId)
            val settings = repository.settings(workspaceId)
            val brief = repository.brief(workspaceId, targetBriefAgentId)
            val bots = repository.localBots(workspaceId)
            val episodes = repository.episodes(workspaceId)
            val currentSettings = (settings as? NetworkResult.Success)?.data
            val localBots = (bots as? NetworkResult.Success)?.data ?: emptyList()
            when {
                items is NetworkResult.Error &&
                    items.apiCode == "memory_not_enabled" &&
                    currentSettings != null -> _state.value = MemoryUiState.Content(
                    items = emptyList(),
                    status = null,
                    settings = currentSettings,
                    brief = null,
                    briefAgentId = targetBriefAgentId,
                    bots = localBots,
                    episodes = emptyList(),
                )
                items is NetworkResult.Error -> _state.value = MemoryUiState.Error(friendlyError(items))
                items is NetworkResult.Success -> {
                    val prevBrief = (_state.value as? MemoryUiState.Content)?.brief
                    _state.value = MemoryUiState.Content(
                        items = items.data,
                        status = (status as? NetworkResult.Success)?.data,
                        settings = currentSettings,
                        brief = if (generation == briefGeneration) {
                            (brief as? NetworkResult.Success)?.data
                        } else {
                            prevBrief
                        },
                        briefAgentId = selectedBriefAgentId,
                        bots = localBots,
                        episodes = (episodes as? NetworkResult.Success)?.data ?: emptyList(),
                    )
                }
            }
        }
    }

    fun selectBriefAgent(agentId: String?) {
        val currentWorkspaceId = workspaceId ?: return
        if (selectedBriefAgentId == agentId) return
        selectedBriefAgentId = agentId
        val generation = ++briefGeneration
        val current = _state.value
        if (current is MemoryUiState.Content) {
            _state.value = current.copy(briefAgentId = agentId)
        }
        viewModelScope.launch {
            val result = repository.brief(currentWorkspaceId, agentId)
            if (generation != briefGeneration) return@launch
            val latest = _state.value
            if (latest is MemoryUiState.Content && result is NetworkResult.Success) {
                _state.value = latest.copy(brief = result.data, briefAgentId = agentId)
            }
        }
    }

    fun update(id: String, content: String, keywordsText: String) {
        val workspaceId = workspaceId ?: return
        val keywords = keywordsText
            .split(',', '，', '\n')
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .distinct()
        viewModelScope.launch {
            _busy.value = true
            when (val result = repository.update(workspaceId, id, content, keywords)) {
                is NetworkResult.Success -> {
                    _message.value = "已保存，之后以你确认的为准"
                    load(workspaceId, refresh = true)
                }
                is NetworkResult.Error -> _message.value = friendlyError(result)
            }
            _busy.value = false
        }
    }

    fun forget(id: String) {
        val workspaceId = workspaceId ?: return
        viewModelScope.launch {
            _busy.value = true
            when (val result = repository.forget(workspaceId, id)) {
                is NetworkResult.Success -> {
                    _message.value = "已忘记"
                    load(workspaceId, refresh = true)
                }
                is NetworkResult.Error -> _message.value = friendlyError(result)
            }
            _busy.value = false
        }
    }

    fun clearMessage() {
        _message.value = null
    }
}
