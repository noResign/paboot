package com.noresign.paboot.viewmodel

import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.noresign.paboot.data.WorkspaceSelection
import com.noresign.paboot.data.repository.TodoRepository
import com.noresign.paboot.data.repository.WorkspaceRepository
import com.noresign.paboot.network.daemon.dto.TodoDto
import com.noresign.paboot.network.http.NetworkResult
import com.noresign.paboot.util.friendlyError
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

sealed class TodosUiState {
    object Loading : TodosUiState()
    data class Content(val todos: List<TodoDto>) : TodosUiState()
    data class Error(val message: String) : TodosUiState()
}

/** Global todos: one shared list, independent of the selected workspace. */
@HiltViewModel
class TodosViewModel @Inject constructor(
    private val repository: TodoRepository,
    private val workspaceRepository: WorkspaceRepository,
) : ViewModel() {

    private val _uiState = MutableStateFlow<TodosUiState>(TodosUiState.Loading)
    val uiState = _uiState.asStateFlow()

    private val _workspaceNames = MutableStateFlow<Map<String, String>>(emptyMap())
    val workspaceNames = _workspaceNames.asStateFlow()

    private val _message = MutableStateFlow<String?>(null)
    val message = _message.asStateFlow()

    private val _refreshing = MutableStateFlow(false)
    val refreshing = _refreshing.asStateFlow()

    /** 当前进程内记住用户的筛选选择；下次冷启动默认回到全部。 */
    private val _statusFilter = MutableStateFlow("all")
    val statusFilter = _statusFilter.asStateFlow()

    fun setStatusFilter(filter: String) {
        _statusFilter.value = filter
    }

    init {
        refresh()
    }

    fun refresh() {
        viewModelScope.launch {
            _uiState.value = TodosUiState.Loading
            fetch()
        }
    }

    fun refreshSilently() {
        viewModelScope.launch { fetch(quiet = true) }
    }

    fun pullRefresh() {
        if (_refreshing.value) return
        viewModelScope.launch {
            _refreshing.value = true
            try {
                fetch(quiet = true)
            } finally {
                _refreshing.value = false
            }
        }
    }

    fun consumeMessage() {
        _message.value = null
    }

    fun create(title: String, priority: String) {
        val trimmed = title.trim()
        if (trimmed.isEmpty()) return
        // Stamp the todo with this device's selected workspace so its source
        // reads the workspace name instead of 「个人」. Only send ids the daemon
        // has confirmed — a stale local selection must not make creation fail.
        val workspaceId = WorkspaceSelection.current()?.takeIf { _workspaceNames.value.containsKey(it) }
        viewModelScope.launch {
            when (val r = repository.create(title = trimmed, priority = priority, workspaceId = workspaceId)) {
                is NetworkResult.Success -> upsert(r.data)
                is NetworkResult.Error -> _message.value = friendlyError(r)
            }
        }
    }

    fun setStatus(todo: TodoDto, done: Boolean) {
        viewModelScope.launch {
            when (val r = repository.setStatus(todo.id, done)) {
                is NetworkResult.Success -> upsert(r.data)
                is NetworkResult.Error -> _message.value = friendlyError(r)
            }
        }
    }

    fun update(id: String, body: JsonObject, onResult: ((Boolean) -> Unit)? = null) {
        viewModelScope.launch {
            when (val r = repository.update(id, body)) {
                is NetworkResult.Success -> {
                    upsert(r.data)
                    onResult?.invoke(true)
                }
                is NetworkResult.Error -> {
                    _message.value = friendlyError(r)
                    onResult?.invoke(false)
                }
            }
        }
    }

    fun delete(id: String) {
        viewModelScope.launch {
            when (val r = repository.delete(id)) {
                is NetworkResult.Success -> remove(id)
                is NetworkResult.Error -> _message.value = friendlyError(r)
            }
        }
    }

    fun addSubtask(id: String, title: String) {
        val trimmed = title.trim()
        if (trimmed.isEmpty()) return
        viewModelScope.launch {
            when (val r = repository.addSubtask(id, trimmed)) {
                is NetworkResult.Success -> upsert(r.data)
                is NetworkResult.Error -> _message.value = friendlyError(r)
            }
        }
    }

    fun toggleSubtask(id: String, subtaskId: String, done: Boolean) {
        viewModelScope.launch {
            when (val r = repository.toggleSubtask(id, subtaskId, done)) {
                is NetworkResult.Success -> upsert(r.data)
                is NetworkResult.Error -> _message.value = friendlyError(r)
            }
        }
    }

    fun deleteSubtask(id: String, subtaskId: String) {
        viewModelScope.launch {
            when (val r = repository.deleteSubtask(id, subtaskId)) {
                is NetworkResult.Success -> upsert(r.data)
                is NetworkResult.Error -> _message.value = friendlyError(r)
            }
        }
    }

    private suspend fun fetch(quiet: Boolean = false) {
        loadWorkspaces()
        when (val r = repository.list()) {
            is NetworkResult.Success -> _uiState.value = TodosUiState.Content(r.data)
            is NetworkResult.Error ->
                if (quiet) _message.value = friendlyError(r) else _uiState.value = TodosUiState.Error(friendlyError(r))
        }
    }

    private suspend fun loadWorkspaces() {
        if (_workspaceNames.value.isNotEmpty()) return
        when (val r = workspaceRepository.listWorkspaces()) {
            is NetworkResult.Success -> _workspaceNames.value = r.data.associate { it.id to it.name }
            is NetworkResult.Error -> Unit
        }
    }

    private fun upsert(todo: TodoDto) {
        val current = _uiState.value
        if (current !is TodosUiState.Content) return
        val exists = current.todos.any { it.id == todo.id }
        _uiState.value = TodosUiState.Content(
            if (exists) current.todos.map { if (it.id == todo.id) todo else it }
            else listOf(todo) + current.todos,
        )
    }

    private fun remove(id: String) {
        val current = _uiState.value
        if (current !is TodosUiState.Content) return
        _uiState.value = TodosUiState.Content(current.todos.filter { it.id != id })
    }
}
