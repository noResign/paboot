package com.noresign.paboot.data.repository

import com.noresign.paboot.data.local.SettingsStore
import com.noresign.paboot.network.daemon.PabootApi
import com.noresign.paboot.network.daemon.PabootClient
import com.noresign.paboot.network.daemon.dto.AgentProfileDto
import com.noresign.paboot.network.daemon.dto.MemoryBriefDto
import com.noresign.paboot.network.daemon.dto.MemoryEpisodeDto
import com.noresign.paboot.network.daemon.dto.MemoryItemDto
import com.noresign.paboot.network.daemon.dto.MemoryStatusDto
import com.noresign.paboot.network.daemon.dto.UpdateMemoryItemRequest
import com.noresign.paboot.network.daemon.dto.WorkspaceMemoryDto
import com.noresign.paboot.network.http.NetworkResult
import com.noresign.paboot.network.http.safeApiCall

/** Memory v2：记忆列表、L1 核心画像预览、L3 会话足迹，以及编辑确认 / 忘记。工作区开关留在桌面端。 */
class MemoryRepository(
    private val settings: SettingsStore = SettingsStore,
) {

    private fun api(): PabootApi? {
        val url = settings.baseUrl ?: return null
        val token = settings.token ?: return null
        return PabootClient.create(url, token)
    }

    suspend fun list(workspaceId: String): NetworkResult<List<MemoryItemDto>> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return when (val r = safeApiCall { api.memoryItems(scope(workspaceId)) }) {
            is NetworkResult.Success -> NetworkResult.Success(r.data.items)
            is NetworkResult.Error -> r
        }
    }

    suspend fun status(workspaceId: String): NetworkResult<MemoryStatusDto> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return safeApiCall { api.memoryStatus(scope(workspaceId)) }
    }

    suspend fun settings(workspaceId: String): NetworkResult<WorkspaceMemoryDto> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return safeApiCall { api.workspaceMemory(workspaceId) }
    }

    suspend fun brief(workspaceId: String, agentId: String? = null): NetworkResult<MemoryBriefDto> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return safeApiCall { api.memoryBrief(scope(workspaceId), agentId) }
    }

    suspend fun localBots(workspaceId: String): NetworkResult<List<AgentProfileDto>> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return when (val r = safeApiCall { api.workspaceAgents(workspaceId, includeDisabled = "1") }) {
            is NetworkResult.Success -> NetworkResult.Success(r.data.agents.filter { it.kind != "peer" })
            is NetworkResult.Error -> r
        }
    }

    suspend fun episodes(workspaceId: String): NetworkResult<List<MemoryEpisodeDto>> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return when (val r = safeApiCall { api.memoryEpisodes(scope(workspaceId)) }) {
            is NetworkResult.Success -> NetworkResult.Success(r.data.episodes)
            is NetworkResult.Error -> r
        }
    }

    suspend fun update(
        workspaceId: String,
        id: String,
        content: String,
        keywords: List<String>,
    ): NetworkResult<MemoryItemDto> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return when (
            val r = safeApiCall {
                api.updateMemoryItem(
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
    }

    suspend fun forget(workspaceId: String, id: String): NetworkResult<Unit> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return when (val r = safeApiCall { api.forgetMemoryItem(id, scope(workspaceId)) }) {
            is NetworkResult.Success -> NetworkResult.Success(Unit)
            is NetworkResult.Error -> r
        }
    }

    private fun scope(workspaceId: String): String = "workspace:$workspaceId"
}
