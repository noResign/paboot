package com.noresign.paboot.network.daemon.dto

import kotlinx.serialization.Serializable

// Mirrors daemon/src/types/api.ts — global todos. Every field is defaulted so a
// newer daemon that adds fields still decodes on an older client.

@Serializable
data class TodoSubtaskDto(
    val id: String = "",
    val title: String = "",
    val done: Boolean = false,
)

@Serializable
data class TodoDto(
    val id: String = "",
    val title: String = "",
    val dueAt: Long? = null,
    /** none | low | medium | high */
    val priority: String = "none",
    /** open | done */
    val status: String = "open",
    /** user | ai */
    val source: String = "user",
    /** Origin workspace; null = untagged/personal. */
    val workspaceId: String? = null,
    val sourceSessionId: String? = null,
    val tags: List<String> = emptyList(),
    val subtasks: List<TodoSubtaskDto> = emptyList(),
    val completedAt: Long? = null,
    val createdAt: Long = 0,
    val updatedAt: Long = 0,
)

@Serializable
data class TodosResponse(val todos: List<TodoDto> = emptyList())

@Serializable
data class TodoTagsResponse(val tags: List<String> = emptyList())

@Serializable
data class TodoResponse(val todo: TodoDto = TodoDto())
