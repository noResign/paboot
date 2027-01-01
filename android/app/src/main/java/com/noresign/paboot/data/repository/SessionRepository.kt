package com.noresign.paboot.data.repository

import com.noresign.paboot.network.daemon.dto.CreateSessionRequest
import com.noresign.paboot.network.daemon.dto.RenameRequest
import com.noresign.paboot.network.daemon.dto.SessionDto
import com.noresign.paboot.network.daemon.dto.SessionPermissionsResponse
import com.noresign.paboot.network.daemon.dto.UpdateSessionModelRequest
import com.noresign.paboot.network.daemon.dto.UpdateSessionPermissionsRequest
import com.noresign.paboot.network.http.NetworkResult
import javax.inject.Inject
import javax.inject.Singleton

@Singleton
class SessionRepository @Inject constructor(
    private val apiProvider: DaemonApiProvider,
) {

    suspend fun listSessions(workspaceId: String? = null): NetworkResult<List<SessionDto>> =
        apiProvider.callApiMap({ it.sessions(workspaceId) }) { it.sessions }

    /** 打开或创建某个 Bot 在当前工作区的 1:1 常驻会话；daemon 保证唯一并复用已有记录。 */
    suspend fun openOrCreateDirectSession(
        workspaceId: String,
        directAgentId: String,
    ): NetworkResult<SessionDto> {
        val body = CreateSessionRequest(
            workspaceId = workspaceId,
            agentId = directAgentId,
        )
        return apiProvider.callApiMap({ it.createSession(body) }) { it.session }
    }

    suspend fun renameSession(id: String, title: String): NetworkResult<Unit> =
        apiProvider.callApiUnit { it.renameSession(id, RenameRequest(title)) }

    suspend fun deleteSession(id: String): NetworkResult<Unit> =
        apiProvider.callApiUnit { it.deleteSession(id) }

    /** 切换会话后续 run 使用的模型与参数；`null` 表示回到默认。 */
    suspend fun updateSessionModel(
        id: String,
        model: String?,
        modelParameters: Map<String, String>?,
    ): NetworkResult<SessionDto> = apiProvider.callApiMap(
        { it.updateSessionModel(id, UpdateSessionModelRequest(model, modelParameters)) },
    ) { it.session }

    suspend fun permissions(id: String): NetworkResult<SessionPermissionsResponse> =
        apiProvider.callApi { it.sessionPermissions(id) }

    suspend fun updatePermissionMode(id: String, mode: String): NetworkResult<Unit> =
        apiProvider.callApiUnit { it.updateSessionPermissions(id, UpdateSessionPermissionsRequest(mode)) }

    suspend fun deletePermissionGrant(id: String, toolName: String): NetworkResult<Unit> =
        apiProvider.callApiUnit { it.deletePermissionGrant(id, toolName) }

    suspend fun clearSessionHistory(id: String): NetworkResult<Boolean> =
        when (val r = apiProvider.callApi { it.clearSessionHistory(id) }) {
            is NetworkResult.Success -> NetworkResult.Success(true)
            is NetworkResult.Error -> {
                if (r.code == 404) {
                    apiProvider.callApiMap({ it.deleteSession(id) }) { false }
                } else {
                    r
                }
            }
        }

    suspend fun deletePermissionGrants(id: String): NetworkResult<Unit> =
        apiProvider.callApiUnit { it.deletePermissionGrants(id) }
}
