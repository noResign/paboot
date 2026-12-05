package com.noresign.paboot.data.repository

import com.noresign.paboot.data.local.SettingsStore
import com.noresign.paboot.network.daemon.PabootApi
import com.noresign.paboot.network.daemon.PabootClient
import com.noresign.paboot.network.daemon.dto.RuntimeSkillDto
import com.noresign.paboot.network.daemon.dto.SkillDetailDto
import com.noresign.paboot.network.daemon.dto.SkillDto
import com.noresign.paboot.network.daemon.dto.SkillRuntimesRequest
import com.noresign.paboot.network.daemon.dto.UpsertSkillRequest
import com.noresign.paboot.network.http.NetworkResult
import com.noresign.paboot.network.http.safeApiCall
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * 技能（SKILL.md）。
 *
 * [workspaceId] 为空 = 全局用户技能；非空 = 该工作区 `.paboot/skills`。
 */
class SkillRepository(
    private val settings: SettingsStore = SettingsStore,
) {

    private fun api(): PabootApi? {
        val url = settings.baseUrl ?: return null
        val token = settings.token ?: return null
        return PabootClient.create(url, token)
    }

    suspend fun list(workspaceId: String?): NetworkResult<List<SkillDto>> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        val result = safeApiCall {
            if (workspaceId.isNullOrBlank()) api.skills() else api.workspaceSkills(workspaceId)
        }
        return when (result) {
            is NetworkResult.Success -> NetworkResult.Success(result.data.skills)
            is NetworkResult.Error -> result
        }
    }

    suspend fun detail(workspaceId: String?, id: String): NetworkResult<SkillDetailDto> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        val result = safeApiCall {
            if (workspaceId.isNullOrBlank()) api.skill(id) else api.workspaceSkill(workspaceId, id)
        }
        return when (result) {
            is NetworkResult.Success -> NetworkResult.Success(result.data.skill)
            is NetworkResult.Error -> result
        }
    }

    suspend fun upsert(
        workspaceId: String?,
        id: String,
        body: UpsertSkillRequest,
    ): NetworkResult<SkillDetailDto> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        val result = safeApiCall {
            if (workspaceId.isNullOrBlank()) {
                api.upsertSkill(id, body)
            } else {
                api.upsertWorkspaceSkill(workspaceId, id, body)
            }
        }
        return when (result) {
            is NetworkResult.Success -> NetworkResult.Success(result.data.skill)
            is NetworkResult.Error -> result
        }
    }

    suspend fun delete(workspaceId: String?, id: String): NetworkResult<Unit> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        val result = safeApiCall {
            if (workspaceId.isNullOrBlank()) api.deleteSkill(id) else api.deleteWorkspaceSkill(workspaceId, id)
        }
        return when (result) {
            is NetworkResult.Success -> NetworkResult.Success(Unit)
            is NetworkResult.Error -> result
        }
    }

    /** 设置技能同步到哪些 runtime；返回保存后的列表。 */
    suspend fun setRuntimes(
        workspaceId: String?,
        id: String,
        runtimes: List<String>,
    ): NetworkResult<List<String>> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        val body = SkillRuntimesRequest(runtimes)
        val result = safeApiCall {
            if (workspaceId.isNullOrBlank()) {
                api.setSkillRuntimes(id, body)
            } else {
                api.setWorkspaceSkillRuntimes(workspaceId, id, body)
            }
        }
        return when (result) {
            is NetworkResult.Success -> NetworkResult.Success(result.data.runtimes)
            is NetworkResult.Error -> result
        }
    }

    /** Skills the runtimes already have in their own directories. */
    suspend fun runtimeSkills(workspaceId: String?): NetworkResult<List<RuntimeSkillDto>> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        val result = safeApiCall {
            if (workspaceId.isNullOrBlank()) api.runtimeSkills() else api.workspaceRuntimeSkills(workspaceId)
        }
        return when (result) {
            is NetworkResult.Success -> NetworkResult.Success(result.data.skills)
            is NetworkResult.Error -> result
        }
    }

    suspend fun deleteRuntimeSkill(
        workspaceId: String?,
        runtime: String,
        id: String,
    ): NetworkResult<Unit> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        val result = safeApiCall {
            if (workspaceId.isNullOrBlank()) {
                api.deleteRuntimeSkill(runtime, id)
            } else {
                api.deleteWorkspaceRuntimeSkill(workspaceId, runtime, id)
            }
        }
        return when (result) {
            is NetworkResult.Success -> NetworkResult.Success(Unit)
            is NetworkResult.Error -> result
        }
    }

    suspend fun importZip(
        workspaceId: String?,
        bytes: ByteArray,
        id: String?,
        overwrite: Boolean,
    ): NetworkResult<SkillDetailDto> {
        val api = api() ?: return NetworkResult.Error(-2, "未配置连接")
        val body = bytes.toRequestBody("application/zip".toMediaType())
        val result = safeApiCall {
            if (workspaceId.isNullOrBlank()) {
                api.importSkill(id, if (overwrite) "1" else null, body)
            } else {
                api.importWorkspaceSkill(workspaceId, id, if (overwrite) "1" else null, body)
            }
        }
        return when (result) {
            is NetworkResult.Success -> NetworkResult.Success(result.data.skill)
            is NetworkResult.Error -> result
        }
    }
}
