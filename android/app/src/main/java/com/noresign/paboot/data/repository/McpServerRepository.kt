package com.noresign.paboot.data.repository

import com.noresign.paboot.network.daemon.dto.McpServerDetailDto
import com.noresign.paboot.network.daemon.dto.McpServerDto
import com.noresign.paboot.network.daemon.dto.McpServerRequest
import com.noresign.paboot.network.daemon.dto.McpServerTestResponse
import com.noresign.paboot.network.http.NetworkResult
import javax.inject.Inject
import javax.inject.Singleton

/** 用户自定义 MCP server（stdio / 远程 HTTP / SSE）。仅 operator token 可写。 */
@Singleton
class McpServerRepository @Inject constructor(
    private val apiProvider: DaemonApiProvider,
) {

    suspend fun list(): NetworkResult<List<McpServerDto>> =
        apiProvider.callApiMap({ it.mcpServers() }) { it.servers }

    suspend fun detail(id: String): NetworkResult<McpServerDetailDto> =
        apiProvider.callApiMap({ it.mcpServer(id) }) { it.server }

    suspend fun create(body: McpServerRequest): NetworkResult<McpServerDetailDto> =
        apiProvider.callApiMap({ it.createMcpServer(body) }) { it.server }

    suspend fun update(id: String, body: McpServerRequest): NetworkResult<McpServerDetailDto> =
        apiProvider.callApiMap({ it.updateMcpServer(id, body) }) { it.server }

    suspend fun delete(id: String): NetworkResult<Unit> =
        apiProvider.callApiUnit { it.deleteMcpServer(id) }

    suspend fun test(id: String): NetworkResult<McpServerTestResponse> =
        apiProvider.callApi { it.testMcpServer(id) }
}
