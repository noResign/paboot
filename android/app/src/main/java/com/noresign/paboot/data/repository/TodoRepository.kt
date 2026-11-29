package com.noresign.paboot.data.repository

import com.noresign.paboot.data.local.SettingsStore
import com.noresign.paboot.network.daemon.PabootApi
import com.noresign.paboot.network.daemon.PabootClient
import com.noresign.paboot.network.daemon.dto.TodoDto
import com.noresign.paboot.network.http.NetworkResult
import com.noresign.paboot.network.http.safeApiCall
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/**
 * Global todos are one shared list across every workspace; there is no
 * workspace scope on reads. Origin workspace is only an attribute of an item.
 */
class TodoRepository(
    private val settings: SettingsStore = SettingsStore,
) {

    private fun api(): PabootApi? {
        val url = settings.baseUrl ?: return null
        val token = settings.token ?: return null
        return PabootClient.create(url, token)
    }

    suspend fun list(status: String? = "all"): NetworkResult<List<TodoDto>> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return when (val r = safeApiCall { api.todos(status = status) }) {
            is NetworkResult.Success -> NetworkResult.Success(r.data.todos)
            is NetworkResult.Error -> r
        }
    }

    suspend fun create(
        title: String,
        priority: String = "none",
        dueAt: Long? = null,
        workspaceId: String? = null,
        tags: List<String> = emptyList(),
        subtasks: List<String> = emptyList(),
    ): NetworkResult<TodoDto> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        val body = buildJsonObject {
            put("title", title)
            put("priority", priority)
            dueAt?.let { put("dueAt", it) }
            workspaceId?.let { put("workspaceId", it) }
            if (tags.isNotEmpty()) putJsonArray("tags") { tags.forEach { add(it) } }
            if (subtasks.isNotEmpty()) putJsonArray("subtasks") { subtasks.forEach { add(it) } }
        }
        return unwrap(safeApiCall { api.createTodo(body) })
    }

    suspend fun update(id: String, body: JsonObject): NetworkResult<TodoDto> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return unwrap(safeApiCall { api.updateTodo(id, body) })
    }

    suspend fun setStatus(id: String, done: Boolean): NetworkResult<TodoDto> =
        update(id, buildJsonObject { put("status", if (done) "done" else "open") })

    suspend fun delete(id: String): NetworkResult<Unit> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return when (val r = safeApiCall { api.deleteTodo(id) }) {
            is NetworkResult.Success -> NetworkResult.Success(Unit)
            is NetworkResult.Error -> r
        }
    }

    suspend fun addSubtask(id: String, title: String): NetworkResult<TodoDto> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return unwrap(safeApiCall { api.addTodoSubtask(id, buildJsonObject { put("title", title) }) })
    }

    suspend fun toggleSubtask(id: String, subtaskId: String, done: Boolean): NetworkResult<TodoDto> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return unwrap(
            safeApiCall {
                api.updateTodoSubtask(id, subtaskId, buildJsonObject { put("done", done) })
            },
        )
    }

    suspend fun deleteSubtask(id: String, subtaskId: String): NetworkResult<TodoDto> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return unwrap(safeApiCall { api.deleteTodoSubtask(id, subtaskId) })
    }

    private fun unwrap(result: NetworkResult<com.noresign.paboot.network.daemon.dto.TodoResponse>): NetworkResult<TodoDto> =
        when (result) {
            is NetworkResult.Success -> NetworkResult.Success(result.data.todo)
            is NetworkResult.Error -> result
        }
}
