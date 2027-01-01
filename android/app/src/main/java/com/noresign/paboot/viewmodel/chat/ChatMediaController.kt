package com.noresign.paboot.viewmodel.chat

import android.net.Uri
import com.noresign.paboot.data.repository.AsrRepository
import com.noresign.paboot.data.repository.AttachmentRepository
import com.noresign.paboot.model.chat.AttachmentDraft
import com.noresign.paboot.network.http.NetworkResult
import com.noresign.paboot.util.friendlyError
import com.noresign.paboot.util.friendlyMessage
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** 输入区多媒体子控制器（图片附件上传队列 + 语音 WAV 转写）。 */
class ChatMediaController(
    private val scope: CoroutineScope,
    private val attachmentRepository: AttachmentRepository,
    private val asrRepository: AsrRepository,
) {

    data class State(
        val attachments: List<AttachmentDraft> = emptyList(),
        val transcribing: Boolean = false,
        val voiceError: String? = null,
    )

    private val _state = MutableStateFlow(State())
    val state = _state.asStateFlow()

    /** 识别出的文本是事件而不是常驻状态：输入框文本仍归 ChatScreen 所有。 */
    private val _transcripts = MutableSharedFlow<String>(extraBufferCapacity = 1)
    val transcripts = _transcripts.asSharedFlow()

    fun attachImage(bytes: ByteArray, contentType: String, previewUri: Uri) {
        if (_state.value.attachments.size >= MAX_ATTACHMENTS) return
        val localId = UUID.randomUUID().toString()
        _state.update {
            it.copy(attachments = it.attachments + AttachmentDraft(localId = localId, previewUri = previewUri, uploading = true))
        }
        scope.launch {
            when (val result = attachmentRepository.upload(bytes, contentType)) {
                is NetworkResult.Success -> _state.update { state ->
                    state.copy(
                        attachments = state.attachments.map {
                            if (it.localId == localId) {
                                it.copy(remoteId = result.data.id, uploading = false, error = null)
                            } else {
                                it
                            }
                        },
                    )
                }
                is NetworkResult.Error -> _state.update { state ->
                    state.copy(
                        attachments = state.attachments.map {
                            if (it.localId == localId) {
                                it.copy(uploading = false, error = friendlyError(result))
                            } else {
                                it
                            }
                        },
                    )
                }
            }
        }
    }

    fun removeAttachment(localId: String) {
        _state.update { state ->
            state.copy(attachments = state.attachments.filterNot { it.localId == localId })
        }
    }

    fun hasUploadingAttachments(): Boolean = _state.value.attachments.any { it.uploading }

    fun uploadedAttachmentIds(): List<String> = _state.value.attachments.mapNotNull { it.remoteId }

    fun clearAttachments() {
        _state.update { it.copy(attachments = emptyList()) }
    }

    fun hasAsrApiKey(): Boolean = asrRepository.hasApiKey()

    /**
     * 语音转写：成功后只发文本事件，由界面填进输入框让用户确认；永不自动发送。
     * 过短录音在本地直接判为「未识别」，省一次网络请求。
     */
    fun transcribe(wav: ByteArray) {
        if (_state.value.transcribing) return
        if (wav.size < MIN_VOICE_BYTES) {
            _state.update { it.copy(voiceError = friendlyMessage("asr_no_speech", null, "")) }
            return
        }
        _state.update { it.copy(transcribing = true) }
        scope.launch {
            try {
                when (val result = asrRepository.transcribe(wav)) {
                    is NetworkResult.Success -> {
                        val text = result.data.text.trim()
                        if (text.isEmpty()) {
                            _state.update { it.copy(voiceError = friendlyMessage("asr_no_speech", null, "")) }
                        } else {
                            _transcripts.emit(text)
                        }
                    }
                    is NetworkResult.Error -> _state.update { it.copy(voiceError = friendlyError(result)) }
                }
            } finally {
                _state.update { it.copy(transcribing = false) }
            }
        }
    }

    fun consumeVoiceError() {
        _state.update { it.copy(voiceError = null) }
    }

    private companion object {
        const val MAX_ATTACHMENTS = 8
        /** 约 0.25s 的 16 kHz 16-bit 单声道 PCM；更短的录音直接判为「未识别」。 */
        const val MIN_VOICE_BYTES = 8_000
    }
}
