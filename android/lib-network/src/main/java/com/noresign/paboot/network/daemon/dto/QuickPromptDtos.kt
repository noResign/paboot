package com.noresign.paboot.network.daemon.dto

import kotlinx.serialization.Serializable

/** paboot daemon wire 模型——快捷输入（Quick Prompts）。与 `daemon/src/types/api/quick-prompts.ts` 对齐。 */

@Serializable
data class QuickPromptDto(
    val id: String,
    /** `session` | `agent` */
    val scopeType: String = "session",
    val scopeId: String = "",
    /** 可选短标签；为空时客户端截取 content 前段展示。 */
    val label: String = "",
    val content: String = "",
    val sortOrder: Int = 0,
    val createdAt: Long = 0,
    val updatedAt: Long = 0,
)

@Serializable
data class QuickPromptsResponse(
    val prompts: List<QuickPromptDto> = emptyList(),
)

@Serializable
data class QuickPromptResponse(
    val prompt: QuickPromptDto,
)

@Serializable
data class CreateQuickPromptRequest(
    val scopeType: String,
    val scopeId: String,
    val label: String = "",
    val content: String,
)

@Serializable
data class UpdateQuickPromptRequest(
    val label: String? = null,
    val content: String? = null,
    val sortOrder: Int? = null,
)
