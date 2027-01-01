package com.noresign.paboot.viewmodel

import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.noresign.paboot.data.repository.KnowledgeRepository
import com.noresign.paboot.data.repository.WorkspaceRepository
import com.noresign.paboot.network.daemon.dto.KnowledgeDocDetailDto
import com.noresign.paboot.network.daemon.dto.KnowledgeDocDto
import com.noresign.paboot.network.daemon.dto.WorkspaceInstructionsDto
import com.noresign.paboot.network.http.NetworkResult
import com.noresign.paboot.util.friendlyError
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

sealed class KnowledgeListUiState {
    object Loading : KnowledgeListUiState()
    data class Content(
        val documents: List<KnowledgeDocDto>,
        val repoInstructions: WorkspaceInstructionsDto? = null,
    ) : KnowledgeListUiState()
    data class Error(val message: String) : KnowledgeListUiState()
}

/**
 * K0 knowledge for mobile: list / detail + repo CLAUDE.md/AGENTS.md overview.
 * Editing stays on desktop so the phone never becomes a half-featured editor.
 */
@HiltViewModel
class KnowledgeViewModel @Inject constructor(
    private val repository: KnowledgeRepository,
    private val workspaceRepository: WorkspaceRepository,
) : ViewModel() {

    private val _listState = MutableStateFlow<KnowledgeListUiState>(KnowledgeListUiState.Loading)
    val listState = _listState.asStateFlow()

    private val _detail = MutableStateFlow<KnowledgeDocDetailDto?>(null)
    val detail = _detail.asStateFlow()

    private val _detailLoading = MutableStateFlow(false)
    val detailLoading = _detailLoading.asStateFlow()

    private val _submitting = MutableStateFlow(false)
    val submitting = _submitting.asStateFlow()

    private val _message = MutableStateFlow<String?>(null)
    val message = _message.asStateFlow()

    private var workspaceId: String? = null
    private var status: String? = null
    private var verified: Boolean? = null
    private var query: String? = null
    private var loadJob: Job? = null
    private var loadGeneration = 0

    fun load(
        workspaceId: String,
        status: String? = null,
        verified: Boolean? = null,
        q: String? = null,
    ) {
        val workspaceChanged = this.workspaceId != workspaceId
        this.workspaceId = workspaceId
        this.status = status
        this.verified = verified
        this.query = q

        // Keep the previous list on a filter/search refresh so switching tabs
        // does not collapse the sheet into a spinner. Show Loading only on the
        // first load, after an error, or when the workspace itself changed.
        loadGeneration += 1
        val generation = loadGeneration
        loadJob?.cancel()
        if (workspaceChanged) {
            _detail.value = null
            _listState.value = KnowledgeListUiState.Loading
        } else if (_listState.value !is KnowledgeListUiState.Content) {
            _listState.value = KnowledgeListUiState.Loading
        }

        loadJob = viewModelScope.launch {
            val docsDeferred = async { repository.list(workspaceId, status, verified, q) }
            val instructionsDeferred = async { workspaceRepository.getInstructions(workspaceId) }
            val docsResult = docsDeferred.await()
            val instructionsResult = instructionsDeferred.await()
            when (docsResult) {
                is NetworkResult.Success -> if (generation == loadGeneration) {
                    val docs = docsResult.data
                    val hasWorkspaceOverview = docs.any {
                        it.path == "WORKSPACE.md" && it.reviewStatus != "missing"
                    }
                    val repoInst = (instructionsResult as? NetworkResult.Success)?.data
                        ?.takeIf { inst ->
                            val source = inst.source
                            !hasWorkspaceOverview &&
                                inst.backing != "workspace_doc" &&
                                source != null &&
                                (q.isNullOrBlank() ||
                                    source.contains(q, ignoreCase = true) ||
                                    inst.content.contains(q, ignoreCase = true))
                        }
                    _listState.value = KnowledgeListUiState.Content(docs, repoInst)
                }
                is NetworkResult.Error -> if (generation == loadGeneration) {
                    _listState.value = KnowledgeListUiState.Error(friendlyError(docsResult))
                }
            }
        }
    }

    fun refresh() {
        val workspaceId = workspaceId ?: return
        load(workspaceId, status, verified, query)
    }

    fun open(id: String) {
        val workspaceId = workspaceId ?: return
        viewModelScope.launch {
            _detailLoading.value = true
            when (val result = repository.detail(workspaceId, id)) {
                is NetworkResult.Success -> _detail.value = result.data
                is NetworkResult.Error -> _message.value = friendlyError(result)
            }
            _detailLoading.value = false
        }
    }

    fun openRepoInstructions(instructions: WorkspaceInstructionsDto) {
        val source = instructions.source ?: return
        _detailLoading.value = false
        _detail.value = KnowledgeDocDetailDto(
            id = "__repo_instructions__",
            workspaceId = workspaceId ?: "",
            kind = "overview",
            title = source,
            origin = "user",
            reviewStatus = "confirmed",
            path = source,
            updatedAt = instructions.updatedAt ?: 0L,
            body = instructions.content,
        )
    }

    fun closeDetail() {
        _detail.value = null
    }

    fun setVerified(verified: Boolean) {
        val workspaceId = workspaceId ?: return
        val current = _detail.value ?: return
        viewModelScope.launch {
            _submitting.value = true
            when (val result = repository.setVerified(workspaceId, current.id, verified)) {
                is NetworkResult.Success -> {
                    _message.value = if (verified) "已标记为人工核验" else "已取消核验"
                    open(current.id)
                    refresh()
                }
                is NetworkResult.Error -> _message.value = friendlyError(result)
            }
            _submitting.value = false
        }
    }

    fun clearMessage() {
        _message.value = null
    }
}
