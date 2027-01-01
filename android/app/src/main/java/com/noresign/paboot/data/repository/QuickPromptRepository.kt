package com.noresign.paboot.data.repository

import com.noresign.paboot.network.daemon.dto.CreateQuickPromptRequest
import com.noresign.paboot.network.daemon.dto.QuickPromptDto
import com.noresign.paboot.network.daemon.dto.UpdateQuickPromptRequest
import com.noresign.paboot.network.http.NetworkResult
import javax.inject.Inject
import javax.inject.Singleton

/** 会话或 Bot 绑定的快捷输入短语仓库。 */
@Singleton
class QuickPromptRepository @Inject constructor(
    private val apiProvider: DaemonApiProvider,
) {

    suspend fun list(scopeType: String, scopeId: String): NetworkResult<List<QuickPromptDto>> =
        apiProvider.callApiMap({ it.quickPrompts(scopeType, scopeId) }) { it.prompts }

    suspend fun create(
        scopeType: String,
        scopeId: String,
        label: String,
        content: String,
    ): NetworkResult<QuickPromptDto> {
        val body = CreateQuickPromptRequest(
            scopeType = scopeType,
            scopeId = scopeId,
            label = label,
            content = content,
        )
        return apiProvider.callApiMap({ it.createQuickPrompt(body) }) { it.prompt }
    }

    suspend fun update(
        id: String,
        label: String? = null,
        content: String? = null,
        sortOrder: Int? = null,
    ): NetworkResult<QuickPromptDto> {
        val body = UpdateQuickPromptRequest(label = label, content = content, sortOrder = sortOrder)
        return apiProvider.callApiMap({ it.updateQuickPrompt(id, body) }) { it.prompt }
    }

    suspend fun delete(id: String): NetworkResult<Unit> =
        apiProvider.callApiUnit { it.deleteQuickPrompt(id) }
}
