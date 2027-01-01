package com.noresign.paboot.data.repository

import com.noresign.paboot.network.daemon.PabootClient
import com.noresign.paboot.data.local.SettingsStore
import com.noresign.paboot.network.daemon.PabootStream
import com.noresign.paboot.network.daemon.ChatStreamEvent
import com.noresign.paboot.network.daemon.SessionWatchEvent
import com.noresign.paboot.network.daemon.dto.BatchRunEventsRequest
import com.noresign.paboot.network.daemon.dto.BatchRunEventsResponse
import com.noresign.paboot.network.daemon.dto.CreateSessionOverviewItemRequest
import com.noresign.paboot.network.daemon.dto.CreateSessionRequest
import com.noresign.paboot.network.daemon.dto.CreateSessionResponse
import com.noresign.paboot.network.daemon.dto.CreateTurnRequest
import com.noresign.paboot.network.daemon.dto.EventsResponse
import com.noresign.paboot.network.daemon.dto.MemorySessionModeRequest
import com.noresign.paboot.network.daemon.dto.OrganizeSessionOverviewResponse
import com.noresign.paboot.network.daemon.dto.PermissionDecisionRequest
import com.noresign.paboot.network.daemon.dto.SessionOverviewDeleteResponse
import com.noresign.paboot.network.daemon.dto.SessionOverviewItemMutationResponse
import com.noresign.paboot.network.daemon.dto.SessionOverviewResponse
import com.noresign.paboot.network.daemon.dto.UpdateSessionOverviewItemRequest
import com.noresign.paboot.network.http.NetworkResult
import com.noresign.paboot.network.http.safeApiCall
import com.noresign.paboot.network.daemon.dto.SessionDetailResponse
import com.noresign.paboot.network.daemon.dto.SessionMessagesPageResponse
import com.noresign.paboot.network.daemon.dto.TurnDispatchDto
import kotlinx.serialization.json.JsonElement
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flowOf

class ChatRepository(
    private val settings: SettingsStore = SettingsStore,
    private val stream: PabootStream = PabootStream.default,
) {

    private fun api() = settings.baseUrl?.let { url ->
        settings.token?.let { token -> PabootClient.create(url, token) }
    }

    fun runStream(runId: String, after: Long? = null): Flow<ChatStreamEvent> {
        val url = settings.baseUrl ?: return flowOf(ChatStreamEvent.Failed("未配置连接"))
        val token = settings.token ?: return flowOf(ChatStreamEvent.Failed("未配置连接"))
        return stream.streamRun(url, token, runId, after)
    }

    /** 房间多路复用流：接收会话内所有助手帧与跨端 `user_message`。 */
    fun roomStream(sessionId: String, after: Long? = null): Flow<ChatStreamEvent> {
        val url = settings.baseUrl ?: return flowOf(ChatStreamEvent.Failed("未配置连接"))
        val token = settings.token ?: return flowOf(ChatStreamEvent.Failed("未配置连接"))
        return stream.roomStream(url, token, sessionId, after)
    }

    suspend fun createSession(body: CreateSessionRequest): NetworkResult<CreateSessionResponse> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return safeApiCall { api.createSession(body) }
    }

    suspend fun createTurn(sessionId: String, body: CreateTurnRequest): NetworkResult<TurnDispatchDto> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return safeApiCall { api.createTurn(sessionId, body) }
    }

    suspend fun cancelSession(sessionId: String): NetworkResult<Unit> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return when (val r = safeApiCall { api.cancelSession(sessionId) }) {
            is NetworkResult.Success -> NetworkResult.Success(Unit)
            is NetworkResult.Error -> r
        }
    }

    /** 会话级提示流：别的端开始的 run、标题变化。不持久化，重连以 state 快照为准。 */
    fun sessionEvents(sessionId: String): Flow<SessionWatchEvent> {
        val url = settings.baseUrl ?: return flowOf(SessionWatchEvent.Failed("未配置连接"))
        val token = settings.token ?: return flowOf(SessionWatchEvent.Failed("未配置连接"))
        return stream.sessionEvents(url, token, sessionId)
    }

    suspend fun sessionDetail(id: String, limit: Int? = null): NetworkResult<SessionDetailResponse> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return safeApiCall { api.session(id, limit) }
    }

    suspend fun sessionMessages(
        id: String,
        beforeSeq: Long? = null,
        limit: Int? = null,
    ): NetworkResult<SessionMessagesPageResponse> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return safeApiCall { api.sessionMessages(id, beforeSeq, limit) }
    }

    suspend fun runEvents(runId: String, after: Long? = null): NetworkResult<EventsResponse> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return safeApiCall { api.runEvents(runId, after) }
    }

    suspend fun runEventsBatch(runIds: List<String>): NetworkResult<BatchRunEventsResponse> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return safeApiCall { api.runEventsBatch(BatchRunEventsRequest(runIds)) }
    }

    /**
     * daemon **内存态**里这个 run 是否仍在运行（`GET /api/runs`）。
     *
     * 用来区分两种「流断了」：run 还活着（继续重连）／run 已消失（收口）——后者覆盖正常结束、
     * daemon 重启、被空闲看门狗取消三种情况。
     *
     * 返回 `null` 表示查询本身失败（断网 / daemon 不可达），此时没有判断依据，调用方应继续重试。
     */
    suspend fun isRunActive(runId: String): Boolean? {
        val api = api() ?: return null
        return when (val r = safeApiCall { api.runs() }) {
            is NetworkResult.Success -> r.data.runs.any { it.id == runId }
            is NetworkResult.Error -> null
        }
    }

    suspend fun decidePermission(permissionId: String, decision: String, reason: String? = null, response: JsonElement? = null): NetworkResult<Unit> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return when (val r = safeApiCall { api.decidePermission(permissionId, PermissionDecisionRequest(decision, reason, response)) }) {
            is NetworkResult.Success -> NetworkResult.Success(Unit)
            is NetworkResult.Error -> r
        }
    }

    suspend fun sessionOverview(sessionId: String): NetworkResult<SessionOverviewResponse> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return safeApiCall { api.sessionOverview(sessionId) }
    }

    suspend fun addSessionOverviewItem(
        sessionId: String,
        content: String,
    ): NetworkResult<SessionOverviewItemMutationResponse> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return safeApiCall {
            api.addSessionOverviewItem(sessionId, CreateSessionOverviewItemRequest(content))
        }
    }

    suspend fun updateSessionOverviewItem(
        sessionId: String,
        itemId: String,
        content: String,
    ): NetworkResult<SessionOverviewItemMutationResponse> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return safeApiCall {
            api.updateSessionOverviewItem(sessionId, itemId, UpdateSessionOverviewItemRequest(content))
        }
    }

    suspend fun deleteSessionOverviewItem(
        sessionId: String,
        itemId: String,
    ): NetworkResult<SessionOverviewDeleteResponse> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return safeApiCall { api.deleteSessionOverviewItem(sessionId, itemId) }
    }

    suspend fun organizeSessionOverview(sessionId: String): NetworkResult<OrganizeSessionOverviewResponse> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return safeApiCall { api.organizeSessionOverview(sessionId) }
    }

    suspend fun cancelRun(runId: String): NetworkResult<Unit> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return when (val r = safeApiCall { api.cancelRun(runId) }) {
            is NetworkResult.Success -> NetworkResult.Success(Unit)
            is NetworkResult.Error -> r
        }
    }

    suspend fun setSessionMemoryMode(sessionId: String, mode: String): NetworkResult<Unit> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return when (
            val r = safeApiCall {
                api.setMemorySessionMode(MemorySessionModeRequest(sessionId = sessionId, mode = mode))
            }
        ) {
            is NetworkResult.Success -> NetworkResult.Success(Unit)
            is NetworkResult.Error -> r
        }
    }
}
