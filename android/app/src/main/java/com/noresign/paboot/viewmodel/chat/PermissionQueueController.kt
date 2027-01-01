package com.noresign.paboot.viewmodel.chat

import com.noresign.paboot.data.repository.ChatRepository
import com.noresign.paboot.network.daemon.dto.NormalizedEvent
import com.noresign.paboot.network.http.NetworkResult
import com.noresign.paboot.util.friendlyError
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement

/**
 * 并发工具调用审批弹窗队列子控制器。
 *
 * 多个并发 tool_use 会同时推多个 `permission_request`，这里排队逐个展示，
 * 避免后到的覆盖先到的，并处理 `bad_response` 弹窗内输入校验错误。
 */
class PermissionQueueController(
    private val scope: CoroutineScope,
    private val repository: ChatRepository,
    private val onError: (String) -> Unit,
) {

    data class State(
        val current: NormalizedEvent.PermissionRequest? = null,
        val submitting: Boolean = false,
        /** 服务端对回答的校验失败（`bad_response`）——贴着弹窗输入框展示，不走 snackbar。 */
        val inputError: String? = null,
    )

    private val _state = MutableStateFlow(State())
    val state = _state.asStateFlow()

    private val queue = ArrayDeque<NormalizedEvent.PermissionRequest>()
    private val queuedIds = mutableSetOf<String>()

    fun enqueue(req: NormalizedEvent.PermissionRequest) {
        // 已决（allowed/denied/timed_out）状态帧表示该请求不需要再审批：
        // 重连回放时跳过，运行中收到状态更新时还要把已排队的同 id 请求移除。
        if (req.status != null && req.status != "pending") {
            dismiss(req.permissionId)
            return
        }
        if (!queuedIds.add(req.permissionId)) return
        if (_state.value.current == null) {
            _state.update { it.copy(current = req, inputError = null) }
        } else {
            queue.addLast(req)
        }
    }

    fun dismiss(permissionId: String) {
        queuedIds.remove(permissionId)
        val remaining = queue.filterNot { it.permissionId == permissionId }
        queue.clear()
        queue.addAll(remaining)
        if (_state.value.current?.permissionId == permissionId) {
            // 弹窗换人：上一条请求的输入错误不能跟到下一条。
            _state.update { it.copy(current = queue.removeFirstOrNull(), inputError = null) }
        }
    }

    fun decide(decision: String, reason: String? = null, response: JsonElement? = null) {
        val p = _state.value.current ?: return
        if (_state.value.submitting) return
        _state.update { it.copy(submitting = true, inputError = null) }
        scope.launch {
            try {
                when (val r = repository.decidePermission(p.permissionId, decision, reason, response)) {
                    is NetworkResult.Success -> dismiss(p.permissionId)
                    is NetworkResult.Error -> {
                        if (r.apiCode == "bad_response") {
                            _state.update { it.copy(inputError = friendlyError(r)) }
                        } else {
                            onError(friendlyError(r))
                        }
                        // Keep the input on transient failures so the operator can retry.
                        if (r.code == 404 || r.code == 409) dismiss(p.permissionId)
                    }
                }
            } finally {
                _state.update { it.copy(submitting = false) }
            }
        }
    }

    fun clear() {
        queue.clear()
        queuedIds.clear()
        _state.update { it.copy(current = null, inputError = null) }
    }
}
