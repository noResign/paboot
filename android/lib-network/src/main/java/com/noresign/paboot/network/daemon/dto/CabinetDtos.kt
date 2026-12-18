package com.noresign.paboot.network.daemon.dto

import kotlinx.serialization.Serializable

/**
 * 内阁（panel）与方案（plan）的 wire 模型，与 `daemon/src/types/api.ts` 对齐。
 * 移动端本期只同步类型，不接页面。
 */

@Serializable
data class AdvisorDraftDto(
    val name: String,
    val summary: String = "",
    val instructions: String = "",
    val model: String? = null,
    /** null = builtin；否则是已注册的 runtime id。 */
    val runtime: String? = null,
)

/** 工作区级可复用阁员（班子），独立于 agents 表。 */
@Serializable
data class AdvisorTemplateDto(
    val id: String = "",
    val workspaceId: String = "",
    val name: String = "",
    val summary: String = "",
    val instructions: String = "",
    val model: String? = null,
    /** null = builtin；否则是已注册的 runtime id。 */
    val runtime: String? = null,
    /** 来自哪位会议成员；手动创建的模板为 null。 */
    val sourceAgentId: String? = null,
    val createdAt: Long = 0,
    val updatedAt: Long = 0,
)

@Serializable
data class AdvisorTemplatesResponse(
    val advisors: List<AdvisorTemplateDto> = emptyList(),
)

/** 按 name upsert。 */
@Serializable
data class SaveAdvisorTemplateRequest(
    val name: String,
    val summary: String = "",
    val instructions: String,
    val model: String? = null,
    val runtime: String? = null,
)

@Serializable
data class AdvisorTemplateResponse(
    val advisor: AdvisorTemplateDto? = null,
)

/** 部分编辑；不改 source_agent_id。 */
@Serializable
data class UpdateAdvisorTemplateRequest(
    val name: String? = null,
    val summary: String? = null,
    val instructions: String? = null,
    val model: String? = null,
    val runtime: String? = null,
)

@Serializable
data class DraftPanelRequest(
    val idea: String,
    val count: Int? = null,
    val includeWorkspace: Boolean? = null,
)

@Serializable
data class DraftPanelResponse(
    val advisors: List<AdvisorDraftDto> = emptyList(),
)

@Serializable
data class CreatePanelRequest(
    val idea: String,
    val advisors: List<AdvisorDraftDto> = emptyList(),
    val maxRounds: Int? = null,
    /** 默认 true；快速档可关掉每轮摘要，省一次调用。 */
    val digest: Boolean? = null,
)

@Serializable
data class CreatePanelResponse(
    val panelId: String = "",
    val sessionId: String = "",
)

@Serializable
data class PanelSummaryDto(
    val id: String = "",
    val sessionId: String = "",
    val title: String = "",
    val idea: String = "",
    /** pending | scouting | debating | synthesizing | done | failed | cancelled | interrupted */
    val status: String = "",
    /** scout | diverge | critique | synth | digest */
    val phase: String = "",
    val round: Int = 0,
    val maxRounds: Int = 0,
    val planDocId: String? = null,
    val error: String? = null,
    val createdAt: Long = 0,
    val updatedAt: Long = 0,
)

@Serializable
data class PanelParticipantDto(
    val agentId: String = "",
    val name: String = "",
    val summary: String = "",
    /** leader | member */
    val role: String = "",
)

/** 轮/整场会议的模型调用统计（尽力而为）。 */
@Serializable
data class PanelUsageDto(
    val calls: Int = 0,
    val inputTokens: Int = 0,
    val outputTokens: Int = 0,
    val costUsd: Double? = null,
    val ms: Long = 0,
)

/** 一轮会议，由 panel tasks 推导；round 0 是勘察。 */
@Serializable
data class PanelRoundDto(
    val round: Int = 0,
    val phase: String = "",
    /** 本轮首条已提交消息所属 run；客户端据此插分隔条。 */
    val firstRunId: String? = null,
    /** 每轮摘要消息所属 run。 */
    val summaryRunId: String? = null,
    val summary: String? = null,
    val done: Int = 0,
    val failed: Int = 0,
    val total: Int = 0,
    val startedAt: Long = 0,
    val endedAt: Long? = null,
    val usage: PanelUsageDto? = null,
)

@Serializable
data class PanelFailureDto(
    val agentId: String = "",
    val name: String = "",
    val taskId: String = "",
    val error: String = "",
)

/** 轮间排队的指令；kind 决定哪些字段有值。 */
@Serializable
data class PanelOpDto(
    val id: String = "",
    /** note | rerun | converge | extend */
    val kind: String = "",
    val text: String? = null,
    val agentId: String? = null,
    val createdAt: Long = 0,
)

@Serializable
data class PanelOpsResponse(
    val ops: List<PanelOpDto> = emptyList(),
)

@Serializable
data class PanelOpResponse(
    val op: PanelOpDto? = null,
)

@Serializable
data class PanelDto(
    val id: String = "",
    val sessionId: String = "",
    val title: String = "",
    val idea: String = "",
    val status: String = "",
    val phase: String = "",
    val round: Int = 0,
    val maxRounds: Int = 0,
    val planDocId: String? = null,
    val createdAt: Long = 0,
    val updatedAt: Long = 0,
    val workspaceId: String = "",
    val error: String? = null,
    val participants: List<PanelParticipantDto> = emptyList(),
    val rounds: List<PanelRoundDto> = emptyList(),
    val failures: List<PanelFailureDto> = emptyList(),
    val usage: PanelUsageDto? = null,
    val extendCap: Int? = null,
    val maxTotalRounds: Int? = null,
)

@Serializable
data class PanelsResponse(
    val panels: List<PanelSummaryDto> = emptyList(),
)

@Serializable
data class PanelDetailResponse(
    val panel: PanelDto? = null,
)

@Serializable
data class SessionPanelResponse(
    val panel: PanelDto? = null,
)

@Serializable
data class PanelNotesRequest(
    val text: String,
    /** 定向补充；null = 所有阁员。 */
    val agentId: String? = null,
)

@Serializable
data class ContinuePanelRequest(
    val prompt: String,
    val rounds: Int? = null,
)

@Serializable
data class ContinuePanelResponse(
    val panel: PanelDto? = null,
    val turnId: String = "",
)

@Serializable
data class PlanProgressDto(
    val done: Int = 0,
    val total: Int = 0,
)

@Serializable
data class PlanSummaryDto(
    val id: String = "",
    val title: String = "",
    val summary: String? = null,
    val path: String = "",
    /** draft | implementing | done | abandoned */
    val status: String = "",
    val authority: String = "derived",
    val reviewStatus: String = "confirmed",
    val sourceSessionId: String? = null,
    val implementationSessionId: String? = null,
    val baseCommit: String? = null,
    val stale: Boolean = false,
    val progress: PlanProgressDto? = null,
    val readyToClose: Boolean = false,
    val updatedAt: Long = 0,
)

@Serializable
data class PlansResponse(
    val plans: List<PlanSummaryDto> = emptyList(),
)

@Serializable
data class PlanVersionDto(
    val id: String = "",
    val version: Int = 0,
    val at: Long = 0,
    /** user | agent */
    val author: String = "user",
    val title: String = "",
    val bytes: Long = 0,
    val pinned: Boolean = false,
)

@Serializable
data class PlanVersionsResponse(
    val versions: List<PlanVersionDto> = emptyList(),
)

@Serializable
data class PlanVersionDetailResponse(
    val version: PlanVersionDto? = null,
    val body: String = "",
)

@Serializable
data class PlanDiffHunkDto(
    val oldStart: Int = 0,
    val oldLines: Int = 0,
    val newStart: Int = 0,
    val newLines: Int = 0,
    val lines: List<String> = emptyList(),
)

@Serializable
data class PlanDiffDto(
    val from: String? = null,
    val to: String? = null,
    val additions: Int = 0,
    val deletions: Int = 0,
    val hunks: List<PlanDiffHunkDto> = emptyList(),
)

@Serializable
data class PlanResponse(
    val plan: PlanSummaryDto? = null,
)

@Serializable
data class ImplementPlanRequest(
    val confirm: Boolean? = null,
    /** 实现会话使用的 runtime；null = 工作区默认。 */
    val runtime: String? = null,
)

@Serializable
data class ImplementPlanResponse(
    val sessionId: String = "",
    val created: Boolean = false,
    val turn: TurnDispatchDto? = null,
)

@Serializable
data class AddressedAgentDto(
    val agentId: String = "",
    val name: String = "",
    val source: String = "",
)

@Serializable
data class TurnDroppedAgentDto(
    val id: String = "",
    val name: String = "",
    val reason: String = "",
)

@Serializable
data class TurnTaskDto(
    val id: String = "",
    val agentId: String = "",
    val source: String = "",
    val status: String = "",
)

/** `POST /turns` / implement 返回的 turn 摘要（移动端暂未调用）。 */
@Serializable
data class TurnDispatchDto(
    val turnId: String = "",
    val addressed: List<AddressedAgentDto> = emptyList(),
    val dropped: List<TurnDroppedAgentDto> = emptyList(),
    val tasks: List<TurnTaskDto> = emptyList(),
)
