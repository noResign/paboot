package com.noresign.paboot.network.daemon.dto

import kotlinx.serialization.Serializable

/** paboot daemon wire 模型——Workspace 与目录选择器。与 `daemon/src/types/api.ts` 对齐。 */

@Serializable
data class WorkspaceDto(
    val id: String,
    val name: String = "",
    /** 主目录，也是新会话的 spawn cwd。 */
    val path: String = "",
    /** 额外授予该工作区的目录；该工作区所有会话都继承。 */
    val dirs: List<String> = emptyList(),
    /**
     * 文件 Tab 的浏览书签。与 [dirs] 不同，它**不授予 agent 任何权限**，
     * 只是多一个可切换的 tab；分开存就是为了不让两者混淆。
     */
    val shortcutDirs: List<String> = emptyList(),
    val isDefault: Boolean = false,
    /** 旧客户端的兼容镜像；新代码用 [builtinKey] 判断受管空间。 */
    val isBuiltin: Boolean = false,
    /** 内置空间定义的身份；null = 用户自建工作区。 */
    val builtinKey: String? = null,
    /** 绑定的空间模版 key（可被多个工作区复用）。 */
    val templateKey: String? = null,
    /** 最近一次套用的模版版本。 */
    val templateVersion: String? = null,
    /** 为 true 时表示主目录是 daemon 托管的多仓库容器目录。 */
    val managedCwd: Boolean = false,
    /** 已绑定空间模版的只读元信息（UI 清单、能力摘要）。 */
    val templateMeta: WorkspaceTemplateMetaDto? = null,
    /** `dev` | `life`；旧 daemon 不发时按 dev 处理。 */
    val family: String = "dev",
    /** `off` | `portable` | `full`；只有 life 有意义。 */
    val profileMode: String = "portable",
    /** dev 专用：life 是否可单向读；默认关。 */
    val lifeReadable: Boolean = false,
    /** 新建会话默认 runtime；null = 跟随全局（claude）。 */
    val defaultRuntime: String? = null,
    /** 新建会话默认权限模式；null = 跟随全局。 */
    val defaultPermissionMode: String? = null,
    val enabled: Boolean = true,
    val sessionCount: Int = 0,
    val createdAt: Long = 0,
    val lastUsedAt: Long = 0,
)

@Serializable
data class WorkspaceDirsRequest(
    val path: String,
)

@Serializable
data class WorkspaceDirsResponse(
    val ok: Boolean = false,
    val dirs: List<String> = emptyList(),
)

@Serializable
data class WorkspaceShortcutsResponse(
    val ok: Boolean = false,
    val shortcutDirs: List<String> = emptyList(),
)

@Serializable
data class WorkspacesResponse(
    val workspaces: List<WorkspaceDto> = emptyList(),
)

@Serializable
data class CreateWorkspaceRequest(
    val name: String? = null,
    val path: String? = null,
    val managedCwd: Boolean? = null,
    val templateKey: String? = null,
    val dirs: List<String>? = null,
)

@Serializable
data class UpdateWorkspaceRequest(
    val name: String? = null,
    val isDefault: Boolean? = null,
    val enabled: Boolean? = null,
    val defaultRuntime: String? = null,
    val defaultPermissionMode: String? = null,
)

@Serializable
data class WorkspaceResponse(
    val ok: Boolean = false,
    val workspace: WorkspaceDto? = null,
)

@Serializable
data class DirectoryEntryDto(
    val name: String,
    val path: String,
    val isWorkspace: Boolean = false,
)

@Serializable
data class DirectoriesResponse(
    val path: String = "",
    val parent: String? = null,
    val entries: List<DirectoryEntryDto> = emptyList(),
)

@Serializable
data class SpaceUiQuickActionDto(
    val id: String = "",
    val label: String = "",
    val description: String? = null,
    val botKey: String? = null,
    val prompt: String = "",
)

@Serializable
data class SpaceUiNavItemDto(
    val id: String = "",
    val label: String = "",
    val icon: String? = null,
    val order: Int? = null,
    val viewKey: String = "",
)

@Serializable
data class SpaceUiManifestDto(
    val icon: String? = null,
    val accent: String? = null,
    val tagline: String? = null,
    val modules: List<String> = emptyList(),
    val uiProfile: String? = null,
    val quickActions: List<SpaceUiQuickActionDto> = emptyList(),
    val navItems: List<SpaceUiNavItemDto> = emptyList(),
)

@Serializable
data class SpaceTemplateBotPreviewDto(
    val key: String = "",
    val name: String = "",
    val summary: String = "",
    val avatar: String? = null,
    val readOnly: Boolean = false,
)

@Serializable
data class SpaceTemplateDto(
    val key: String = "",
    val name: String = "",
    val description: String = "",
    val mode: String = "reusable",
    val family: String = "dev",
    val order: Int = 1000,
    val version: String = "1.0.0",
    val hasBin: Boolean = false,
    val hasSkills: Boolean = false,
    val hasMcp: Boolean = false,
    val skillIds: List<String> = emptyList(),
    val bots: List<SpaceTemplateBotPreviewDto> = emptyList(),
    val ui: SpaceUiManifestDto? = null,
)

@Serializable
data class WorkspaceTemplateMetaDto(
    val key: String = "",
    val name: String = "",
    val description: String = "",
    val mode: String = "reusable",
    val version: String = "1.0.0",
    val hasBin: Boolean = false,
    val hasSkills: Boolean = false,
    val hasMcp: Boolean = false,
    val botCount: Int = 0,
    val ui: SpaceUiManifestDto? = null,
)

@Serializable
data class SpaceTemplatesResponse(
    val templates: List<SpaceTemplateDto> = emptyList(),
)

@Serializable
data class ApplyWorkspaceTemplateRequest(
    // Omit default value so kotlinx.serialization (encodeDefaults = false) always
    // emits `"templateKey": null` when unbinding a template.
    val templateKey: String?,
)

@Serializable
data class ApplyWorkspaceTemplateResponse(
    val ok: Boolean = false,
    val workspace: WorkspaceDto? = null,
    val seededDocs: List<String> = emptyList(),
    val seededBots: List<String> = emptyList(),
)

@Serializable
data class ResetWorkspaceTemplateRequest(
    val docs: Boolean = true,
    val bots: Boolean = true,
)

@Serializable
data class ResetWorkspaceTemplateResponse(
    val ok: Boolean = false,
    val workspace: WorkspaceDto? = null,
    val restoredDocs: List<String> = emptyList(),
    val restoredBots: List<String> = emptyList(),
)

@Serializable
data class WorkspaceInstructionsDto(
    val files: List<String> = emptyList(),
    val source: String? = null,
    val content: String = "",
    val updatedAt: Long? = null,
    val diverged: Boolean = false,
    /** `"repo"` (CLAUDE.md / AGENTS.md) or `"workspace_doc"` (WORKSPACE.md). */
    val backing: String? = null,
)

@Serializable
data class UpdateWorkspaceInstructionsRequest(
    val content: String,
)
