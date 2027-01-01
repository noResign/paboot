package com.noresign.paboot.viewmodel.chat

import com.noresign.paboot.data.repository.ChatRepository
import com.noresign.paboot.data.repository.MetaRepository
import com.noresign.paboot.data.repository.SessionRepository
import com.noresign.paboot.data.repository.WorkspaceRepository
import com.noresign.paboot.network.daemon.dto.ModelOptionDto
import com.noresign.paboot.network.daemon.dto.PermissionGrantDto
import com.noresign.paboot.network.daemon.dto.RuntimeQuotaDto
import com.noresign.paboot.network.daemon.dto.SessionDto
import com.noresign.paboot.network.http.NetworkResult
import com.noresign.paboot.ui.identity.clampPermissionMode
import com.noresign.paboot.util.friendlyError
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** 会话级配置子控制器（runtime / 模型目录与参数 / 订阅额度 / 权限模式与授权 / 记忆模式）。 */
class SessionConfigController(
    private val scope: CoroutineScope,
    private val sessionRepository: SessionRepository,
    private val chatRepository: ChatRepository,
    private val metaRepository: MetaRepository,
    private val workspaceRepository: WorkspaceRepository,
    private val currentSessionId: () -> String?,
    private val onError: (String) -> Unit,
) {

    sealed class PermissionsState {
        object Loading : PermissionsState()
        data class Ready(
            val mode: String,
            val grants: List<PermissionGrantDto>,
        ) : PermissionsState()
        data class Error(val message: String) : PermissionsState()
    }

    data class State(
        val runtime: String? = null,
        val permissionMode: String = "auto",
        val memoryMode: String = "normal",
        val bypassAllowed: Boolean = true,
        val permissions: PermissionsState? = null,
        val model: String? = null,
        val modelParameters: Map<String, String> = emptyMap(),
        val models: List<ModelOptionDto> = emptyList(),
        val modelsLoading: Boolean = false,
        val modelsError: String? = null,
        val quota: RuntimeQuotaDto? = null,
    )

    private val _state = MutableStateFlow(State())
    val state = _state.asStateFlow()

    private var securityPolicyLoaded = false
    private var quotaGeneration = 0L
    /** 目录对应的 runtime；同名时不重复请求。 */
    private var modelsRuntime: String? = null
    /** 新建会话在发送首条消息前暂存的权限模式。 */
    private var pendingPermissionMode: String? = null

    fun loadSecurityPolicy() {
        if (securityPolicyLoaded) return
        securityPolicyLoaded = true
        scope.launch {
            when (val r = workspaceRepository.config()) {
                is NetworkResult.Success -> {
                    val allowed = r.data.bypassAllowed
                    _state.update { current ->
                        current.copy(
                            bypassAllowed = allowed,
                            permissionMode = if (allowed) current.permissionMode else clampPermissionMode(current.permissionMode, false),
                        )
                    }
                    if (!allowed) {
                        pendingPermissionMode = pendingPermissionMode?.let { clampPermissionMode(it, false) }
                    }
                }
                is NetworkResult.Error -> securityPolicyLoaded = false
            }
        }
    }

    fun resetForSession() {
        modelsRuntime = null
        pendingPermissionMode = null
        quotaGeneration += 1
        _state.update { current ->
            State(
                runtime = current.runtime,
                bypassAllowed = current.bypassAllowed,
            )
        }
    }

    fun applyNewSessionDefaults(runtime: String?, permissionMode: String?) {
        val allowed = _state.value.bypassAllowed
        val clamped = permissionMode?.let { clampPermissionMode(it, allowed) }
        pendingPermissionMode = clamped
        _state.update {
            it.copy(
                runtime = runtime ?: "claude",
                permissionMode = clamped ?: "auto",
            )
        }
    }

    fun consumePendingPermissionMode(): String? {
        val mode = pendingPermissionMode
        pendingPermissionMode = null
        return mode
    }

    fun applySessionSnapshot(
        session: SessionDto,
        updateRuntime: Boolean = true,
        loadModelsIfNeeded: Boolean = false,
    ) {
        val allowed = _state.value.bypassAllowed
        _state.update { current ->
            current.copy(
                runtime = if (updateRuntime && (loadModelsIfNeeded || session.runtime.isNotBlank())) {
                    session.runtime
                } else {
                    current.runtime
                },
                permissionMode = clampPermissionMode(session.permissionMode, allowed),
                memoryMode = session.memoryMode ?: "normal",
                model = session.model,
                modelParameters = session.modelParameters ?: emptyMap(),
            )
        }
        if (loadModelsIfNeeded && session.runtime.isNotBlank()) {
            loadModels()
        }
    }

    fun openPermissions() {
        val id = currentSessionId() ?: return
        _state.update { it.copy(permissions = PermissionsState.Loading) }
        scope.launch {
            when (val r = sessionRepository.permissions(id)) {
                is NetworkResult.Success -> {
                    val mode = clampPermissionMode(r.data.mode, _state.value.bypassAllowed)
                    _state.update {
                        it.copy(
                            permissionMode = mode,
                            permissions = PermissionsState.Ready(mode = mode, grants = r.data.grants),
                        )
                    }
                }
                is NetworkResult.Error -> _state.update {
                    it.copy(permissions = PermissionsState.Error(friendlyError(r)))
                }
            }
        }
    }

    fun closePermissions() {
        _state.update { it.copy(permissions = null) }
    }

    /** 打开模型选择器时调用；目录只拉一次，失败则下次重试，额度每次刷新。 */
    fun loadModels() {
        val runtime = _state.value.runtime ?: return
        loadQuota()
        if (modelsRuntime == runtime) return
        _state.update { it.copy(modelsLoading = true, modelsError = null) }
        scope.launch {
            when (val r = metaRepository.models(runtime)) {
                is NetworkResult.Success -> {
                    modelsRuntime = runtime
                    _state.update { it.copy(models = r.data.models, modelsLoading = false) }
                }
                is NetworkResult.Error -> {
                    // 不写 modelsRuntime：用户点「重试」时还会再拉一次。
                    _state.update {
                        it.copy(
                            models = emptyList(),
                            modelsError = friendlyError(r),
                            modelsLoading = false,
                        )
                    }
                }
            }
        }
    }

    /** 订阅额度是附带的展示：拉不到就当作没有，不该打断模型列表。 */
    private fun loadQuota() {
        val runtime = _state.value.runtime ?: return
        if (_state.value.quota?.runtime != runtime) {
            _state.update { it.copy(quota = null) }
        }
        val gen = ++quotaGeneration
        scope.launch {
            val next = when (val q = metaRepository.quota(runtime)) {
                is NetworkResult.Success -> q.data.quota
                is NetworkResult.Error -> null
            }
            if (quotaGeneration == gen && _state.value.runtime == runtime) {
                _state.update { it.copy(quota = next) }
            }
        }
    }

    /** 切换模型；新模型不支持的原参数会被丢弃（回到默认）。 */
    fun selectModel(model: String?) {
        val supported = _state.value.models.find { it.id == model }?.parameters
        val next = _state.value.modelParameters.filter { (key, value) ->
            supported?.find { it.id == key }?.values?.any { it.id == value } == true
        }
        updateModelSelection(model, next)
    }

    /** 原子切换模型与单个参数（如推理强度）。 */
    fun selectModelAndParameter(model: String?, parameterId: String, valueId: String?) {
        val supported = _state.value.models.find { it.id == model }?.parameters
        val next = _state.value.modelParameters
            .filter { (key, value) ->
                supported?.find { it.id == key }?.values?.any { it.id == value } == true
            }
            .toMutableMap()
        if (valueId == null) next.remove(parameterId) else next[parameterId] = valueId
        updateModelSelection(model, next)
    }

    /** 切换后续 run 的模型与参数；正在运行的那一轮不受影响。 */
    private fun updateModelSelection(model: String?, parameters: Map<String, String>) {
        val id = currentSessionId()
        if (id == null) {
            _state.update { it.copy(model = model, modelParameters = parameters) }
            return
        }
        scope.launch {
            when (val r = sessionRepository.updateSessionModel(id, model, parameters.ifEmpty { null })) {
                is NetworkResult.Success -> _state.update {
                    it.copy(
                        model = r.data.model,
                        modelParameters = r.data.modelParameters ?: emptyMap(),
                    )
                }
                is NetworkResult.Error -> onError(friendlyError(r))
            }
        }
    }

    fun updateMemoryMode(mode: String) {
        if (mode != "normal" && mode != "no_injection" && mode != "off") return
        val id = currentSessionId() ?: return
        scope.launch {
            when (val r = chatRepository.setSessionMemoryMode(id, mode)) {
                is NetworkResult.Success -> _state.update { it.copy(memoryMode = mode) }
                is NetworkResult.Error -> onError(friendlyError(r))
            }
        }
    }

    fun updatePermissionMode(mode: String) {
        val effective = clampPermissionMode(mode, _state.value.bypassAllowed)
        val id = currentSessionId()
        if (id == null) {
            pendingPermissionMode = effective
            _state.update { it.copy(permissionMode = effective) }
            return
        }
        scope.launch {
            when (val r = sessionRepository.updatePermissionMode(id, effective)) {
                is NetworkResult.Success -> {
                    _state.update { it.copy(permissionMode = effective) }
                    if (_state.value.permissions != null) openPermissions()
                }
                is NetworkResult.Error -> onError(friendlyError(r))
            }
        }
    }

    fun revokePermissionGrant(toolName: String) {
        val id = currentSessionId() ?: return
        scope.launch {
            when (val r = sessionRepository.deletePermissionGrant(id, toolName)) {
                is NetworkResult.Success -> openPermissions()
                is NetworkResult.Error -> onError(friendlyError(r))
            }
        }
    }

    fun revokeAllPermissionGrants() {
        val id = currentSessionId() ?: return
        scope.launch {
            when (val r = sessionRepository.deletePermissionGrants(id)) {
                is NetworkResult.Success -> openPermissions()
                is NetworkResult.Error -> onError(friendlyError(r))
            }
        }
    }
}
