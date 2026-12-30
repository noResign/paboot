package com.noresign.paboot.network.daemon.dto

import kotlinx.serialization.Serializable

/**
 * Memory v2 wire 模型。与 `daemon/src/types/api/memory.ts` 的 `MemoryItemDto` /
 * `MemoryEpisodeDto` / `MemoryBriefDto` / `MemoryStatusDto` 对齐；
 * 移动端提供浏览、编辑确认与忘记，工作区开关配置留在桌面端。
 */

@Serializable
data class MemoryItemEvidenceDto(
    val sourceId: String = "",
    val quote: String? = null,
)

@Serializable
data class MemoryItemDto(
    val id: String = "",
    val scope: String = "",
    val scopeLabel: String = "",
    val endId: String? = null,
    val agentId: String? = null,
    val agentName: String? = null,
    val category: String = "context",
    val topicKey: String = "",
    val content: String = "",
    val keywords: List<String> = emptyList(),
    val authority: String = "derived",
    val shareClass: String? = null,
    val promotedFrom: String? = null,
    val confidence: Double = 0.0,
    val importance: Double = 0.0,
    val sensitivity: String = "normal",
    val status: String = "active",
    val hitCount: Int = 0,
    val lastUsedAt: Long? = null,
    val evidence: List<MemoryItemEvidenceDto> = emptyList(),
    val createdAt: Long = 0,
    val updatedAt: Long = 0,
)

@Serializable
data class MemoryItemsResponse(
    val items: List<MemoryItemDto> = emptyList(),
)

@Serializable
data class MemoryItemResponse(
    val item: MemoryItemDto? = null,
)

@Serializable
data class CreateMemoryItemRequest(
    val category: String,
    val content: String,
    val topicKey: String? = null,
    val keywords: List<String>? = null,
    val sensitivity: String? = null,
    val agentId: String? = null,
)

@Serializable
data class UpdateMemoryItemRequest(
    val category: String? = null,
    val topicKey: String? = null,
    val content: String? = null,
    val keywords: List<String>? = null,
    val sensitivity: String? = null,
)

@Serializable
data class MemoryBriefDto(
    val scope: String = "",
    val markdown: String = "",
    val charCount: Int = 0,
    val usedItemIds: List<String> = emptyList(),
    val truncated: Boolean = false,
    val builtAt: Long = 0,
)

@Serializable
data class MemoryStatusDto(
    val scope: String = "",
    val pendingSources: Int = 0,
    val lastConsolidatedAt: Long? = null,
    val lastSuccessAt: Long? = null,
    val consecutiveFailures: Int = 0,
    val extractionModel: String? = null,
    val modelAvailable: Boolean = false,
    val enabled: Boolean = true,
)

@Serializable
data class MemoryEpisodeDto(
    val id: String = "",
    val scope: String = "",
    val scopeLabel: String = "",
    val endId: String? = null,
    val sessionId: String = "",
    val lastRunId: String? = null,
    val title: String = "",
    val summary: String = "",
    val outcomes: List<String> = emptyList(),
    val handoff: String = "",
    val filesRead: List<String> = emptyList(),
    val filesModified: List<String> = emptyList(),
    val createdAt: Long = 0,
    val updatedAt: Long = 0,
)

@Serializable
data class MemoryEpisodesResponse(
    val episodes: List<MemoryEpisodeDto> = emptyList(),
)

@Serializable
data class MemorySearchHitDto(
    val kind: String = "item",
    val id: String = "",
    val scope: String = "",
    val endId: String? = null,
    val title: String = "",
    val snippet: String = "",
    val score: Double = 0.0,
    val category: String? = null,
    val path: String? = null,
    val files: List<String> = emptyList(),
)

@Serializable
data class MemorySearchResponse(
    val hits: List<MemorySearchHitDto> = emptyList(),
)

@Serializable
data class WorkspaceMemoryDto(
    val workspaceId: String = "",
    val enabled: Boolean = false,
    val injectionEnabled: Boolean = true,
    val profileMode: String? = null,
    val lifeReadable: Boolean? = null,
    val providerOverride: String? = null,
)

@Serializable
data class MemorySessionModeRequest(
    val sessionId: String,
    val mode: String,
)

@Serializable
data class MemorySessionModeResponse(
    val sessionId: String = "",
    val mode: String = "normal",
)
