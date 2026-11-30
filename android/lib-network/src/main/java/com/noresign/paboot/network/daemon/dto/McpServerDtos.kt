package com.noresign.paboot.network.daemon.dto

import kotlinx.serialization.Serializable

/** 用户自定义 MCP server。与 `daemon/src/types/api.ts` 对齐。 */

/** 列表项：env / header 的值不下发，只给键名。 */
@Serializable
data class McpServerDto(
    val id: String,
    val name: String,
    val transport: String = "stdio",
    val command: String? = null,
    val args: List<String> = emptyList(),
    val envKeys: List<String> = emptyList(),
    val url: String? = null,
    val headerKeys: List<String> = emptyList(),
    val enabled: Boolean = true,
    val createdAt: Long = 0,
    val updatedAt: Long = 0,
)

@Serializable
data class McpServersResponse(
    val servers: List<McpServerDto> = emptyList(),
)

/** 编辑态：包含 env / header 的值。 */
@Serializable
data class McpServerDetailDto(
    val id: String,
    val name: String,
    val transport: String = "stdio",
    val command: String? = null,
    val args: List<String> = emptyList(),
    val envKeys: List<String> = emptyList(),
    val env: Map<String, String> = emptyMap(),
    val url: String? = null,
    val headerKeys: List<String> = emptyList(),
    val headers: Map<String, String> = emptyMap(),
    val enabled: Boolean = true,
    val createdAt: Long = 0,
    val updatedAt: Long = 0,
)

@Serializable
data class McpServerResponse(
    val server: McpServerDetailDto,
)

@Serializable
data class McpServerRequest(
    val name: String,
    val transport: String,
    val command: String? = null,
    val args: List<String>? = null,
    val env: Map<String, String>? = null,
    val url: String? = null,
    val headers: Map<String, String>? = null,
    val enabled: Boolean? = null,
)

@Serializable
data class McpServerToolDto(
    val name: String,
    val description: String = "",
)

@Serializable
data class McpServerTestResponse(
    val ok: Boolean = false,
    val tools: List<McpServerToolDto> = emptyList(),
    val error: String? = null,
)
