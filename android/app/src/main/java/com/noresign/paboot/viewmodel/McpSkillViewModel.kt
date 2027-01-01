package com.noresign.paboot.viewmodel

import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.noresign.paboot.data.repository.McpServerRepository
import com.noresign.paboot.data.repository.SkillRepository
import com.noresign.paboot.network.daemon.dto.McpServerDetailDto
import com.noresign.paboot.network.daemon.dto.McpServerDto
import com.noresign.paboot.network.daemon.dto.McpServerRequest
import com.noresign.paboot.network.daemon.dto.RuntimeSkillDto
import com.noresign.paboot.network.daemon.dto.SkillDetailDto
import com.noresign.paboot.network.daemon.dto.SkillDto
import com.noresign.paboot.network.daemon.dto.UpsertSkillRequest
import com.noresign.paboot.network.http.NetworkResult
import com.noresign.paboot.util.friendlyError
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

data class ImportConflict(val id: String?, val bytes: ByteArray)

data class McpSkillUiState(
    val loading: Boolean = true,
    val busy: Boolean = false,
    val mcpServers: List<McpServerDto> = emptyList(),
    val skills: List<SkillDto> = emptyList(),
    /** Skills already installed in the runtimes' own directories. */
    val runtimeSkills: List<RuntimeSkillDto> = emptyList(),
    /** Zip that collided with an existing skill; UI asks whether to overwrite. */
    val importConflict: ImportConflict? = null,
    /** `user` | `workspace` */
    val scope: String = "user",
    val workspaceId: String? = null,
    val error: String? = null,
    val notice: String? = null,
    val testResults: Map<String, String> = emptyMap(),
)

/** MCP server 与技能的增删改查。写操作只有 operator token 能做。 */
@HiltViewModel
class McpSkillViewModel @Inject constructor(
    private val mcpRepository: McpServerRepository,
    private val skillRepository: SkillRepository,
) : ViewModel() {

    private val _state = MutableStateFlow(McpSkillUiState())
    val state = _state.asStateFlow()

    private var workspaceId: String? = null

    fun load(workspaceId: String?) {
        this.workspaceId = workspaceId?.takeIf { it.isNotBlank() }
        _state.value = _state.value.copy(loading = true, workspaceId = this.workspaceId, error = null)
        viewModelScope.launch {
            val mcp = mcpRepository.list()
            val skills = skillRepository.list(scopeWorkspaceId())
            val runtime = skillRepository.runtimeSkills(scopeWorkspaceId())
            if (mcp is NetworkResult.Error) {
                _state.value = _state.value.copy(loading = false, error = friendlyError(mcp))
                return@launch
            }
            _state.value = _state.value.copy(
                loading = false,
                mcpServers = (mcp as NetworkResult.Success).data,
                skills = (skills as? NetworkResult.Success)?.data ?: emptyList(),
                runtimeSkills = (runtime as? NetworkResult.Success)?.data ?: emptyList(),
                error = (skills as? NetworkResult.Error)?.let { friendlyError(it) },
            )
        }
    }

    fun setScope(scope: String) {
        if (scope == "workspace" && _state.value.workspaceId.isNullOrBlank()) return
        if (scope == _state.value.scope) return
        _state.value = _state.value.copy(
            scope = scope,
            skills = emptyList(),
            runtimeSkills = emptyList(),
            error = null,
        )
        viewModelScope.launch {
            refreshSkillsNow()
        }
    }

    fun saveMcp(id: String?, body: McpServerRequest) {
        viewModelScope.launch {
            _state.value = _state.value.copy(busy = true, error = null, notice = null)
            val result = if (id == null) mcpRepository.create(body) else mcpRepository.update(id, body)
            when (result) {
                is NetworkResult.Success -> {
                    _state.value = _state.value.copy(
                        busy = false,
                        notice = "已保存 MCP server「${result.data.name}」",
                    )
                    refreshMcp()
                }
                is NetworkResult.Error -> _state.value = _state.value.copy(
                    busy = false,
                    error = friendlyError(result),
                )
            }
        }
    }

    fun deleteMcp(server: McpServerDto) {
        viewModelScope.launch {
            _state.value = _state.value.copy(busy = true, error = null, notice = null)
            when (val result = mcpRepository.delete(server.id)) {
                is NetworkResult.Success -> {
                    _state.value = _state.value.copy(busy = false, notice = "已删除「${server.name}」")
                    refreshMcp()
                }
                is NetworkResult.Error -> _state.value = _state.value.copy(
                    busy = false,
                    error = friendlyError(result),
                )
            }
        }
    }

    fun toggleMcp(server: McpServerDto) {
        viewModelScope.launch {
            _state.value = _state.value.copy(busy = true, error = null)
            // A PATCH with explicit nulls would clear env/headers, so read the
            // detail and send the full row back with only `enabled` flipped.
            val detail = mcpRepository.detail(server.id)
            if (detail is NetworkResult.Error) {
                _state.value = _state.value.copy(busy = false, error = friendlyError(detail))
                return@launch
            }
            val current = (detail as NetworkResult.Success).data
            val body = McpServerRequest(
                name = current.name,
                transport = current.transport,
                command = current.command,
                args = current.args,
                env = current.env,
                url = current.url,
                headers = current.headers,
                enabled = !current.enabled,
            )
            when (val result = mcpRepository.update(server.id, body)) {
                is NetworkResult.Success -> {
                    _state.value = _state.value.copy(busy = false)
                    refreshMcp()
                }
                is NetworkResult.Error -> _state.value = _state.value.copy(
                    busy = false,
                    error = friendlyError(result),
                )
            }
        }
    }

    fun testMcp(server: McpServerDto) {
        _state.value = _state.value.copy(
            testResults = _state.value.testResults + (server.id to "测试中…"),
        )
        viewModelScope.launch {
            val text = when (val result = mcpRepository.test(server.id)) {
                is NetworkResult.Success ->
                    if (result.data.ok) {
                        val names = result.data.tools.joinToString(", ") { it.name }
                        "连接成功 · ${result.data.tools.size} 个工具" + if (names.isEmpty()) "" else "：$names"
                    } else {
                        "连接失败：${result.data.error ?: "未知错误"}"
                    }
                is NetworkResult.Error -> friendlyError(result)
            }
            _state.value = _state.value.copy(
                testResults = _state.value.testResults + (server.id to text),
            )
        }
    }

    fun saveSkill(scopeWorkspaceId: String?, id: String, body: UpsertSkillRequest) {
        viewModelScope.launch {
            _state.value = _state.value.copy(busy = true, error = null, notice = null)
            when (val result = skillRepository.upsert(scopeWorkspaceId, id, body)) {
                is NetworkResult.Success -> {
                    _state.value = _state.value.copy(
                        busy = false,
                        notice = "已保存技能「${result.data.name}」",
                    )
                    refreshSkills()
                }
                is NetworkResult.Error -> _state.value = _state.value.copy(
                    busy = false,
                    error = friendlyError(result),
                )
            }
        }
    }

    fun deleteSkill(scopeWorkspaceId: String?, skill: SkillDto) {
        viewModelScope.launch {
            _state.value = _state.value.copy(busy = true, error = null, notice = null)
            when (val result = skillRepository.delete(scopeWorkspaceId, skill.id)) {
                is NetworkResult.Success -> {
                    _state.value = _state.value.copy(busy = false, notice = "已删除「${skill.name}」")
                    refreshSkills()
                }
                is NetworkResult.Error -> _state.value = _state.value.copy(
                    busy = false,
                    error = friendlyError(result),
                )
            }
        }
    }

    fun toggleSkillRuntime(skill: SkillDto, runtime: String) {
        viewModelScope.launch {
            _state.value = _state.value.copy(busy = true, error = null, notice = null)
            val next = if (runtime in skill.runtimes) {
                skill.runtimes - runtime
            } else {
                skill.runtimes + runtime
            }
            val ordered = listOf("claude", "codex", "dsh", "antigravity").filter { it in next }
            when (val result = skillRepository.setRuntimes(scopeWorkspaceId(), skill.id, ordered)) {
                is NetworkResult.Success -> {
                    _state.value = _state.value.copy(busy = false)
                    refreshSkills()
                }
                is NetworkResult.Error -> _state.value = _state.value.copy(
                    busy = false,
                    error = friendlyError(result),
                )
            }
        }
    }

    /** Editor loading: the list DTO intentionally omits secret values. */
    fun loadMcpDetail(id: String, onLoaded: (McpServerDetailDto?) -> Unit) {
        viewModelScope.launch {
            when (val result = mcpRepository.detail(id)) {
                is NetworkResult.Success -> onLoaded(result.data)
                is NetworkResult.Error -> {
                    _state.value = _state.value.copy(error = friendlyError(result))
                    onLoaded(null)
                }
            }
        }
    }

    fun loadSkillDetail(scopeWorkspaceId: String?, id: String, onLoaded: (SkillDetailDto?) -> Unit) {
        viewModelScope.launch {
            when (val result = skillRepository.detail(scopeWorkspaceId, id)) {
                is NetworkResult.Success -> onLoaded(result.data)
                is NetworkResult.Error -> {
                    _state.value = _state.value.copy(error = friendlyError(result))
                    onLoaded(null)
                }
            }
        }
    }

    fun clearMessages() {
        _state.value = _state.value.copy(error = null, notice = null)
    }

    private fun scopeWorkspaceId(): String? =
        if (_state.value.scope == "workspace") _state.value.workspaceId else null

    private fun refreshMcp() {
        viewModelScope.launch {
            when (val result = mcpRepository.list()) {
                is NetworkResult.Success -> _state.value = _state.value.copy(mcpServers = result.data)
                is NetworkResult.Error -> _state.value = _state.value.copy(error = friendlyError(result))
            }
        }
    }

    private fun refreshSkills() {
        viewModelScope.launch { refreshSkillsNow() }
    }

    private suspend fun refreshSkillsNow() {
        val scopeWs = scopeWorkspaceId()
        val skills = skillRepository.list(scopeWs)
        val runtime = skillRepository.runtimeSkills(scopeWs)
        _state.value = when (skills) {
            is NetworkResult.Success -> _state.value.copy(
                skills = skills.data,
                runtimeSkills = (runtime as? NetworkResult.Success)?.data ?: emptyList(),
            )
            is NetworkResult.Error -> _state.value.copy(error = friendlyError(skills))
        }
    }

    fun deleteRuntimeSkill(entry: RuntimeSkillDto) {
        viewModelScope.launch {
            _state.value = _state.value.copy(busy = true, error = null, notice = null)
            when (
                val result = skillRepository.deleteRuntimeSkill(
                    scopeWorkspaceId(),
                    entry.runtime,
                    entry.id,
                )
            ) {
                is NetworkResult.Success -> {
                    _state.value = _state.value.copy(
                        busy = false,
                        notice = "已从 ${runtimeLabel(entry.runtime)} 删除「${entry.name}」",
                    )
                    refreshSkills()
                }
                is NetworkResult.Error -> _state.value = _state.value.copy(
                    busy = false,
                    error = friendlyError(result),
                )
            }
        }
    }

    fun importZip(bytes: ByteArray, id: String?, overwrite: Boolean = false) {
        viewModelScope.launch {
            _state.value = _state.value.copy(
                busy = true,
                error = null,
                notice = null,
                importConflict = null,
            )
            when (val result = skillRepository.importZip(scopeWorkspaceId(), bytes, id, overwrite)) {
                is NetworkResult.Success -> {
                    _state.value = _state.value.copy(
                        busy = false,
                        notice = "已导入技能「${result.data.name}」",
                    )
                    refreshSkills()
                }
                is NetworkResult.Error ->
                    if (!overwrite && result.apiCode == "skill_exists") {
                        _state.value = _state.value.copy(
                            busy = false,
                            importConflict = ImportConflict(id, bytes),
                        )
                    } else {
                        _state.value = _state.value.copy(
                            busy = false,
                            error = friendlyError(result),
                        )
                    }
            }
        }
    }

    fun dismissImportConflict() {
        _state.value = _state.value.copy(importConflict = null)
    }

    private fun runtimeLabel(runtime: String): String = when (runtime) {
        "claude" -> "Claude Code"
        "codex" -> "Codex"
        "dsh" -> "DSH"
        "antigravity" -> "Antigravity"
        else -> runtime
    }
}
