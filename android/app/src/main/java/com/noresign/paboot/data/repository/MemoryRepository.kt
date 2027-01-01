package com.noresign.paboot.data.repository

import com.noresign.paboot.network.daemon.dto.AgentProfileDto
import com.noresign.paboot.network.daemon.dto.MemoryBriefDto
import com.noresign.paboot.network.daemon.dto.MemoryEpisodeDto
import com.noresign.paboot.network.daemon.dto.MemoryItemDto
import com.noresign.paboot.network.daemon.dto.MemoryStatusDto
import com.noresign.paboot.network.daemon.dto.UpdateMemoryItemRequest
import com.noresign.paboot.network.daemon.dto.WorkspaceMemoryDto
import com.noresign.paboot.network.http.NetworkResult
import javax.inject.Inject
import javax.inject.Singleton

/** Memory v2：记忆列表、L1 核心画像预览、L3 会话足迹，以及编辑确认 / 忘记。工作区开关留在桌面端。 */
@Singleton
class MemoryRepository @Inject constructor(
    private val apiProvider: DaemonApiProvider,
) {

    suspend fun list(workspaceId: String): NetworkResult<List<MemoryItemDto>> =
        apiProvider.callApiMap({ it.memoryItems(scope(workspaceId)) }) { it.items }

    suspend fun status(workspaceId: String): NetworkResult<MemoryStatusDto> =
        apiProvider.callApi { it.memoryStatus(scope(workspaceId)) }

    suspend fun settings(workspaceId: String): NetworkResult<WorkspaceMemoryDto> =
        apiProvider.callApi { it.workspaceMemory(workspaceId) }

    suspend fun brief(workspaceId: String, agentId: String? = null): NetworkResult<MemoryBriefDto> =
        apiProvider.callApi { it.memoryBrief(scope(workspaceId), agentId) }

    suspend fun localBots(workspaceId: String): NetworkResult<List<AgentProfileDto>> =
        apiProvider.callApiMap({ it.workspaceAgents(workspaceId, includeDisabled = "1") }) { res ->
            res.agents.filter { it.kind != "peer" }
        }

    suspend fun episodes(workspaceId: String): NetworkResult<List<MemoryEpisodeDto>> =
        apiProvider.callApiMap({ it.memoryEpisodes(scope(workspaceId)) }) { it.episodes }

    suspend fun update(
        workspaceId: String,
        id: String,
        content: String,
        keywords: List<String>,
    ): NetworkResult<MemoryItemDto> = when (
        val r = apiProvider.callApi {
            it.updateMemoryItem(
                id,
                scope(workspaceId),
                UpdateMemoryItemRequest(
                    content = content.trim(),
                    keywords = keywords,
                ),
            )
        }
    ) {
        is NetworkResult.Success -> r.data.item?.let { NetworkResult.Success(it) }
            ?: NetworkResult.Error(-2, "daemon 未返回记忆")
        is NetworkResult.Error -> r
    }

    suspend fun forget(workspaceId: String, id: String): NetworkResult<Unit> =
        apiProvider.callApiUnit { it.forgetMemoryItem(id, scope(workspaceId)) }

    private fun scope(workspaceId: String): String = "workspace:$workspaceId"
}
