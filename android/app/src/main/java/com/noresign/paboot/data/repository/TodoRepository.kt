package com.noresign.paboot.data.repository

import com.noresign.paboot.network.daemon.dto.TodoDto
import com.noresign.paboot.network.http.NetworkResult
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/**
 * Global todos are one shared list across every workspace; there is no
 * workspace scope on reads. Origin workspace is only an attribute of an item.
 */
@Singleton
class TodoRepository @Inject constructor(
    private val apiProvider: DaemonApiProvider,
) {

    suspend fun list(status: String? = "all"): NetworkResult<List<TodoDto>> =
        apiProvider.callApiMap({ it.todos(status = status) }) { it.todos }

    suspend fun create(
        title: String,
        priority: String = "none",
        dueAt: Long? = null,
        workspaceId: String? = null,
        tags: List<String> = emptyList(),
        subtasks: List<String> = emptyList(),
    ): NetworkResult<TodoDto> {
        val body = buildJsonObject {
            put("title", title)
            put("priority", priority)
            dueAt?.let { put("dueAt", it) }
            workspaceId?.let { put("workspaceId", it) }
            if (tags.isNotEmpty()) putJsonArray("tags") { tags.forEach { add(it) } }
            if (subtasks.isNotEmpty()) putJsonArray("subtasks") { subtasks.forEach { add(it) } }
        }
        return apiProvider.callApiMap({ it.createTodo(body) }) { it.todo }
    }

    suspend fun update(id: String, body: JsonObject): NetworkResult<TodoDto> =
        apiProvider.callApiMap({ it.updateTodo(id, body) }) { it.todo }

    suspend fun setStatus(id: String, done: Boolean): NetworkResult<TodoDto> =
        update(id, buildJsonObject { put("status", if (done) "done" else "open") })

    suspend fun delete(id: String): NetworkResult<Unit> =
        apiProvider.callApiUnit { it.deleteTodo(id) }

    suspend fun addSubtask(id: String, title: String): NetworkResult<TodoDto> =
        apiProvider.callApiMap({ it.addTodoSubtask(id, buildJsonObject { put("title", title) }) }) { it.todo }

    suspend fun toggleSubtask(id: String, subtaskId: String, done: Boolean): NetworkResult<TodoDto> =
        apiProvider.callApiMap(
            { it.updateTodoSubtask(id, subtaskId, buildJsonObject { put("done", done) }) },
        ) { it.todo }

    suspend fun deleteSubtask(id: String, subtaskId: String): NetworkResult<TodoDto> =
        apiProvider.callApiMap({ it.deleteTodoSubtask(id, subtaskId) }) { it.todo }
}
