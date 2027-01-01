package com.noresign.paboot.data.repository

import com.noresign.paboot.network.daemon.ChatStreamEvent
import com.noresign.paboot.network.daemon.PabootStream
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
import com.noresign.paboot.network.daemon.dto.SessionDetailResponse
import com.noresign.paboot.network.daemon.dto.SessionMessagesPageResponse
import com.noresign.paboot.network.daemon.dto.SessionOverviewDeleteResponse
import com.noresign.paboot.network.daemon.dto.SessionOverviewItemMutationResponse
import com.noresign.paboot.network.daemon.dto.SessionOverviewResponse
import com.noresign.paboot.network.daemon.dto.TurnDispatchDto
import com.noresign.paboot.network.daemon.dto.UpdateSessionOverviewItemRequest
import com.noresign.paboot.network.http.NetworkResult
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.serialization.json.JsonElement

@Singleton
class ChatRepository @Inject constructor(
    private val apiProvider: DaemonApiProvider,
    private val stream: PabootStream,
) {

    fun runStream(runId: String, after: Long? = null): Flow<ChatStreamEvent> {
        val creds = apiProvider.credentials() ?: return flowOf(ChatStreamEvent.Failed(ERROR_NOT_CONFIGURED))
        return stream.streamRun(creds.baseUrl, creds.token, runId, after)
    }

    /** 房间多路复用流：接收会话内所有助手帧与跨端 `user_message`。 */
    fun roomStream(sessionId: String, after: Long? = null): Flow<ChatStreamEvent> {
        val creds = apiProvider.credentials() ?: return flowOf(ChatStreamEvent.Failed(ERROR_NOT_CONFIGURED))
        return stream.roomStream(creds.baseUrl, creds.token, sessionId, after)
    }

    suspend fun createSession(body: CreateSessionRequest): NetworkResult<CreateSessionResponse> =
        apiProvider.callApi { it.createSession(body) }

    suspend fun createTurn(sessionId: String, body: CreateTurnRequest): NetworkResult<TurnDispatchDto> =
        apiProvider.callApi { it.createTurn(sessionId, body) }

    suspend fun cancelSession(sessionId: String): NetworkResult<Unit> =
        apiProvider.callApiUnit { it.cancelSession(sessionId) }

    /** 会话级提示流：别的端开始的 run、标题变化。不持久化，重连以 state 快照为准。 */
    fun sessionEvents(sessionId: String): Flow<SessionWatchEvent> {
        val creds = apiProvider.credentials() ?: return flowOf(SessionWatchEvent.Failed(ERROR_NOT_CONFIGURED))
        return stream.sessionEvents(creds.baseUrl, creds.token, sessionId)
    }

    suspend fun sessionDetail(id: String, limit: Int? = null): NetworkResult<SessionDetailResponse> =
        apiProvider.callApi { it.session(id, limit) }

    suspend fun sessionMessages(
        id: String,
        beforeSeq: Long? = null,
        limit: Int? = null,
    ): NetworkResult<SessionMessagesPageResponse> =
        apiProvider.callApi { it.sessionMessages(id, beforeSeq, limit) }

    suspend fun runEvents(runId: String, after: Long? = null): NetworkResult<EventsResponse> =
        apiProvider.callApi { it.runEvents(runId, after) }

    suspend fun runEventsBatch(runIds: List<String>): NetworkResult<BatchRunEventsResponse> =
        apiProvider.callApi { it.runEventsBatch(BatchRunEventsRequest(runIds)) }

    /**
     * daemon **内存态**里这个 run 是否仍在运行（`GET /api/runs`）。
     *
     * 用来区分两种「流断了」：run 还活着（继续重连）／run 已消失（收口）——后者覆盖正常结束、
     * daemon 重启、被空闲看门狗取消三种情况。
     *
     * 返回 `null` 表示查询本身失败（断网 / daemon 不可达），此时没有判断依据，调用方应继续重试。
     */
    suspend fun isRunActive(runId: String): Boolean? =
        when (val r = apiProvider.callApi { it.runs() }) {
            is NetworkResult.Success -> r.data.runs.any { it.id == runId }
            is NetworkResult.Error -> null
        }

    suspend fun decidePermission(
        permissionId: String,
        decision: String,
        reason: String? = null,
        response: JsonElement? = null,
    ): NetworkResult<Unit> = apiProvider.callApiUnit {
        it.decidePermission(permissionId, PermissionDecisionRequest(decision, reason, response))
    }

    suspend fun sessionOverview(sessionId: String): NetworkResult<SessionOverviewResponse> =
        apiProvider.callApi { it.sessionOverview(sessionId) }

    suspend fun addSessionOverviewItem(
        sessionId: String,
        content: String,
    ): NetworkResult<SessionOverviewItemMutationResponse> = apiProvider.callApi {
        it.addSessionOverviewItem(sessionId, CreateSessionOverviewItemRequest(content))
    }

    suspend fun updateSessionOverviewItem(
        sessionId: String,
        itemId: String,
        content: String,
    ): NetworkResult<SessionOverviewItemMutationResponse> = apiProvider.callApi {
        it.updateSessionOverviewItem(sessionId, itemId, UpdateSessionOverviewItemRequest(content))
    }

    suspend fun deleteSessionOverviewItem(
        sessionId: String,
        itemId: String,
    ): NetworkResult<SessionOverviewDeleteResponse> =
        apiProvider.callApi { it.deleteSessionOverviewItem(sessionId, itemId) }

    suspend fun organizeSessionOverview(sessionId: String): NetworkResult<OrganizeSessionOverviewResponse> =
        apiProvider.callApi { it.organizeSessionOverview(sessionId) }

    suspend fun cancelRun(runId: String): NetworkResult<Unit> =
        apiProvider.callApiUnit { it.cancelRun(runId) }

    suspend fun setSessionMemoryMode(sessionId: String, mode: String): NetworkResult<Unit> =
        apiProvider.callApiUnit {
            it.setMemorySessionMode(MemorySessionModeRequest(sessionId = sessionId, mode = mode))
        }
}
