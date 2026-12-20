package com.noresign.paboot.data.repository

import com.noresign.paboot.network.daemon.PabootApi
import com.noresign.paboot.network.daemon.PabootClient
import com.noresign.paboot.data.local.SettingsStore
import com.noresign.paboot.network.http.NetworkResult
import com.noresign.paboot.network.http.safeApiCall
import com.noresign.paboot.network.daemon.dto.CreateSessionRequest
import com.noresign.paboot.network.daemon.dto.SessionDto
import com.noresign.paboot.network.daemon.dto.RenameRequest
import com.noresign.paboot.network.daemon.dto.SessionPermissionsResponse
import com.noresign.paboot.network.daemon.dto.UpdateSessionModelRequest
import com.noresign.paboot.network.daemon.dto.UpdateSessionPermissionsRequest

class SessionRepository(
    private val settings: SettingsStore = SettingsStore,
) {

    private fun api(): PabootApi? {
        val url = settings.baseUrl ?: return null
        val token = settings.token ?: return null
        return PabootClient.create(url, token)
    }

    suspend fun listSessions(workspaceId: String? = null): NetworkResult<List<SessionDto>> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return when (val r = safeApiCall { api.sessions(workspaceId) }) {
            is NetworkResult.Success -> NetworkResult.Success(r.data.sessions)
            is NetworkResult.Error -> r
        }
    }

    /** 打开或创建某个 Bot 在当前工作区的 1:1 常驻会话；daemon 保证唯一并复用已有记录。 */
    suspend fun openOrCreateDirectSession(
        workspaceId: String,
        directAgentId: String,
    ): NetworkResult<SessionDto> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        val body = CreateSessionRequest(
            workspaceId = workspaceId,
            agentId = directAgentId,
        )
        return when (val r = safeApiCall { api.createSession(body) }) {
            is NetworkResult.Success -> NetworkResult.Success(r.data.session)
            is NetworkResult.Error -> r
        }
    }

    suspend fun renameSession(id: String, title: String): NetworkResult<Unit> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return when (val r = safeApiCall { api.renameSession(id, RenameRequest(title)) }) {
            is NetworkResult.Success -> NetworkResult.Success(Unit)
            is NetworkResult.Error -> r
        }
    }

    suspend fun deleteSession(id: String): NetworkResult<Unit> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return when (val r = safeApiCall { api.deleteSession(id) }) {
            is NetworkResult.Success -> NetworkResult.Success(Unit)
            is NetworkResult.Error -> r
        }
    }

    /** 切换会话后续 run 使用的模型与参数；`null` 表示回到默认。 */
    suspend fun updateSessionModel(
        id: String,
        model: String?,
        modelParameters: Map<String, String>?,
    ): NetworkResult<SessionDto> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return when (
            val r = safeApiCall {
                api.updateSessionModel(id, UpdateSessionModelRequest(model, modelParameters))
            }
        ) {
            is NetworkResult.Success -> NetworkResult.Success(r.data.session)
            is NetworkResult.Error -> r
        }
    }

    suspend fun permissions(id: String): NetworkResult<SessionPermissionsResponse> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return safeApiCall { api.sessionPermissions(id) }
    }

    suspend fun updatePermissionMode(id: String, mode: String): NetworkResult<Unit> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return when (val r = safeApiCall { api.updateSessionPermissions(id, UpdateSessionPermissionsRequest(mode)) }) {
            is NetworkResult.Success -> NetworkResult.Success(Unit)
            is NetworkResult.Error -> r
        }
    }

    suspend fun deletePermissionGrant(id: String, toolName: String): NetworkResult<Unit> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return when (val r = safeApiCall { api.deletePermissionGrant(id, toolName) }) {
            is NetworkResult.Success -> NetworkResult.Success(Unit)
            is NetworkResult.Error -> r
        }
    }

    suspend fun clearSessionHistory(id: String): NetworkResult<Boolean> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return when (val r = safeApiCall { api.clearSessionHistory(id) }) {
            is NetworkResult.Success -> NetworkResult.Success(true)
            is NetworkResult.Error -> {
                // Backward compatibility with older daemons that predate `POST /clear-history`.
                if (r.code == 404) {
                    when (val del = safeApiCall { api.deleteSession(id) }) {
                        is NetworkResult.Success -> NetworkResult.Success(false)
                        is NetworkResult.Error -> del
                    }
                } else {
                    r
                }
            }
        }
    }

    suspend fun deletePermissionGrants(id: String): NetworkResult<Unit> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return when (val r = safeApiCall { api.deletePermissionGrants(id) }) {
            is NetworkResult.Success -> NetworkResult.Success(Unit)
            is NetworkResult.Error -> r
        }
    }
}
