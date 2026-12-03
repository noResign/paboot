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
    /** scout | diverge | critique | synth */
    val phase: String = "",
    val round: Int = 0,
    val maxRounds: Int = 0,
    val planDocId: String? = null,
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
    val updatedAt: Long = 0,
)

@Serializable
data class PlansResponse(
    val plans: List<PlanSummaryDto> = emptyList(),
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
