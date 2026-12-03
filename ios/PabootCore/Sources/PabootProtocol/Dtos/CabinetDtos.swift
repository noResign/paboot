/// Cabinet (panel) and plan wire models. Mobile only syncs the types for now;
/// the UI stays on desktop in this release.
import Foundation

public struct AdvisorDraftDto: Codable, Equatable, Sendable {
    public let name: String
    public let summary: String
    public let instructions: String
    public let model: String?
    /// nil = builtin; otherwise a registered runtime id.
    public let runtime: String?

    public init(
        name: String,
        summary: String = "",
        instructions: String = "",
        model: String? = nil,
        runtime: String? = nil
    ) {
        self.name = name
        self.summary = summary
        self.instructions = instructions
        self.model = model
        self.runtime = runtime
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        summary = try c.decodeIfPresent(String.self, forKey: .summary) ?? ""
        instructions = try c.decodeIfPresent(String.self, forKey: .instructions) ?? ""
        model = try c.decodeIfPresent(String.self, forKey: .model)
        runtime = try c.decodeIfPresent(String.self, forKey: .runtime)
    }

    private enum CodingKeys: String, CodingKey { case name, summary, instructions, model, runtime }
}

public struct DraftPanelRequest: Encodable, Equatable, Sendable {
    public let idea: String
    public let count: Int?
    public let includeWorkspace: Bool?

    public init(idea: String, count: Int? = nil, includeWorkspace: Bool? = nil) {
        self.idea = idea
        self.count = count
        self.includeWorkspace = includeWorkspace
    }
}

public struct DraftPanelResponse: Decodable, Equatable, Sendable {
    public let advisors: [AdvisorDraftDto]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        advisors = try c.decodeIfPresent([AdvisorDraftDto].self, forKey: .advisors) ?? []
    }

    private enum CodingKeys: String, CodingKey { case advisors }
}

public struct CreatePanelRequest: Encodable, Equatable, Sendable {
    public let idea: String
    public let advisors: [AdvisorDraftDto]
    public let maxRounds: Int?

    public init(idea: String, advisors: [AdvisorDraftDto], maxRounds: Int? = nil) {
        self.idea = idea
        self.advisors = advisors
        self.maxRounds = maxRounds
    }
}

public struct CreatePanelResponse: Decodable, Equatable, Sendable {
    public let panelId: String
    public let sessionId: String

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        panelId = try c.decodeIfPresent(String.self, forKey: .panelId) ?? ""
        sessionId = try c.decodeIfPresent(String.self, forKey: .sessionId) ?? ""
    }

    private enum CodingKeys: String, CodingKey { case panelId, sessionId }
}

public struct PanelSummaryDto: Decodable, Equatable, Sendable {
    public let id: String
    public let sessionId: String
    public let title: String
    public let idea: String
    /// pending | scouting | debating | synthesizing | done | failed | cancelled | interrupted
    public let status: String
    /// scout | diverge | critique | synth
    public let phase: String
    public let round: Int
    public let maxRounds: Int
    public let planDocId: String?
    public let createdAt: Int64
    public let updatedAt: Int64

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decodeIfPresent(String.self, forKey: .id) ?? ""
        sessionId = try c.decodeIfPresent(String.self, forKey: .sessionId) ?? ""
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        idea = try c.decodeIfPresent(String.self, forKey: .idea) ?? ""
        status = try c.decodeIfPresent(String.self, forKey: .status) ?? ""
        phase = try c.decodeIfPresent(String.self, forKey: .phase) ?? ""
        round = try c.decodeIfPresent(Int.self, forKey: .round) ?? 0
        maxRounds = try c.decodeIfPresent(Int.self, forKey: .maxRounds) ?? 0
        planDocId = try c.decodeIfPresent(String.self, forKey: .planDocId)
        createdAt = try c.decodeIfPresent(Int64.self, forKey: .createdAt) ?? 0
        updatedAt = try c.decodeIfPresent(Int64.self, forKey: .updatedAt) ?? 0
    }

    private enum CodingKeys: String, CodingKey {
        case id, sessionId, title, idea, status, phase, round, maxRounds
        case planDocId, createdAt, updatedAt
    }
}

public struct PanelParticipantDto: Decodable, Equatable, Sendable {
    public let agentId: String
    public let name: String
    public let summary: String
    /// leader | member
    public let role: String

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        agentId = try c.decodeIfPresent(String.self, forKey: .agentId) ?? ""
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        summary = try c.decodeIfPresent(String.self, forKey: .summary) ?? ""
        role = try c.decodeIfPresent(String.self, forKey: .role) ?? ""
    }

    private enum CodingKeys: String, CodingKey { case agentId, name, summary, role }
}

public struct PanelDto: Decodable, Equatable, Sendable {
    public let id: String
    public let sessionId: String
    public let title: String
    public let idea: String
    public let status: String
    public let phase: String
    public let round: Int
    public let maxRounds: Int
    public let planDocId: String?
    public let createdAt: Int64
    public let updatedAt: Int64
    public let workspaceId: String
    public let error: String?
    public let participants: [PanelParticipantDto]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decodeIfPresent(String.self, forKey: .id) ?? ""
        sessionId = try c.decodeIfPresent(String.self, forKey: .sessionId) ?? ""
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        idea = try c.decodeIfPresent(String.self, forKey: .idea) ?? ""
        status = try c.decodeIfPresent(String.self, forKey: .status) ?? ""
        phase = try c.decodeIfPresent(String.self, forKey: .phase) ?? ""
        round = try c.decodeIfPresent(Int.self, forKey: .round) ?? 0
        maxRounds = try c.decodeIfPresent(Int.self, forKey: .maxRounds) ?? 0
        planDocId = try c.decodeIfPresent(String.self, forKey: .planDocId)
        createdAt = try c.decodeIfPresent(Int64.self, forKey: .createdAt) ?? 0
        updatedAt = try c.decodeIfPresent(Int64.self, forKey: .updatedAt) ?? 0
        workspaceId = try c.decodeIfPresent(String.self, forKey: .workspaceId) ?? ""
        error = try c.decodeIfPresent(String.self, forKey: .error)
        participants = try c.decodeIfPresent([PanelParticipantDto].self, forKey: .participants) ?? []
    }

    private enum CodingKeys: String, CodingKey {
        case id, sessionId, title, idea, status, phase, round, maxRounds
        case planDocId, createdAt, updatedAt, workspaceId, error, participants
    }
}

public struct PanelsResponse: Decodable, Equatable, Sendable {
    public let panels: [PanelSummaryDto]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        panels = try c.decodeIfPresent([PanelSummaryDto].self, forKey: .panels) ?? []
    }

    private enum CodingKeys: String, CodingKey { case panels }
}

public struct PanelDetailResponse: Decodable, Equatable, Sendable {
    public let panel: PanelDto?

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        panel = try c.decodeIfPresent(PanelDto.self, forKey: .panel)
    }

    private enum CodingKeys: String, CodingKey { case panel }
}

public struct SessionPanelResponse: Decodable, Equatable, Sendable {
    public let panel: PanelDto?

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        panel = try c.decodeIfPresent(PanelDto.self, forKey: .panel)
    }

    private enum CodingKeys: String, CodingKey { case panel }
}

public struct PanelNotesRequest: Encodable, Equatable, Sendable {
    public let text: String

    public init(text: String) {
        self.text = text
    }
}

public struct PlanSummaryDto: Decodable, Equatable, Sendable {
    public let id: String
    public let title: String
    public let summary: String?
    public let path: String
    /// draft | implementing | done | abandoned
    public let status: String
    public let authority: String
    public let reviewStatus: String
    public let sourceSessionId: String?
    public let implementationSessionId: String?
    public let updatedAt: Int64

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decodeIfPresent(String.self, forKey: .id) ?? ""
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        summary = try c.decodeIfPresent(String.self, forKey: .summary)
        path = try c.decodeIfPresent(String.self, forKey: .path) ?? ""
        status = try c.decodeIfPresent(String.self, forKey: .status) ?? ""
        authority = try c.decodeIfPresent(String.self, forKey: .authority) ?? "derived"
        reviewStatus = try c.decodeIfPresent(String.self, forKey: .reviewStatus) ?? "confirmed"
        sourceSessionId = try c.decodeIfPresent(String.self, forKey: .sourceSessionId)
        implementationSessionId = try c.decodeIfPresent(String.self, forKey: .implementationSessionId)
        updatedAt = try c.decodeIfPresent(Int64.self, forKey: .updatedAt) ?? 0
    }

    private enum CodingKeys: String, CodingKey {
        case id, title, summary, path, status, authority
        case reviewStatus, sourceSessionId, implementationSessionId, updatedAt
    }
}

public struct PlansResponse: Decodable, Equatable, Sendable {
    public let plans: [PlanSummaryDto]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        plans = try c.decodeIfPresent([PlanSummaryDto].self, forKey: .plans) ?? []
    }

    private enum CodingKeys: String, CodingKey { case plans }
}

public struct ImplementPlanRequest: Encodable, Equatable, Sendable {
    public let confirm: Bool?
    /// Runtime for the implementation session; nil = workspace default.
    public let runtime: String?

    public init(confirm: Bool? = nil, runtime: String? = nil) {
        self.confirm = confirm
        self.runtime = runtime
    }
}

public struct AddressedAgentDto: Decodable, Equatable, Sendable {
    public let agentId: String
    public let name: String
    public let source: String

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        agentId = try c.decodeIfPresent(String.self, forKey: .agentId) ?? ""
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        source = try c.decodeIfPresent(String.self, forKey: .source) ?? ""
    }

    private enum CodingKeys: String, CodingKey { case agentId, name, source }
}

public struct TurnDroppedAgentDto: Decodable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let reason: String

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decodeIfPresent(String.self, forKey: .id) ?? ""
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        reason = try c.decodeIfPresent(String.self, forKey: .reason) ?? ""
    }

    private enum CodingKeys: String, CodingKey { case id, name, reason }
}

public struct TurnTaskDto: Decodable, Equatable, Sendable {
    public let id: String
    public let agentId: String
    public let source: String
    public let status: String

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decodeIfPresent(String.self, forKey: .id) ?? ""
        agentId = try c.decodeIfPresent(String.self, forKey: .agentId) ?? ""
        source = try c.decodeIfPresent(String.self, forKey: .source) ?? ""
        status = try c.decodeIfPresent(String.self, forKey: .status) ?? ""
    }

    private enum CodingKeys: String, CodingKey { case id, agentId, source, status }
}

public struct TurnDispatchDto: Decodable, Equatable, Sendable {
    public let turnId: String
    public let addressed: [AddressedAgentDto]
    public let dropped: [TurnDroppedAgentDto]
    public let tasks: [TurnTaskDto]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        turnId = try c.decodeIfPresent(String.self, forKey: .turnId) ?? ""
        addressed = try c.decodeIfPresent([AddressedAgentDto].self, forKey: .addressed) ?? []
        dropped = try c.decodeIfPresent([TurnDroppedAgentDto].self, forKey: .dropped) ?? []
        tasks = try c.decodeIfPresent([TurnTaskDto].self, forKey: .tasks) ?? []
    }

    private enum CodingKeys: String, CodingKey { case turnId, addressed, dropped, tasks }
}

public struct ImplementPlanResponse: Decodable, Equatable, Sendable {
    public let sessionId: String
    public let created: Bool
    public let turn: TurnDispatchDto?

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sessionId = try c.decodeIfPresent(String.self, forKey: .sessionId) ?? ""
        created = try c.decodeIfPresent(Bool.self, forKey: .created) ?? false
        turn = try c.decodeIfPresent(TurnDispatchDto.self, forKey: .turn)
    }

    private enum CodingKeys: String, CodingKey { case sessionId, created, turn }
}

/// Workspace-level reusable advisor ("班子"); independent of `agents`.
public struct AdvisorTemplateDto: Decodable, Equatable, Sendable {
    public let id: String
    public let workspaceId: String
    public let name: String
    public let summary: String
    public let instructions: String
    public let model: String?
    /// nil = builtin; otherwise a registered runtime id.
    public let runtime: String?
    /// Meeting member this template was saved from; nil for hand-authored templates.
    public let sourceAgentId: String?
    public let createdAt: Int64
    public let updatedAt: Int64

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decodeIfPresent(String.self, forKey: .id) ?? ""
        workspaceId = try c.decodeIfPresent(String.self, forKey: .workspaceId) ?? ""
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        summary = try c.decodeIfPresent(String.self, forKey: .summary) ?? ""
        instructions = try c.decodeIfPresent(String.self, forKey: .instructions) ?? ""
        model = try c.decodeIfPresent(String.self, forKey: .model)
        runtime = try c.decodeIfPresent(String.self, forKey: .runtime)
        sourceAgentId = try c.decodeIfPresent(String.self, forKey: .sourceAgentId)
        createdAt = try c.decodeIfPresent(Int64.self, forKey: .createdAt) ?? 0
        updatedAt = try c.decodeIfPresent(Int64.self, forKey: .updatedAt) ?? 0
    }

    private enum CodingKeys: String, CodingKey {
        case id, workspaceId, name, summary, instructions, model, runtime
        case sourceAgentId, createdAt, updatedAt
    }
}

public struct AdvisorTemplatesResponse: Decodable, Equatable, Sendable {
    public let advisors: [AdvisorTemplateDto]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        advisors = try c.decodeIfPresent([AdvisorTemplateDto].self, forKey: .advisors) ?? []
    }

    private enum CodingKeys: String, CodingKey { case advisors }
}

public struct SaveAdvisorTemplateRequest: Encodable, Equatable, Sendable {
    public let name: String
    public let summary: String
    public let instructions: String
    public let model: String?
    public let runtime: String?

    public init(
        name: String,
        summary: String = "",
        instructions: String,
        model: String? = nil,
        runtime: String? = nil
    ) {
        self.name = name
        self.summary = summary
        self.instructions = instructions
        self.model = model
        self.runtime = runtime
    }
}

public struct AdvisorTemplateResponse: Decodable, Equatable, Sendable {
    public let advisor: AdvisorTemplateDto?

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        advisor = try c.decodeIfPresent(AdvisorTemplateDto.self, forKey: .advisor)
    }

    private enum CodingKeys: String, CodingKey { case advisor }
}

/// Partial edit; never changes `source_agent_id`.
public struct UpdateAdvisorTemplateRequest: Encodable, Equatable, Sendable {
    public let name: String?
    public let summary: String?
    public let instructions: String?
    public let model: String?
    public let runtime: String?

    public init(
        name: String? = nil,
        summary: String? = nil,
        instructions: String? = nil,
        model: String? = nil,
        runtime: String? = nil
    ) {
        self.name = name
        self.summary = summary
        self.instructions = instructions
        self.model = model
        self.runtime = runtime
    }
}
