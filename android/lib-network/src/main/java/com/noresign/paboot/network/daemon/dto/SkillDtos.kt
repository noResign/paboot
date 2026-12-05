package com.noresign.paboot.network.daemon.dto

import kotlinx.serialization.Serializable

/** 技能（SKILL.md）。与 `daemon/src/types/api.ts` 对齐。 */
/** 老 daemon 不返回 runtimes 时按「三个全同步」处理，和 daemon 的缺省语义一致。 */
private val defaultRuntimes = listOf("claude", "codex", "dsh")

@Serializable
data class SkillDto(
    val id: String,
    val name: String,
    val description: String,
    val whenToUse: String? = null,
    /** `workspace` | `user` */
    val source: String = "user",
    /** `user` | `workspace` */
    val scope: String = "user",
    val workspaceId: String? = null,
    /** 同步到哪些 runtime（`claude` / `codex` / `dsh`）；空表示只存 paboot。 */
    val runtimes: List<String> = defaultRuntimes,
)

@Serializable
data class SkillsResponse(
    val skills: List<SkillDto> = emptyList(),
)

@Serializable
data class SkillFileDto(
    val path: String,
    val size: Long = 0,
)

/** 文本文件内容，用于 AI 生成 / 保存时写入。 */
@Serializable
data class SkillFileInput(
    val path: String,
    val content: String,
)

@Serializable
data class SkillDetailDto(
    val id: String,
    val name: String,
    val description: String,
    val whenToUse: String? = null,
    val source: String = "user",
    val scope: String = "user",
    val workspaceId: String? = null,
    val runtimes: List<String> = defaultRuntimes,
    val body: String = "",
    val allowedTools: List<String> = emptyList(),
    /** 技能目录里的全部文件（含 SKILL.md）。 */
    val files: List<SkillFileDto> = emptyList(),
)

@Serializable
data class SkillResponse(
    val skill: SkillDetailDto,
)

@Serializable
data class SkillRuntimesRequest(
    val runtimes: List<String>,
)

@Serializable
data class SkillRuntimesResponse(
    val ok: Boolean = false,
    val id: String = "",
    val runtimes: List<String> = emptyList(),
)

@Serializable
data class UpsertSkillRequest(
    val name: String? = null,
    val description: String,
    val whenToUse: String? = null,
    val allowedTools: List<String>? = null,
    val body: String,
    /** 仅新建 / AI 草稿时携带；编辑已有技能时省略以保留原包内文件。 */
    val files: List<SkillFileInput>? = null,
)

/** Runtime 自己目录里已有的技能（含其他工具安装的）。 */
@Serializable
data class RuntimeSkillDto(
    /** `claude` | `codex` | `dsh` */
    val runtime: String,
    val id: String,
    val name: String,
    val description: String,
    val whenToUse: String? = null,
    val path: String,
    /** `dir` | `file` */
    val layout: String = "dir",
    val symlink: Boolean = false,
    val managedByPaboot: Boolean = false,
)

@Serializable
data class RuntimeSkillsResponse(
    val skills: List<RuntimeSkillDto> = emptyList(),
)
