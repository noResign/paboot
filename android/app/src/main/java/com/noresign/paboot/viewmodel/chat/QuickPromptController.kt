package com.noresign.paboot.viewmodel.chat

import com.noresign.paboot.data.local.SettingsStore
import com.noresign.paboot.data.repository.QuickPromptRepository
import com.noresign.paboot.network.daemon.dto.QuickPromptDto
import com.noresign.paboot.network.http.NetworkResult
import com.noresign.paboot.util.friendlyError
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** 快捷输入短语子控制器（1:1 绑定 Bot，普通会话绑定当前会话）。 */
class QuickPromptController(
    private val scope: CoroutineScope,
    private val repository: QuickPromptRepository,
    private val settingsStore: SettingsStore,
    private val currentScope: () -> Pair<String, String>?,
) {

    data class State(
        val prompts: List<QuickPromptDto> = emptyList(),
        val supported: Boolean = true,
        val saving: Boolean = false,
        val error: String? = null,
    )

    private val _state = MutableStateFlow(State())
    val state = _state.asStateFlow()

    fun reset() {
        _state.value = State()
    }

    fun load() {
        val (scopeType, scopeId) = currentScope() ?: return
        scope.launch {
            when (val r = repository.list(scopeType, scopeId)) {
                is NetworkResult.Success -> _state.update {
                    it.copy(supported = true, prompts = r.data, error = null)
                }
                is NetworkResult.Error -> {
                    if (r.code == 404) {
                        _state.update { it.copy(supported = false, prompts = emptyList()) }
                    } else {
                        _state.update { it.copy(error = friendlyError(r)) }
                    }
                }
            }
        }
    }

    fun create(label: String, content: String, onSuccess: () -> Unit) {
        val (scopeType, scopeId) = currentScope() ?: return
        val trimmedContent = content.trim()
        if (trimmedContent.isEmpty() || _state.value.saving) return
        _state.update { it.copy(saving = true, error = null) }
        scope.launch {
            try {
                when (val r = repository.create(scopeType, scopeId, label.trim(), trimmedContent)) {
                    is NetworkResult.Success -> {
                        _state.update { it.copy(prompts = it.prompts + r.data) }
                        onSuccess()
                    }
                    is NetworkResult.Error -> _state.update { it.copy(error = friendlyError(r)) }
                }
            } finally {
                _state.update { it.copy(saving = false) }
            }
        }
    }

    fun update(id: String, label: String, content: String, onSuccess: () -> Unit) {
        val trimmedContent = content.trim()
        if (trimmedContent.isEmpty() || _state.value.saving) return
        _state.update { it.copy(saving = true, error = null) }
        scope.launch {
            try {
                when (val r = repository.update(id, label.trim(), trimmedContent)) {
                    is NetworkResult.Success -> {
                        _state.update { state ->
                            state.copy(prompts = state.prompts.map { if (it.id == id) r.data else it })
                        }
                        onSuccess()
                    }
                    is NetworkResult.Error -> _state.update { it.copy(error = friendlyError(r)) }
                }
            } finally {
                _state.update { it.copy(saving = false) }
            }
        }
    }

    fun delete(id: String) {
        if (_state.value.saving) return
        _state.update { it.copy(saving = true, error = null) }
        scope.launch {
            try {
                when (val r = repository.delete(id)) {
                    is NetworkResult.Success -> _state.update { state ->
                        state.copy(prompts = state.prompts.filterNot { it.id == id })
                    }
                    is NetworkResult.Error -> _state.update { it.copy(error = friendlyError(r)) }
                }
            } finally {
                _state.update { it.copy(saving = false) }
            }
        }
    }

    fun barVisible(scopeKey: String, defaultVisible: Boolean): Boolean =
        settingsStore.quickPromptBarVisible(scopeKey, defaultVisible)

    fun setBarVisible(scopeKey: String, visible: Boolean) {
        settingsStore.setQuickPromptBarVisible(scopeKey, visible)
    }

    fun clearError() {
        _state.update { it.copy(error = null) }
    }
}
