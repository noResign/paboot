package com.noresign.paboot.data.repository

import com.noresign.paboot.network.daemon.dto.AgentModelsResponse
import com.noresign.paboot.network.daemon.dto.AgentsResponse
import com.noresign.paboot.network.daemon.dto.HealthResponse
import com.noresign.paboot.network.daemon.dto.RuntimeQuotaResponse
import com.noresign.paboot.network.http.NetworkResult

/** Daemon 元数据（agents / 模型目录 / 版本）。 */
class MetaRepository(
    private val apiProvider: DaemonApiProvider = DaemonApiProvider.default,
) {

    suspend fun agents(): NetworkResult<AgentsResponse> =
        apiProvider.callApi { it.agents() }

    suspend fun models(agentId: String): NetworkResult<AgentModelsResponse> =
        apiProvider.callApi { it.agentModels(agentId) }

    /** 订阅额度：只有订阅套餐的 runtime 有数值，其余 `supported=false`。 */
    suspend fun quota(agentId: String, refresh: Boolean = false): NetworkResult<RuntimeQuotaResponse> =
        apiProvider.callApi { it.agentQuota(agentId, if (refresh) 1 else null) }

    suspend fun health(): NetworkResult<HealthResponse> =
        apiProvider.callApi { it.health() }
}
