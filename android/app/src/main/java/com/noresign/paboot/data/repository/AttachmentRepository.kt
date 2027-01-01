package com.noresign.paboot.data.repository

import com.noresign.paboot.network.daemon.dto.AttachmentDto
import com.noresign.paboot.network.http.NetworkResult
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody

class AttachmentRepository(
    private val apiProvider: DaemonApiProvider = DaemonApiProvider.default,
) {

    suspend fun upload(bytes: ByteArray, contentType: String): NetworkResult<AttachmentDto> =
        apiProvider.callApi {
            it.uploadAttachment(contentType, bytes.toRequestBody(contentType.toMediaType()))
        }

    suspend fun bytes(id: String): NetworkResult<ByteArray> =
        when (val result = apiProvider.callApi { it.attachment(id) }) {
            is NetworkResult.Success -> try {
                NetworkResult.Success(result.data.bytes())
            } catch (error: Exception) {
                NetworkResult.Error(-1, error.message ?: "读取附件失败")
            }
            is NetworkResult.Error -> result
        }
}
