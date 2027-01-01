package com.noresign.paboot.data.repository

import com.noresign.paboot.data.local.SettingsStore
import com.noresign.paboot.network.daemon.PabootApi
import com.noresign.paboot.network.daemon.PabootClient
import com.noresign.paboot.network.http.NetworkResult
import com.noresign.paboot.network.http.safeApiCall
import okhttp3.OkHttpClient

/**
 * 为仓库层提供当前已连接的 daemon [PabootApi] 与连接凭据。
 *
 * 抽成接口有两个直接收益：
 * 1. 收口十余个 Repository 里重复的「读配置 → 构造 Retrofit 客户端 → 判空报错」样板；
 * 2. 单测时可直接注入假实现（Fake [PabootApi]），不必依赖 MMKV 或真网络。
 */
interface DaemonApiProvider {
    /** 当前已配置的连接凭据；未配置时返回 null。 */
    fun credentials(): DaemonCredentials?

    /** 当前已连接的 Retrofit API 客户端；未配置时返回 null。 */
    fun api(): PabootApi? = credentials()?.let { PabootClient.create(it.baseUrl, it.token) }

    /** 带 Bearer 头的 OkHttp 客户端（供 Coil / ExoPlayer 复用）；未配置时返回 null。 */
    fun authedHttpClient(): OkHttpClient? =
        credentials()?.let { PabootClient.authedHttpClient(it.baseUrl, it.token) }

    data class DaemonCredentials(val baseUrl: String, val token: String)

    companion object {
        val default: DaemonApiProvider = object : DaemonApiProvider {
            override fun credentials(): DaemonCredentials? {
                val url = SettingsStore.baseUrl?.takeIf { it.isNotBlank() } ?: return null
                val token = SettingsStore.token?.takeIf { it.isNotBlank() } ?: return null
                return DaemonCredentials(url, token)
            }
        }
    }
}

internal const val ERROR_NOT_CONFIGURED = "未配置连接"

internal suspend fun <T> DaemonApiProvider.callApi(
    block: suspend (PabootApi) -> T,
): NetworkResult<T> {
    val api = api() ?: return NetworkResult.Error(-2, ERROR_NOT_CONFIGURED)
    return safeApiCall { block(api) }
}

internal suspend fun <T, R> DaemonApiProvider.callApiMap(
    block: suspend (PabootApi) -> T,
    transform: (T) -> R,
): NetworkResult<R> = when (val result = callApi(block)) {
    is NetworkResult.Success -> NetworkResult.Success(transform(result.data))
    is NetworkResult.Error -> result
}

internal suspend fun DaemonApiProvider.callApiUnit(
    block: suspend (PabootApi) -> Any?,
): NetworkResult<Unit> = callApiMap(block) { Unit }
