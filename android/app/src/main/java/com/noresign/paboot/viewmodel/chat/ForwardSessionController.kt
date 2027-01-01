package com.noresign.paboot.viewmodel.chat

import com.noresign.paboot.data.repository.ChatRepository
import com.noresign.paboot.data.repository.SessionRepository
import com.noresign.paboot.network.daemon.dto.CreateTurnRequest
import com.noresign.paboot.network.daemon.dto.SessionDto
import com.noresign.paboot.network.http.NetworkResult
import com.noresign.paboot.ui.chat.buildForwardedPrompt
import com.noresign.paboot.util.friendlyError
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** 转发结论到其他会话的子控制器。 */
class ForwardSessionController(
    private val scope: CoroutineScope,
    private val sessionRepository: SessionRepository,
    private val chatRepository: ChatRepository,
    private val currentSessionId: () -> String?,
    private val currentWorkspaceId: () -> String?,
) {

    data class State(
        val targets: List<SessionDto> = emptyList(),
        val loading: Boolean = false,
        val submitting: Boolean = false,
        val error: String? = null,
    )

    private val _state = MutableStateFlow(State())
    val state = _state.asStateFlow()

    fun loadTargets() {
        _state.update { it.copy(error = null, loading = true) }
        scope.launch {
            try {
                when (val r = sessionRepository.listSessions(currentWorkspaceId())) {
                    is NetworkResult.Success -> {
                        val currentId = currentSessionId()
                        val filtered = r.data
                            .filter { it.id != currentId && it.purpose != "task_config" }
                            .sortedByDescending { it.lastActiveAt }
                        _state.update { it.copy(targets = filtered) }
                    }
                    is NetworkResult.Error -> _state.update { it.copy(error = friendlyError(r)) }
                }
            } finally {
                _state.update { it.copy(loading = false) }
            }
        }
    }

    fun forward(
        target: SessionDto,
        note: String,
        conclusion: String,
        onSuccess: (SessionDto) -> Unit,
    ) {
        val prompt = buildForwardedPrompt(note, conclusion)
        if (prompt.isBlank() || _state.value.submitting) return
        _state.update { it.copy(submitting = true, error = null) }
        scope.launch {
            try {
                val req = CreateTurnRequest(
                    prompt = prompt,
                    mentions = emptyList(),
                    parseMentions = false,
                )
                when (val r = chatRepository.createTurn(target.id, req)) {
                    is NetworkResult.Success -> onSuccess(target)
                    is NetworkResult.Error -> _state.update { it.copy(error = friendlyError(r)) }
                }
            } finally {
                _state.update { it.copy(submitting = false) }
            }
        }
    }

    fun clearError() {
        _state.update { it.copy(error = null) }
    }
}
