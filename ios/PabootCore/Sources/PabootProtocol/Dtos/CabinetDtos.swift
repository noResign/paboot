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
    /// Defaults to true on the daemon; the quick preset turns it off.
    public let digest: Bool?

    public init(
        idea: String,
        advisors: [AdvisorDraftDto],
        maxRounds: Int? = nil,
        digest: Bool? = nil
    ) {
        self.idea = idea
        self.advisors = advisors
        self.maxRounds = maxRounds
        self.digest = digest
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
    /// scout | diverge | critique | synth | digest
    public let phase: String
    public let round: Int
    public let maxRounds: Int
    public let planDocId: String?
    public let error: String?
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
        error = try c.decodeIfPresent(String.self, forKey: .error)
        createdAt = try c.decodeIfPresent(Int64.self, forKey: .createdAt) ?? 0
        updatedAt = try c.decodeIfPresent(Int64.self, forKey: .updatedAt) ?? 0
    }

    private enum CodingKeys: String, CodingKey {
        case id, sessionId, title, idea, status, phase, round, maxRounds
        case planDocId, error, createdAt, updatedAt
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

/// Best-effort model-call summary for a round or the whole meeting.
public struct PanelUsageDto: Decodable, Equatable, Sendable {
    public let calls: Int
    public let inputTokens: Int
    public let outputTokens: Int
    public let costUsd: Double?
    public let ms: Int64

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        calls = try c.decodeIfPresent(Int.self, forKey: .calls) ?? 0
        inputTokens = try c.decodeIfPresent(Int.self, forKey: .inputTokens) ?? 0
        outputTokens = try c.decodeIfPresent(Int.self, forKey: .outputTokens) ?? 0
        costUsd = try c.decodeIfPresent(Double.self, forKey: .costUsd)
        ms = try c.decodeIfPresent(Int64.self, forKey: .ms) ?? 0
    }

    private enum CodingKeys: String, CodingKey {
        case calls, inputTokens, outputTokens, costUsd, ms
    }
}

/// One debate round, derived from panel tasks; round 0 is the scout survey.
public struct PanelRoundDto: Decodable, Equatable, Sendable {
    public let round: Int
    public let phase: String
    /// Run that produced the round's first committed message.
    public let firstRunId: String?
    /// Run that produced the host's round digest.
    public let summaryRunId: String?
    public let summary: String?
    public let done: Int
    public let failed: Int
    public let total: Int
    public let startedAt: Int64
    public let endedAt: Int64?
    public let usage: PanelUsageDto?

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        round = try c.decodeIfPresent(Int.self, forKey: .round) ?? 0
        phase = try c.decodeIfPresent(String.self, forKey: .phase) ?? ""
        firstRunId = try c.decodeIfPresent(String.self, forKey: .firstRunId)
        summaryRunId = try c.decodeIfPresent(String.self, forKey: .summaryRunId)
        summary = try c.decodeIfPresent(String.self, forKey: .summary)
        done = try c.decodeIfPresent(Int.self, forKey: .done) ?? 0
        failed = try c.decodeIfPresent(Int.self, forKey: .failed) ?? 0
        total = try c.decodeIfPresent(Int.self, forKey: .total) ?? 0
        startedAt = try c.decodeIfPresent(Int64.self, forKey: .startedAt) ?? 0
        endedAt = try c.decodeIfPresent(Int64.self, forKey: .endedAt)
        usage = try c.decodeIfPresent(PanelUsageDto.self, forKey: .usage)
    }

    private enum CodingKeys: String, CodingKey {
        case round, phase, firstRunId, summaryRunId, summary
        case done, failed, total, startedAt, endedAt, usage
    }
}

public struct PanelFailureDto: Decodable, Equatable, Sendable {
    public let agentId: String
    public let name: String
    public let taskId: String
    public let error: String

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        agentId = try c.decodeIfPresent(String.self, forKey: .agentId) ?? ""
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        taskId = try c.decodeIfPresent(String.self, forKey: .taskId) ?? ""
        error = try c.decodeIfPresent(String.self, forKey: .error) ?? ""
    }

    private enum CodingKeys: String, CodingKey { case agentId, name, taskId, error }
}

/// Queued between-round instruction; `kind` decides which fields are set.
public struct PanelOpDto: Decodable, Equatable, Sendable {
    public let id: String
    /// note | rerun | converge | extend
    public let kind: String
    public let text: String?
    public let agentId: String?
    public let createdAt: Int64

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decodeIfPresent(String.self, forKey: .id) ?? ""
        kind = try c.decodeIfPresent(String.self, forKey: .kind) ?? ""
        text = try c.decodeIfPresent(String.self, forKey: .text)
        agentId = try c.decodeIfPresent(String.self, forKey: .agentId)
        createdAt = try c.decodeIfPresent(Int64.self, forKey: .createdAt) ?? 0
    }

    private enum CodingKeys: String, CodingKey { case id, kind, text, agentId, createdAt }
}

public struct PanelOpsResponse: Decodable, Equatable, Sendable {
    public let ops: [PanelOpDto]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        ops = try c.decodeIfPresent([PanelOpDto].self, forKey: .ops) ?? []
    }

    private enum CodingKeys: String, CodingKey { case ops }
}

public struct PanelOpResponse: Decodable, Equatable, Sendable {
    public let op: PanelOpDto?

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        op = try c.decodeIfPresent(PanelOpDto.self, forKey: .op)
    }

    private enum CodingKeys: String, CodingKey { case op }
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
    public let rounds: [PanelRoundDto]
    public let failures: [PanelFailureDto]
    public let usage: PanelUsageDto?
    public let extendCap: Int?
    public let maxTotalRounds: Int?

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
        rounds = try c.decodeIfPresent([PanelRoundDto].self, forKey: .rounds) ?? []
        failures = try c.decodeIfPresent([PanelFailureDto].self, forKey: .failures) ?? []
        usage = try c.decodeIfPresent(PanelUsageDto.self, forKey: .usage)
        extendCap = try c.decodeIfPresent(Int.self, forKey: .extendCap)
        maxTotalRounds = try c.decodeIfPresent(Int.self, forKey: .maxTotalRounds)
    }

    private enum CodingKeys: String, CodingKey {
        case id, sessionId, title, idea, status, phase, round, maxRounds
        case planDocId, createdAt, updatedAt, workspaceId, error, participants
        case rounds, failures, usage, extendCap, maxTotalRounds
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

public struct ContinuePanelRequest: Encodable, Equatable, Sendable {
    public let prompt: String
    public let rounds: Int?

    public init(prompt: String, rounds: Int? = nil) {
        self.prompt = prompt
        self.rounds = rounds
    }
}

public struct ContinuePanelResponse: Decodable, Equatable, Sendable {
    public let panel: PanelDto?
    public let turnId: String

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        panel = try c.decodeIfPresent(PanelDto.self, forKey: .panel)
        turnId = try c.decodeIfPresent(String.self, forKey: .turnId) ?? ""
    }

    private enum CodingKeys: String, CodingKey { case panel, turnId }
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
    /// Targeted note; nil = all advisors.
    public let agentId: String?

    public init(text: String, agentId: String? = nil) {
        self.text = text
        self.agentId = agentId
    }
}

public struct PlanProgressDto: Decodable, Equatable, Sendable {
    public let done: Int
    public let total: Int

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        done = try c.decodeIfPresent(Int.self, forKey: .done) ?? 0
        total = try c.decodeIfPresent(Int.self, forKey: .total) ?? 0
    }

    private enum CodingKeys: String, CodingKey { case done, total }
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
    public let baseCommit: String?
    public let stale: Bool
    public let progress: PlanProgressDto?
    public let readyToClose: Bool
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
        baseCommit = try c.decodeIfPresent(String.self, forKey: .baseCommit)
        stale = try c.decodeIfPresent(Bool.self, forKey: .stale) ?? false
        progress = try c.decodeIfPresent(PlanProgressDto.self, forKey: .progress)
        readyToClose = try c.decodeIfPresent(Bool.self, forKey: .readyToClose) ?? false
        updatedAt = try c.decodeIfPresent(Int64.self, forKey: .updatedAt) ?? 0
    }

    private enum CodingKeys: String, CodingKey {
        case id, title, summary, path, status, authority
        case reviewStatus, sourceSessionId, implementationSessionId
        case baseCommit, stale, progress, readyToClose, updatedAt
    }
}

public struct PlanVersionDto: Decodable, Equatable, Sendable {
    public let id: String
    public let version: Int
    public let at: Int64
    /// user | agent
    public let author: String
    public let title: String
    public let bytes: Int64
    public let pinned: Bool

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decodeIfPresent(String.self, forKey: .id) ?? ""
        version = try c.decodeIfPresent(Int.self, forKey: .version) ?? 0
        at = try c.decodeIfPresent(Int64.self, forKey: .at) ?? 0
        author = try c.decodeIfPresent(String.self, forKey: .author) ?? "user"
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        bytes = try c.decodeIfPresent(Int64.self, forKey: .bytes) ?? 0
        pinned = try c.decodeIfPresent(Bool.self, forKey: .pinned) ?? false
    }

    private enum CodingKeys: String, CodingKey { case id, version, at, author, title, bytes, pinned }
}

public struct PlanVersionsResponse: Decodable, Equatable, Sendable {
    public let versions: [PlanVersionDto]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        versions = try c.decodeIfPresent([PlanVersionDto].self, forKey: .versions) ?? []
    }

    private enum CodingKeys: String, CodingKey { case versions }
}

public struct PlanVersionDetailResponse: Decodable, Equatable, Sendable {
    public let version: PlanVersionDto?
    public let body: String

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        version = try c.decodeIfPresent(PlanVersionDto.self, forKey: .version)
        body = try c.decodeIfPresent(String.self, forKey: .body) ?? ""
    }

    private enum CodingKeys: String, CodingKey { case version, body }
}

public struct PlanDiffHunkDto: Decodable, Equatable, Sendable {
    public let oldStart: Int
    public let oldLines: Int
    public let newStart: Int
    public let newLines: Int
    public let lines: [String]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        oldStart = try c.decodeIfPresent(Int.self, forKey: .oldStart) ?? 0
        oldLines = try c.decodeIfPresent(Int.self, forKey: .oldLines) ?? 0
        newStart = try c.decodeIfPresent(Int.self, forKey: .newStart) ?? 0
        newLines = try c.decodeIfPresent(Int.self, forKey: .newLines) ?? 0
        lines = try c.decodeIfPresent([String].self, forKey: .lines) ?? []
    }

    private enum CodingKeys: String, CodingKey {
        case oldStart, oldLines, newStart, newLines, lines
    }
}

public struct PlanDiffDto: Decodable, Equatable, Sendable {
    public let from: String?
    public let to: String?
    public let additions: Int
    public let deletions: Int
    public let hunks: [PlanDiffHunkDto]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        from = try c.decodeIfPresent(String.self, forKey: .from)
        to = try c.decodeIfPresent(String.self, forKey: .to)
        additions = try c.decodeIfPresent(Int.self, forKey: .additions) ?? 0
        deletions = try c.decodeIfPresent(Int.self, forKey: .deletions) ?? 0
        hunks = try c.decodeIfPresent([PlanDiffHunkDto].self, forKey: .hunks) ?? []
    }

    private enum CodingKeys: String, CodingKey { case from, to, additions, deletions, hunks }
}

public struct PlanResponse: Decodable, Equatable, Sendable {
    public let plan: PlanSummaryDto?

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        plan = try c.decodeIfPresent(PlanSummaryDto.self, forKey: .plan)
    }

    private enum CodingKeys: String, CodingKey { case plan }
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
