package com.noresign.paboot.data.repository

import com.noresign.paboot.data.local.SettingsStore
import com.noresign.paboot.network.daemon.PabootApi
import com.noresign.paboot.network.daemon.PabootClient
import com.noresign.paboot.network.daemon.dto.CreateQuickPromptRequest
import com.noresign.paboot.network.daemon.dto.QuickPromptDto
import com.noresign.paboot.network.daemon.dto.UpdateQuickPromptRequest
import com.noresign.paboot.network.http.NetworkResult
import com.noresign.paboot.network.http.safeApiCall

/** 会话或 Bot 绑定的快捷输入短语仓库。 */
class QuickPromptRepository(
    private val settings: SettingsStore = SettingsStore,
) {
    private fun api(): PabootApi? {
        val url = settings.baseUrl ?: return null
        val token = settings.token ?: return null
        return PabootClient.create(url, token)
    }

    suspend fun list(scopeType: String, scopeId: String): NetworkResult<List<QuickPromptDto>> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return when (val r = safeApiCall { api.quickPrompts(scopeType, scopeId) }) {
            is NetworkResult.Success -> NetworkResult.Success(r.data.prompts)
            is NetworkResult.Error -> r
        }
    }

    suspend fun create(
        scopeType: String,
        scopeId: String,
        label: String,
        content: String,
    ): NetworkResult<QuickPromptDto> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        val body = CreateQuickPromptRequest(
            scopeType = scopeType,
            scopeId = scopeId,
            label = label,
            content = content,
        )
        return when (val r = safeApiCall { api.createQuickPrompt(body) }) {
            is NetworkResult.Success -> NetworkResult.Success(r.data.prompt)
            is NetworkResult.Error -> r
        }
    }

    suspend fun update(
        id: String,
        label: String? = null,
        content: String? = null,
        sortOrder: Int? = null,
    ): NetworkResult<QuickPromptDto> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        val body = UpdateQuickPromptRequest(label = label, content = content, sortOrder = sortOrder)
        return when (val r = safeApiCall { api.updateQuickPrompt(id, body) }) {
            is NetworkResult.Success -> NetworkResult.Success(r.data.prompt)
            is NetworkResult.Error -> r
        }
    }

    suspend fun delete(id: String): NetworkResult<Unit> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        return when (val r = safeApiCall { api.deleteQuickPrompt(id) }) {
            is NetworkResult.Success -> NetworkResult.Success(Unit)
            is NetworkResult.Error -> r
        }
    }
}
