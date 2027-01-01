package com.noresign.paboot.data.repository

import com.noresign.paboot.network.daemon.dto.ProviderDto
import com.noresign.paboot.network.daemon.dto.ProviderTestResponse
import com.noresign.paboot.network.http.NetworkResult
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.serialization.json.JsonObject

@Singleton
class ProviderRepository @Inject constructor(
    private val apiProvider: DaemonApiProvider,
) {

    suspend fun list(): NetworkResult<List<ProviderDto>> =
        apiProvider.callApiMap({ it.providers() }) { it.providers }

    suspend fun create(body: JsonObject): NetworkResult<ProviderDto> =
        when (val result = apiProvider.callApi { it.createProvider(body) }) {
            is NetworkResult.Success -> result.data.provider?.let { NetworkResult.Success(it) }
                ?: NetworkResult.Error(-2, "daemon 未返回 provider")
            is NetworkResult.Error -> result
        }

    suspend fun update(id: String, body: JsonObject): NetworkResult<ProviderDto> =
        when (val result = apiProvider.callApi { it.updateProvider(id, body) }) {
            is NetworkResult.Success -> result.data.provider?.let { NetworkResult.Success(it) }
                ?: NetworkResult.Error(-2, "daemon 未返回 provider")
            is NetworkResult.Error -> result
        }

    suspend fun delete(id: String): NetworkResult<Unit> =
        apiProvider.callApiUnit { it.deleteProvider(id) }

    suspend fun test(id: String): NetworkResult<ProviderTestResponse> =
        apiProvider.callApi { it.testProvider(id) }

    suspend fun refreshModels(id: String): NetworkResult<ProviderDto> =
        when (val result = apiProvider.callApi { it.refreshProviderModels(id) }) {
            is NetworkResult.Success -> result.data.provider?.let { NetworkResult.Success(it) }
                ?: NetworkResult.Error(-2, "daemon 未返回 provider")
            is NetworkResult.Error -> result
        }
}
