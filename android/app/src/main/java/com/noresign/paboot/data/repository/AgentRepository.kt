package com.noresign.paboot.data.repository

import com.noresign.paboot.network.daemon.dto.AgentProfileDetailDto
import com.noresign.paboot.network.daemon.dto.AgentProfileDto
import com.noresign.paboot.network.daemon.dto.AgentProfileRequest
import com.noresign.paboot.network.daemon.dto.SessionAgentsResponse
import com.noresign.paboot.network.http.NetworkResult
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * 会话里的 agent（可复用的助手定义）。
 *
 * 与 [MetaRepository.agents] 区分：那个列的是「后端插件的 runtime」，这个管的是
 * 「房间里干活的那个助手」——名字、简介、目录、权限上限，以及它在本会话的对话。
 *
 * 端点是新的（`/api/agent-profiles`），老 daemon 上会 404 —— 调用方据此把 agent 相关
 * 入口藏起来，而不是当成错误弹给用户。
 */
@Singleton
class AgentRepository @Inject constructor(
    private val apiProvider: DaemonApiProvider,
) {

    suspend fun listByWorkspace(
        workspaceId: String,
        includeDisabled: Boolean = false,
    ): NetworkResult<List<AgentProfileDto>> {
        val flag = if (includeDisabled) "1" else null
        return apiProvider.callApiMap({ it.workspaceAgents(workspaceId, flag) }) { it.agents }
    }

    suspend fun create(workspaceId: String, body: AgentProfileRequest): NetworkResult<AgentProfileDetailDto> =
        apiProvider.callApiMap({ it.createAgentProfile(workspaceId, body) }) { it.agent }

    suspend fun detail(agentId: String): NetworkResult<AgentProfileDetailDto> =
        apiProvider.callApiMap({ it.agentProfile(agentId) }) { it.agent }

    suspend fun update(agentId: String, body: AgentProfileRequest): NetworkResult<AgentProfileDetailDto> =
        apiProvider.callApiMap({ it.updateAgentProfile(agentId, body) }) { it.agent }

    /** 支持显式置空字段（如把 `historyRetentionDays` 设回 `null` 表示永久保留）。 */
    suspend fun updatePatch(agentId: String, body: JsonObject): NetworkResult<AgentProfileDetailDto> =
        apiProvider.callApiMap({ it.updateAgentProfilePatch(agentId, body) }) { it.agent }

    /** 删除 agent。是 leader 的会拿到 409 `leader_required`：主答固定，不能移除。 */
    suspend fun delete(agentId: String): NetworkResult<Unit> =
        apiProvider.callApiUnit { it.deleteAgentProfile(agentId) }

    suspend fun sessionAgents(sessionId: String): NetworkResult<SessionAgentsResponse> =
        apiProvider.callApi { it.sessionAgents(sessionId) }

    suspend fun addToSession(sessionId: String, agentId: String): NetworkResult<Unit> {
        val body = JsonObject(mapOf("agentId" to JsonPrimitive(agentId)))
        return apiProvider.callApiUnit { it.addSessionAgent(sessionId, body) }
    }

    suspend fun removeFromSession(sessionId: String, agentId: String): NetworkResult<Unit> =
        apiProvider.callApiUnit { it.removeSessionAgent(sessionId, agentId) }

    /**
     * 清空某个 agent 在本会话的上下文。
     *
     * 清 paboot 侧的 thread / transcript 绑定，daemon 随后在后台不可恢复地删除 runtime 侧的会话记录。
     * runtime 自己存的记忆（例如 Claude 的项目记忆）不在我们控制范围内，清空后仍会被 runtime 加载。
     */
    suspend fun resetContext(sessionId: String, agentId: String): NetworkResult<Unit> =
        apiProvider.callApiUnit { it.resetAgentContext(sessionId, agentId) }
}
