package com.noresign.paboot.data.repository

import com.noresign.paboot.model.task.TaskDraft
import com.noresign.paboot.network.daemon.dto.ScheduledTaskDetailResponse
import com.noresign.paboot.network.daemon.dto.ScheduledTaskDto
import com.noresign.paboot.network.daemon.dto.TaskConfigSessionResponse
import com.noresign.paboot.network.http.NetworkResult
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

@Singleton
class ScheduledTaskRepository @Inject constructor(
    private val apiProvider: DaemonApiProvider,
) {

    suspend fun list(
        workspaceId: String?,
        sessionId: String? = null,
    ): NetworkResult<List<ScheduledTaskDto>> =
        apiProvider.callApiMap({ it.scheduledTasks(workspaceId, sessionId) }) { it.tasks }

    suspend fun detail(id: String): NetworkResult<ScheduledTaskDetailResponse> =
        apiProvider.callApi { it.scheduledTask(id) }

    suspend fun startConfigSession(workspaceId: String?): NetworkResult<TaskConfigSessionResponse> {
        val body = buildJsonObject {
            workspaceId?.let { put("workspaceId", it) }
        }
        return apiProvider.callApi { it.startTaskConfigSession(body) }
    }

    suspend fun update(
        id: String,
        draft: TaskDraft,
        scheduleEditable: Boolean,
        retarget: Boolean = false,
    ): NetworkResult<ScheduledTaskDto> {
        val body = buildJsonObject {
            put("name", draft.name)
            if (draft.type == "command") put("command", draft.command) else put("prompt", draft.prompt)
            if (scheduleEditable) put("schedule", scheduleJson(draft))
            // Only when the binding actually changed; omitted means "leave it".
            if (retarget) {
                putJsonObject("target") {
                    val sessionId = draft.sessionId
                    if (sessionId != null) {
                        put("mode", "existing")
                        put("sessionId", sessionId)
                    } else {
                        put("mode", "new")
                    }
                }
            }
        }
        return apiProvider.callApiMap({ it.updateScheduledTask(id, body) }) { it.task }
    }

    suspend fun setEnabled(id: String, enabled: Boolean): NetworkResult<Unit> {
        val body = buildJsonObject { put("enabled", enabled) }
        return apiProvider.callApiUnit { it.updateScheduledTask(id, body) }
    }

    suspend fun runNow(id: String): NetworkResult<Unit> =
        apiProvider.callApiUnit { it.runScheduledTaskNow(id) }

    suspend fun delete(id: String): NetworkResult<Unit> =
        apiProvider.callApiUnit { it.deleteScheduledTask(id) }

    /**
     * Only the fields that belong to the chosen preset are emitted: the daemon
     * treats the presence of `cron` as "raw expression", so a null `cron` would
     * select the wrong branch.
     */
    private fun scheduleJson(draft: TaskDraft): JsonObject = buildJsonObject {
        put("preset", draft.preset)
        when (draft.preset) {
            "every_minutes", "every_hours" -> put("every", draft.every)
            "weekly" -> {
                put("time", draft.time)
                putJsonArray("days") { draft.days.forEach { add(it) } }
            }
            else -> put("time", draft.time)
        }
    }
}
