package com.noresign.paboot.data.repository

import com.noresign.paboot.data.local.SettingsStore
import com.noresign.paboot.network.daemon.PabootApi
import com.noresign.paboot.network.daemon.PabootClient
import com.noresign.paboot.network.daemon.dto.McpServerDetailDto
import com.noresign.paboot.network.daemon.dto.McpServerDto
import com.noresign.paboot.network.daemon.dto.McpServerRequest
import com.noresign.paboot.network.daemon.dto.McpServerTestResponse
import com.noresign.paboot.network.http.NetworkResult
import com.noresign.paboot.network.http.safeApiCall

/** 用户自定义 MCP server（stdio / 远程 HTTP / SSE）。仅 operator token 可写。 */
class McpServerRepository(
    private val settings: SettingsStore = SettingsStore,
) {

    private fun api(): PabootApi? {
        val url = settings.baseUrl ?: return null
        val token = settings.token ?: return null
        return PabootClient.create(url, token)
    }

    suspend fun list(): NetworkResult<List<McpServerDto>> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return when (val r = safeApiCall { api.mcpServers() }) {
            is NetworkResult.Success -> NetworkResult.Success(r.data.servers)
            is NetworkResult.Error -> r
        }
    }

    suspend fun detail(id: String): NetworkResult<McpServerDetailDto> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return when (val r = safeApiCall { api.mcpServer(id) }) {
            is NetworkResult.Success -> NetworkResult.Success(r.data.server)
            is NetworkResult.Error -> r
        }
    }

    suspend fun create(body: McpServerRequest): NetworkResult<McpServerDetailDto> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return when (val r = safeApiCall { api.createMcpServer(body) }) {
            is NetworkResult.Success -> NetworkResult.Success(r.data.server)
            is NetworkResult.Error -> r
        }
    }

    suspend fun update(id: String, body: McpServerRequest): NetworkResult<McpServerDetailDto> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return when (val r = safeApiCall { api.updateMcpServer(id, body) }) {
            is NetworkResult.Success -> NetworkResult.Success(r.data.server)
            is NetworkResult.Error -> r
        }
    }

    suspend fun delete(id: String): NetworkResult<Unit> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return when (val r = safeApiCall { api.deleteMcpServer(id) }) {
            is NetworkResult.Success -> NetworkResult.Success(Unit)
            is NetworkResult.Error -> r
        }
    }

    suspend fun test(id: String): NetworkResult<McpServerTestResponse> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return safeApiCall { api.testMcpServer(id) }
    }
}
