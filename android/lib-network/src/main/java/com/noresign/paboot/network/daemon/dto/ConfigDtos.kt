package com.noresign.paboot.network.daemon.dto

import kotlinx.serialization.Serializable

/** paboot daemon wire 模型——运行期动态配置。与 `daemon/src/types/api.ts` 对齐。 */

@Serializable
data class ConfigWorkspaceDto(
    val id: String,
    val name: String = "",
    val path: String = "",
    val isDefault: Boolean = false,
    val enabled: Boolean = true,
)

@Serializable
data class ServerConfigDto(
    val host: String = "",
    val port: Int = 0,
    val dataDir: String = "",
    val tls: Boolean = false,
    val restartRequired: List<String> = emptyList(),
)

/** 全局回复风格：`mode` = off | brief | detailed | custom。 */
@Serializable
data class ReplyStyleDto(
    // No default: with encodeDefaults=false a default would be omitted and a
    // "switch to brief" PATCH would send an empty object.
    val mode: String,
    val custom: String? = null,
)

@Serializable
data class ConfigResponse(
    val defaultPermissionMode: String = "auto",
    /** `local` on a personal machine; `server-strict` on a deployment. */
    val securityProfile: String = "local",
    /** Whether the active profile honors `permissionMode=bypass`. */
    val bypassAllowed: Boolean = true,
    val defaultWorkspaceId: String? = null,
    /** `<provider>:<model>`；Builtin 运行和 AI 生成 Bot/内阁的默认模型，null = 首个已配置模型。 */
    val defaultModel: String? = null,
    /** `<provider>:<model>`；null = 关闭自动整理。 */
    val memoryModel: String? = null,
    /** 全局回复风格；旧 daemon 不返回时视为 brief。 */
    val replyStyle: ReplyStyleDto? = null,
    val workspaces: List<ConfigWorkspaceDto> = emptyList(),
    val server: ServerConfigDto = ServerConfigDto(),
)

@Serializable
data class UpdateConfigRequest(
    val defaultPermissionMode: String? = null,
    val defaultWorkspaceId: String? = null,
    /** 传空字符串 `""` 清除默认模型（回退首个已配置模型）；null 省略该字段。 */
    val defaultModel: String? = null,
    /** 传空字符串 `""` 关闭记忆提取（不自动整理）；null 省略该字段。 */
    val memoryModel: String? = null,
    val replyStyle: ReplyStyleDto? = null,
)

@Serializable
data class ConfigUpdateResponse(
    val ok: Boolean = false,
    val config: ConfigResponse? = null,
)
