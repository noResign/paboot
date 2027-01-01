package com.noresign.paboot.data.repository

import com.noresign.paboot.network.daemon.dto.KnowledgeDocDetailDto
import com.noresign.paboot.network.daemon.dto.KnowledgeDocDto
import com.noresign.paboot.network.daemon.dto.KnowledgeVerifyRequest
import com.noresign.paboot.network.http.NetworkResult
import javax.inject.Inject
import javax.inject.Singleton

/** K0 知识文档：自动收录，移动端只做人工核验标记。 */
@Singleton
class KnowledgeRepository @Inject constructor(
    private val apiProvider: DaemonApiProvider,
) {

    suspend fun list(
        workspaceId: String,
        status: String? = null,
        verified: Boolean? = null,
        q: String? = null,
    ): NetworkResult<List<KnowledgeDocDto>> = apiProvider.callApiMap(
        { it.knowledge(workspaceId, status = status, verified = verified, q = q) },
    ) { it.documents }

    suspend fun detail(workspaceId: String, id: String): NetworkResult<KnowledgeDocDetailDto> =
        when (val r = apiProvider.callApi { it.knowledgeDoc(workspaceId, id) }) {
            is NetworkResult.Success -> r.data.document?.let { NetworkResult.Success(it) }
                ?: NetworkResult.Error(-2, "daemon 未返回文档")
            is NetworkResult.Error -> r
        }

    suspend fun setVerified(
        workspaceId: String,
        id: String,
        verified: Boolean,
    ): NetworkResult<KnowledgeDocDto> = when (
        val r = apiProvider.callApi { it.verifyKnowledgeDoc(workspaceId, id, KnowledgeVerifyRequest(verified)) }
    ) {
        is NetworkResult.Success -> r.data.document?.let { NetworkResult.Success(it) }
            ?: NetworkResult.Error(-2, "daemon 未返回文档")
        is NetworkResult.Error -> r
    }
}
