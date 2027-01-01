package com.noresign.paboot.data.repository

import com.noresign.paboot.network.daemon.PabootClient
import com.noresign.paboot.network.daemon.dto.ChangesResponse
import com.noresign.paboot.network.daemon.dto.DiffResponse
import com.noresign.paboot.network.daemon.dto.FileContentDto
import com.noresign.paboot.network.daemon.dto.FilesResponse
import com.noresign.paboot.network.http.NetworkResult
import javax.inject.Inject
import javax.inject.Singleton
import okhttp3.OkHttpClient

@Singleton
class ChangesRepository @Inject constructor(
    private val apiProvider: DaemonApiProvider,
) {

    suspend fun changes(workspaceId: String?, root: String? = null): NetworkResult<ChangesResponse> =
        apiProvider.callApi { it.changes(workspaceId, root) }

    suspend fun diff(
        workspaceId: String?,
        path: String,
        root: String? = null,
    ): NetworkResult<DiffResponse> = apiProvider.callApi { it.changeDiff(workspaceId, root, path) }

    suspend fun files(
        workspaceId: String?,
        root: String? = null,
        path: String? = null,
        cursor: String? = null,
        limit: Int? = null,
        showHidden: Boolean = false,
        showIgnored: Boolean = false,
    ): NetworkResult<FilesResponse> =
        apiProvider.callApi { it.files(workspaceId, root, path, cursor, limit, showHidden, showIgnored) }

    suspend fun fileContent(
        workspaceId: String?,
        path: String,
        root: String? = null,
    ): NetworkResult<FileContentDto> = apiProvider.callApi { it.fileContent(workspaceId, root, path) }

    /**
     * 原始字节流地址（`GET /api/files/raw`），交给 Coil / ExoPlayer 自己去取。
     * 未配置连接时返回 null。
     */
    fun mediaUrl(workspaceId: String?, path: String, root: String? = null): String? {
        val creds = apiProvider.credentials() ?: return null
        return PabootClient.fileRawUrl(creds.baseUrl, workspaceId, root, path)
    }

    /**
     * 带鉴权的 OkHttp 客户端，供 Coil / ExoPlayer 复用——token 只进请求头、不进 URL。
     * 未配置连接时返回 null。
     */
    fun mediaClient(): OkHttpClient? = apiProvider.authedHttpClient()
}
