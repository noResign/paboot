package com.noresign.paboot.data.repository

import com.noresign.paboot.network.daemon.dto.ApplyWorkspaceTemplateRequest
import com.noresign.paboot.network.daemon.dto.ConfigResponse
import com.noresign.paboot.network.daemon.dto.CreateWorkspaceRequest
import com.noresign.paboot.network.daemon.dto.DirectoriesResponse
import com.noresign.paboot.network.daemon.dto.ResetWorkspaceTemplateRequest
import com.noresign.paboot.network.daemon.dto.SpaceTemplateDto
import com.noresign.paboot.network.daemon.dto.UpdateConfigRequest
import com.noresign.paboot.network.daemon.dto.UpdateWorkspaceInstructionsRequest
import com.noresign.paboot.network.daemon.dto.UpdateWorkspaceRequest
import com.noresign.paboot.network.daemon.dto.WorkspaceDirsRequest
import com.noresign.paboot.network.daemon.dto.WorkspaceDto
import com.noresign.paboot.network.daemon.dto.WorkspaceInstructionsDto
import com.noresign.paboot.network.http.NetworkResult
import javax.inject.Inject
import javax.inject.Singleton

@Singleton
class WorkspaceRepository @Inject constructor(
    private val apiProvider: DaemonApiProvider,
) {

    suspend fun listWorkspaces(): NetworkResult<List<WorkspaceDto>> =
        apiProvider.callApiMap({ it.workspaces() }) { it.workspaces }

    suspend fun config(): NetworkResult<ConfigResponse> =
        apiProvider.callApi { it.config() }

    suspend fun updateConfig(request: UpdateConfigRequest): NetworkResult<ConfigResponse?> =
        apiProvider.callApiMap({ it.updateConfig(request) }) { it.config }

    suspend fun directories(path: String? = null, showHidden: Boolean? = null): NetworkResult<DirectoriesResponse> =
        apiProvider.callApi { it.directories(path, showHidden) }

    suspend fun listSpaceTemplates(): NetworkResult<List<SpaceTemplateDto>> =
        apiProvider.callApiMap({ it.spaceTemplates() }) { it.templates }

    suspend fun createWorkspace(
        path: String? = null,
        name: String? = null,
        managedCwd: Boolean = false,
        templateKey: String? = null,
    ): NetworkResult<WorkspaceDto> = when (
        val r = apiProvider.callApi {
            it.createWorkspace(
                CreateWorkspaceRequest(
                    name = name?.takeIf { n -> n.isNotBlank() },
                    path = if (managedCwd) null else path,
                    managedCwd = if (managedCwd) true else null,
                    templateKey = templateKey?.takeIf { k -> k.isNotBlank() },
                ),
            )
        }
    ) {
        is NetworkResult.Success -> r.data.workspace?.let { NetworkResult.Success(it) }
            ?: NetworkResult.Error(-2, "daemon 未返回 workspace")
        is NetworkResult.Error -> r
    }

    suspend fun applyWorkspaceTemplate(
        workspaceId: String,
        templateKey: String?,
    ): NetworkResult<Unit> = apiProvider.callApiUnit {
        it.applyWorkspaceTemplate(workspaceId, ApplyWorkspaceTemplateRequest(templateKey = templateKey))
    }

    suspend fun resetWorkspaceTemplate(
        workspaceId: String,
        docs: Boolean = true,
        bots: Boolean = true,
    ): NetworkResult<Unit> = apiProvider.callApiUnit {
        it.resetWorkspaceTemplate(workspaceId, ResetWorkspaceTemplateRequest(docs = docs, bots = bots))
    }

    suspend fun getInstructions(workspaceId: String): NetworkResult<WorkspaceInstructionsDto> =
        apiProvider.callApi { it.workspaceInstructions(workspaceId) }

    suspend fun saveInstructions(
        workspaceId: String,
        content: String,
    ): NetworkResult<WorkspaceInstructionsDto> = apiProvider.callApi {
        it.updateWorkspaceInstructions(workspaceId, UpdateWorkspaceInstructionsRequest(content))
    }

    suspend fun updateWorkspace(
        workspaceId: String,
        name: String? = null,
        enabled: Boolean? = null,
    ): NetworkResult<Unit> = apiProvider.callApiUnit {
        it.updateWorkspace(workspaceId, UpdateWorkspaceRequest(name = name, enabled = enabled))
    }

    /** [cascade] 为 true 时连该工作区下的会话（含聊天记录与事件）一起删掉。 */
    suspend fun deleteWorkspace(workspaceId: String, cascade: Boolean = false): NetworkResult<Unit> =
        apiProvider.callApiUnit { it.deleteWorkspace(workspaceId, cascade) }

    /** 授予工作区一个额外目录；返回更新后的完整列表。 */
    suspend fun addDir(workspaceId: String, path: String): NetworkResult<List<String>> =
        apiProvider.callApiMap({ it.addWorkspaceDir(workspaceId, WorkspaceDirsRequest(path)) }) { it.dirs }

    suspend fun removeDir(workspaceId: String, path: String): NetworkResult<List<String>> =
        apiProvider.callApiMap({ it.removeWorkspaceDir(workspaceId, WorkspaceDirsRequest(path)) }) { it.dirs }

    /** 浏览快捷方式：只多一个文件 Tab 的 tab，不授予 agent 权限。返回更新后的完整列表。 */
    suspend fun addShortcut(workspaceId: String, path: String): NetworkResult<List<String>> =
        apiProvider.callApiMap({ it.addWorkspaceShortcut(workspaceId, WorkspaceDirsRequest(path)) }) { it.shortcutDirs }

    suspend fun removeShortcut(workspaceId: String, path: String): NetworkResult<List<String>> =
        apiProvider.callApiMap({ it.removeWorkspaceShortcut(workspaceId, WorkspaceDirsRequest(path)) }) { it.shortcutDirs }
}
