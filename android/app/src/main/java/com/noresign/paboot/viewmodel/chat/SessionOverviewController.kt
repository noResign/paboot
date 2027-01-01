package com.noresign.paboot.viewmodel.chat

import com.noresign.paboot.data.repository.ChatRepository
import com.noresign.paboot.network.daemon.dto.SessionOverviewItemDto
import com.noresign.paboot.network.http.NetworkResult
import com.noresign.paboot.util.friendlyError
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** 会话概览子控制器（右上角简洁要点列表的加载、增删改与一键整理）。 */
class SessionOverviewController(
    private val scope: CoroutineScope,
    private val repository: ChatRepository,
    private val currentSessionId: () -> String?,
    private val isStreaming: () -> Boolean,
    private val ensureRoomStream: (String) -> Unit,
) {

    data class State(
        val items: List<SessionOverviewItemDto> = emptyList(),
        val loading: Boolean = false,
        val saving: Boolean = false,
        val organizing: Boolean = false,
        val error: String? = null,
    )

    private val _state = MutableStateFlow(State())
    val state = _state.asStateFlow()

    fun reset() {
        _state.value = State()
    }

    fun applyRemoteItems(items: List<SessionOverviewItemDto>) {
        _state.update { it.copy(items = items) }
    }

    fun load(sessionId: String? = currentSessionId(), silent: Boolean = false) {
        val sid = sessionId ?: return
        if (!silent) _state.update { it.copy(loading = true) }
        scope.launch {
            try {
                when (val r = repository.sessionOverview(sid)) {
                    is NetworkResult.Success -> {
                        if (currentSessionId() == sid) {
                            _state.update { it.copy(items = r.data.items, error = null) }
                        }
                    }
                    is NetworkResult.Error -> {
                        if (currentSessionId() == sid && !silent && r.code != 404) {
                            _state.update { it.copy(error = friendlyError(r)) }
                        }
                    }
                }
            } finally {
                if (!silent) _state.update { it.copy(loading = false) }
            }
        }
    }

    fun add(content: String) {
        val sid = currentSessionId() ?: return
        val trimmed = content.trim()
        if (trimmed.isEmpty() || _state.value.saving) return
        _state.update { it.copy(saving = true, error = null) }
        scope.launch {
            try {
                when (val r = repository.addSessionOverviewItem(sid, trimmed)) {
                    is NetworkResult.Success -> {
                        if (currentSessionId() == sid) {
                            _state.update { it.copy(items = r.data.items) }
                        }
                    }
                    is NetworkResult.Error -> {
                        _state.update { it.copy(error = friendlyError(r)) }
                    }
                }
            } finally {
                _state.update { it.copy(saving = false) }
            }
        }
    }

    fun update(itemId: String, content: String) {
        val sid = currentSessionId() ?: return
        val trimmed = content.trim()
        if (trimmed.isEmpty() || _state.value.saving) return
        _state.update { it.copy(saving = true, error = null) }
        scope.launch {
            try {
                when (val r = repository.updateSessionOverviewItem(sid, itemId, trimmed)) {
                    is NetworkResult.Success -> {
                        if (currentSessionId() == sid) {
                            _state.update { it.copy(items = r.data.items) }
                        }
                    }
                    is NetworkResult.Error -> {
                        _state.update { it.copy(error = friendlyError(r)) }
                    }
                }
            } finally {
                _state.update { it.copy(saving = false) }
            }
        }
    }

    fun delete(itemId: String) {
        val sid = currentSessionId() ?: return
        if (_state.value.saving) return
        _state.update { it.copy(saving = true, error = null) }
        scope.launch {
            try {
                when (val r = repository.deleteSessionOverviewItem(sid, itemId)) {
                    is NetworkResult.Success -> {
                        if (currentSessionId() == sid) {
                            _state.update { it.copy(items = r.data.items) }
                        }
                    }
                    is NetworkResult.Error -> {
                        _state.update { it.copy(error = friendlyError(r)) }
                    }
                }
            } finally {
                _state.update { it.copy(saving = false) }
            }
        }
    }

    fun organize(onDispatched: () -> Unit = {}) {
        val sid = currentSessionId() ?: return
        if (_state.value.organizing || isStreaming()) return
        _state.update { it.copy(organizing = true, error = null) }
        scope.launch {
            try {
                when (val r = repository.organizeSessionOverview(sid)) {
                    is NetworkResult.Success -> {
                        ensureRoomStream(sid)
                        onDispatched()
                    }
                    is NetworkResult.Error -> {
                        _state.update { it.copy(error = friendlyError(r)) }
                    }
                }
            } finally {
                _state.update { it.copy(organizing = false) }
            }
        }
    }

    fun clearError() {
        _state.update { it.copy(error = null) }
    }
}
