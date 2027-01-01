package com.noresign.paboot.viewmodel.chat

import com.noresign.paboot.data.repository.AgentRepository
import com.noresign.paboot.data.repository.ChatRepository
import com.noresign.paboot.data.repository.WorkspaceRepository
import com.noresign.paboot.network.daemon.dto.AgentProfileDto
import com.noresign.paboot.network.daemon.dto.RoomCapacityDto
import com.noresign.paboot.network.daemon.dto.SessionAgentDto
import com.noresign.paboot.network.http.NetworkResult
import com.noresign.paboot.util.friendlyError
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * 房间 Bot 成员与工作区候选 Bot 的子控制器。
 *
 * 404 一律当成「这台 daemon 还没有这个功能」：静默关掉入口，不弹错误。
 */
class RoomAgentsController(
    private val scope: CoroutineScope,
    private val agentRepository: AgentRepository,
    private val chatRepository: ChatRepository,
    private val workspaceRepository: WorkspaceRepository,
    private val currentSessionId: () -> String?,
    private val initialWorkspaceId: () -> String?,
    private val onContextReset: (String) -> Unit,
) {

    data class State(
        val sessionAgents: List<SessionAgentDto> = emptyList(),
        val workspaceAgents: List<AgentProfileDto> = emptyList(),
        val supported: Boolean = false,
        val roomCapacity: RoomCapacityDto? = null,
        val error: String? = null,
    )

    private val _state = MutableStateFlow(State())
    val state = _state.asStateFlow()

    fun loadSessionAgents(sessionId: String) {
        scope.launch {
            when (val r = agentRepository.sessionAgents(sessionId)) {
                is NetworkResult.Success -> _state.update {
                    it.copy(
                        supported = true,
                        sessionAgents = r.data.agents,
                        roomCapacity = r.data.capacity,
                        error = null,
                    )
                }
                is NetworkResult.Error -> {
                    if (r.code == 404) {
                        _state.update {
                            it.copy(
                                supported = false,
                                sessionAgents = emptyList(),
                                roomCapacity = null,
                            )
                        }
                    } else {
                        _state.update { it.copy(error = r.message) }
                    }
                }
            }
        }
    }

    /** 工作区里可选的 agent（新建会话选人 / 添加成员）。 */
    fun loadWorkspaceAgents(workspaceId: String) {
        scope.launch {
            when (val r = agentRepository.listByWorkspace(workspaceId)) {
                is NetworkResult.Success -> _state.update {
                    it.copy(supported = true, workspaceAgents = r.data)
                }
                is NetworkResult.Error -> {
                    if (r.code != 404) _state.update { it.copy(error = r.message) }
                }
            }
        }
    }

    /**
     * 用当前会话所属工作区刷新候选 agent。
     * 已有会话从它自己的记录取；新会话用待发送时选定的工作区；都没有时回退默认工作区。
     */
    fun refreshWorkspaceAgents() {
        scope.launch {
            val id = currentSessionId()?.let { chatRepository.sessionDetail(it, limit = 1) }
                ?.let { if (it is NetworkResult.Success) it.data.session.workspaceId else null }
                ?: initialWorkspaceId()
                ?: (workspaceRepository.config() as? NetworkResult.Success)?.data?.defaultWorkspaceId
            if (id != null) loadWorkspaceAgents(id)
        }
    }

    fun addSessionAgent(agentId: String) {
        val id = currentSessionId() ?: return
        scope.launch {
            when (val r = agentRepository.addToSession(id, agentId)) {
                is NetworkResult.Success -> loadSessionAgents(id)
                is NetworkResult.Error -> _state.update { it.copy(error = friendlyError(r)) }
            }
        }
    }

    fun removeSessionAgent(agentId: String) {
        val id = currentSessionId() ?: return
        scope.launch {
            when (val r = agentRepository.removeFromSession(id, agentId)) {
                is NetworkResult.Success -> loadSessionAgents(id)
                is NetworkResult.Error -> _state.update { it.copy(error = friendlyError(r)) }
            }
        }
    }

    /** 清空某个 agent 在本会话的上下文（不可恢复地删除 runtime 侧会话记录）。 */
    fun resetAgentContext(agentId: String) {
        val id = currentSessionId() ?: return
        scope.launch {
            when (val r = agentRepository.resetContext(id, agentId)) {
                is NetworkResult.Success -> {
                    onContextReset(agentId)
                    loadSessionAgents(id)
                }
                is NetworkResult.Error -> {
                    val msg = when (r.apiCode) {
                        "run_in_progress" -> "该 Bot 正在回答，等它结束后再清空上下文"
                        else -> r.message
                    }
                    _state.update { it.copy(error = msg) }
                }
            }
        }
    }

    fun clearError() {
        _state.update { it.copy(error = null) }
    }

    /** 返回当前可 `@` 提及的 `(agentId, name)` 去重候选列表。 */
    fun mentionCandidates(): List<Pair<String, String>> = buildList {
        val seen = mutableSetOf<String>()
        val current = _state.value
        current.sessionAgents.forEach { if (seen.add(it.id)) add(it.id to it.name) }
        current.workspaceAgents.filter { it.enabled }.forEach { if (seen.add(it.id)) add(it.id to it.name) }
    }
}
