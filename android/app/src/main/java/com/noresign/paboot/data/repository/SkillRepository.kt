package com.noresign.paboot.data.repository

import com.noresign.paboot.network.daemon.dto.RuntimeSkillDto
import com.noresign.paboot.network.daemon.dto.SkillDetailDto
import com.noresign.paboot.network.daemon.dto.SkillDto
import com.noresign.paboot.network.daemon.dto.SkillRuntimesRequest
import com.noresign.paboot.network.daemon.dto.UpsertSkillRequest
import com.noresign.paboot.network.http.NetworkResult
import javax.inject.Inject
import javax.inject.Singleton
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * 技能（SKILL.md）。
 *
 * [workspaceId] 为空 = 全局用户技能；非空 = 该工作区 `.paboot/skills`。
 */
@Singleton
class SkillRepository @Inject constructor(
    private val apiProvider: DaemonApiProvider,
) {

    suspend fun list(workspaceId: String?): NetworkResult<List<SkillDto>> = apiProvider.callApiMap(
        { if (workspaceId.isNullOrBlank()) it.skills() else it.workspaceSkills(workspaceId) },
    ) { it.skills }

    suspend fun detail(workspaceId: String?, id: String): NetworkResult<SkillDetailDto> = apiProvider.callApiMap(
        { if (workspaceId.isNullOrBlank()) it.skill(id) else it.workspaceSkill(workspaceId, id) },
    ) { it.skill }

    suspend fun upsert(
        workspaceId: String?,
        id: String,
        body: UpsertSkillRequest,
    ): NetworkResult<SkillDetailDto> = apiProvider.callApiMap(
        {
            if (workspaceId.isNullOrBlank()) {
                it.upsertSkill(id, body)
            } else {
                it.upsertWorkspaceSkill(workspaceId, id, body)
            }
        },
    ) { it.skill }

    suspend fun delete(workspaceId: String?, id: String): NetworkResult<Unit> = apiProvider.callApiUnit {
        if (workspaceId.isNullOrBlank()) it.deleteSkill(id) else it.deleteWorkspaceSkill(workspaceId, id)
    }

    /** 设置技能同步到哪些 runtime；返回保存后的列表。 */
    suspend fun setRuntimes(
        workspaceId: String?,
        id: String,
        runtimes: List<String>,
    ): NetworkResult<List<String>> {
        val body = SkillRuntimesRequest(runtimes)
        return apiProvider.callApiMap(
            {
                if (workspaceId.isNullOrBlank()) {
                    it.setSkillRuntimes(id, body)
                } else {
                    it.setWorkspaceSkillRuntimes(workspaceId, id, body)
                }
            },
        ) { it.runtimes }
    }

    /** Skills the runtimes already have in their own directories. */
    suspend fun runtimeSkills(workspaceId: String?): NetworkResult<List<RuntimeSkillDto>> = apiProvider.callApiMap(
        { if (workspaceId.isNullOrBlank()) it.runtimeSkills() else it.workspaceRuntimeSkills(workspaceId) },
    ) { it.skills }

    suspend fun deleteRuntimeSkill(
        workspaceId: String?,
        runtime: String,
        id: String,
    ): NetworkResult<Unit> = apiProvider.callApiUnit {
        if (workspaceId.isNullOrBlank()) {
            it.deleteRuntimeSkill(runtime, id)
        } else {
            it.deleteWorkspaceRuntimeSkill(workspaceId, runtime, id)
        }
    }

    suspend fun importZip(
        workspaceId: String?,
        bytes: ByteArray,
        id: String?,
        overwrite: Boolean,
    ): NetworkResult<SkillDetailDto> {
        val body = bytes.toRequestBody("application/zip".toMediaType())
        return apiProvider.callApiMap(
            {
                if (workspaceId.isNullOrBlank()) {
                    it.importSkill(id, if (overwrite) "1" else null, body)
                } else {
                    it.importWorkspaceSkill(workspaceId, id, if (overwrite) "1" else null, body)
                }
            },
        ) { it.skill }
    }
}
