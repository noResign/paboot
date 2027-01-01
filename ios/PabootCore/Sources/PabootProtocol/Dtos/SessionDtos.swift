import Foundation

/// `GET /api/sessions` / `GET /api/sessions/:id` 的会话对象。
public struct SessionDto: Decodable, Equatable, Sendable {
    public let id: String
    public let runtime: String
    public let workspaceId: String?
    public let permissionMode: String
    /// `nil` = 沿用电脑端 Agent 的默认模型。
    public let model: String?
    /// 模型参数（如 `reasoningEffort`）；`nil` = 全部用默认。
    public let modelParameters: [String: String]?
    public let cwd: String
    public let title: String?
    public let createdAt: Int64
    public let lastActiveAt: Int64
    public let running: Bool
    /// First active run, retained for older clients.
    public let runningRunId: String?
    /// Every active run. A room may have several; empty on older daemons.
    public let runningRunIds: [String]
    /// Scheduled tasks bound to this session (0 for older daemons).
    public let scheduledTaskCount: Int
    /// Pending tool-permission approvals waiting on the user (0 on older daemons).
    public let waitingPermissionCount: Int
    /// `task_config` marks the reusable AI authoring chat.
    public let purpose: String?
    /// Non-nil when this session is locked to a 1:1 direct chat with one Bot.
    public let directAgentId: String?
    /// Current display name of `directAgentId`.
    public let directAgentName: String?
    /// Implementation session bound to a plan document.
    public let planId: String?
    /// Parent session that delegated this child session (e.g. space manager).
    public let parentSessionId: String?
    /// `normal` | `no_injection` | `off`; nil on older daemons.
    public let memoryMode: String?

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        runtime = try container.decodeIfPresent(String.self, forKey: .runtime) ?? ""
        workspaceId = try container.decodeIfPresent(String.self, forKey: .workspaceId)
        permissionMode = try container.decodeIfPresent(String.self, forKey: .permissionMode) ?? "auto"
        model = try container.decodeIfPresent(String.self, forKey: .model)
        modelParameters = try container.decodeIfPresent([String: String].self, forKey: .modelParameters)
        cwd = try container.decodeIfPresent(String.self, forKey: .cwd) ?? ""
        title = try container.decodeIfPresent(String.self, forKey: .title)
        createdAt = try container.decodeIfPresent(Int64.self, forKey: .createdAt) ?? 0
        lastActiveAt = try container.decodeIfPresent(Int64.self, forKey: .lastActiveAt) ?? 0
        running = try container.decodeIfPresent(Bool.self, forKey: .running) ?? false
        runningRunId = try container.decodeIfPresent(String.self, forKey: .runningRunId)
        runningRunIds = try container.decodeIfPresent([String].self, forKey: .runningRunIds) ?? []
        scheduledTaskCount = try container.decodeIfPresent(Int.self, forKey: .scheduledTaskCount) ?? 0
        waitingPermissionCount = try container.decodeIfPresent(Int.self, forKey: .waitingPermissionCount) ?? 0
        purpose = try container.decodeIfPresent(String.self, forKey: .purpose)
        directAgentId = try container.decodeIfPresent(String.self, forKey: .directAgentId)
        directAgentName = try container.decodeIfPresent(String.self, forKey: .directAgentName)
        planId = try container.decodeIfPresent(String.self, forKey: .planId)
        parentSessionId = try container.decodeIfPresent(String.self, forKey: .parentSessionId)
        memoryMode = try container.decodeIfPresent(String.self, forKey: .memoryMode)
    }

    private enum CodingKeys: String, CodingKey {
        case id, runtime, workspaceId, permissionMode, model, modelParameters
        case cwd, title, createdAt, lastActiveAt, running, runningRunId, runningRunIds
        case scheduledTaskCount, waitingPermissionCount, purpose, directAgentId, directAgentName, planId, parentSessionId, memoryMode
    }
}

public struct SessionsResponse: Decodable, Equatable, Sendable {
    public let sessions: [SessionDto]

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        sessions = try container.decodeIfPresent([SessionDto].self, forKey: .sessions) ?? []
    }

    private enum CodingKeys: String, CodingKey {
        case sessions
    }
}

/// A raw `messages` row from `GET /api/sessions/:id`. This is the one wire shape that uses
/// snake_case, because the daemon returns the DB row verbatim.
public struct MessageDto: Decodable, Equatable, Sendable {
    public let id: Int64
    public let sessionId: String
    public let role: String
    public let content: String
    public let createdAt: Int64
    /// 谁说的；nil = 用户消息，或老 daemon 的助手消息。
    public let agentId: String?
    /// 所属 turn；老 daemon 为 nil。
    public let turnId: String?
    /// 所属 agent task；老 daemon 为 nil。
    public let taskId: String?
    /// 时间线位置（提交时刻），与 `id`（插入顺序）不同。
    public let committedSeq: Int64?

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decodeIfPresent(Int64.self, forKey: .id) ?? 0
        sessionId = try container.decodeIfPresent(String.self, forKey: .sessionId) ?? ""
        agentId = try container.decodeIfPresent(String.self, forKey: .agentId)
        turnId = try container.decodeIfPresent(String.self, forKey: .turnId)
        taskId = try container.decodeIfPresent(String.self, forKey: .taskId)
        committedSeq = try container.decodeIfPresent(Int64.self, forKey: .committedSeq)
        role = try container.decodeIfPresent(String.self, forKey: .role) ?? ""
        content = try container.decodeIfPresent(String.self, forKey: .content) ?? ""
        createdAt = try container.decodeIfPresent(Int64.self, forKey: .createdAt) ?? 0
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case sessionId = "session_id"
        case role, content
        case createdAt = "created_at"
        case agentId = "agent_id"
        case turnId = "turn_id"
        case taskId = "task_id"
        case committedSeq = "committed_seq"
    }
}

public struct RunDto: Decodable, Equatable, Sendable {
    public let id: String
    public let sessionId: String
    public let runtime: String
    public let model: String?
    public let modelParameters: [String: String]?
    public let status: String
    public let prompt: String
    public let attachmentIds: [String]
    public let startedAt: Int64
    public let endedAt: Int64?
    public let exitCode: Int?
    public let error: String?
    public let taskId: String?
    public let trigger: String?
    public let permissionMode: String?
    /// 产生这次 run 的 agent；老 daemon 没有这个字段。
    public let agentId: String?
    /// 群聊任务所属的 turn；同一 turn 的多个 run 共享一条用户消息。
    public let turnId: String?
    /// 回答在房间时间线上的提交位置；未完成/无可见文本时为 nil。
    public let answerCommittedSeq: Int64?
    public let output: String?

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        sessionId = try container.decodeIfPresent(String.self, forKey: .sessionId) ?? ""
        runtime = try container.decodeIfPresent(String.self, forKey: .runtime) ?? ""
        model = try container.decodeIfPresent(String.self, forKey: .model)
        modelParameters = try container.decodeIfPresent([String: String].self, forKey: .modelParameters)
        status = try container.decodeIfPresent(String.self, forKey: .status) ?? ""
        prompt = try container.decodeIfPresent(String.self, forKey: .prompt) ?? ""
        attachmentIds = try container.decodeIfPresent([String].self, forKey: .attachmentIds) ?? []
        startedAt = try container.decodeIfPresent(Int64.self, forKey: .startedAt) ?? 0
        endedAt = try container.decodeIfPresent(Int64.self, forKey: .endedAt)
        exitCode = try container.decodeIfPresent(Int.self, forKey: .exitCode)
        error = try container.decodeIfPresent(String.self, forKey: .error)
        taskId = try container.decodeIfPresent(String.self, forKey: .taskId)
        trigger = try container.decodeIfPresent(String.self, forKey: .trigger)
        permissionMode = try container.decodeIfPresent(String.self, forKey: .permissionMode)
        agentId = try container.decodeIfPresent(String.self, forKey: .agentId)
        turnId = try container.decodeIfPresent(String.self, forKey: .turnId)
        answerCommittedSeq = try container.decodeIfPresent(Int64.self, forKey: .answerCommittedSeq)
        output = try container.decodeIfPresent(String.self, forKey: .output)
    }

    private enum CodingKeys: String, CodingKey {
        case id, sessionId, runtime, model, modelParameters, status, prompt, attachmentIds
        case startedAt, endedAt, exitCode, error
        case taskId, trigger, permissionMode, agentId, turnId, answerCommittedSeq, output
    }
}

public struct SessionDetailResponse: Decodable, Equatable, Sendable {
    public let session: SessionDto
    public let roomSeq: Int64?
    public let messages: [MessageDto]
    public let runs: [RunDto]
    /// Nil on older daemons that do not support message pagination.
    public let hasMore: Bool?
    /// `committed_seq` cursor for loading older pages via `GET /api/sessions/:id/messages`.
    public let nextBeforeSeq: Int64?

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        session = try container.decode(SessionDto.self, forKey: .session)
        roomSeq = try container.decodeIfPresent(Int64.self, forKey: .roomSeq)
        messages = try container.decodeIfPresent([MessageDto].self, forKey: .messages) ?? []
        runs = try container.decodeIfPresent([RunDto].self, forKey: .runs) ?? []
        hasMore = try container.decodeIfPresent(Bool.self, forKey: .hasMore)
        nextBeforeSeq = try container.decodeIfPresent(Int64.self, forKey: .nextBeforeSeq)
    }

    private enum CodingKeys: String, CodingKey {
        case session, roomSeq, messages, runs, hasMore, nextBeforeSeq
    }
}

/// `GET /api/sessions/:id/messages?beforeSeq=&limit=` paginated older history response.
public struct SessionMessagesPageResponse: Decodable, Equatable, Sendable {
    public let messages: [MessageDto]
    public let runs: [RunDto]
    public let hasMore: Bool
    public let nextBeforeSeq: Int64?

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        messages = try container.decodeIfPresent([MessageDto].self, forKey: .messages) ?? []
        runs = try container.decodeIfPresent([RunDto].self, forKey: .runs) ?? []
        hasMore = try container.decodeIfPresent(Bool.self, forKey: .hasMore) ?? false
        nextBeforeSeq = try container.decodeIfPresent(Int64.self, forKey: .nextBeforeSeq)
    }

    private enum CodingKeys: String, CodingKey {
        case messages, runs, hasMore, nextBeforeSeq
    }
}

/// `GET /api/runs` — runs currently alive in the daemon's memory.
public struct RunsResponse: Decodable, Equatable, Sendable {
    public let runs: [RunDto]

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        runs = try container.decodeIfPresent([RunDto].self, forKey: .runs) ?? []
    }

    private enum CodingKeys: String, CodingKey {
        case runs
    }
}

/// `PATCH /api/sessions/:id/model`.
///
/// Both fields are always encoded, including `null`: the daemon distinguishes "reset to
/// default" (`null`) from "not provided" (absent). Encoding nil as an omitted key would turn
/// a reset into a no-op.
public struct UpdateSessionModelRequest: Encodable, Equatable, Sendable {
    public let model: String?
    public let modelParameters: [String: String]?

    public init(model: String?, modelParameters: [String: String]?) {
        self.model = model
        self.modelParameters = modelParameters
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        if let model {
            try container.encode(model, forKey: .model)
        } else {
            try container.encodeNil(forKey: .model)
        }
        if let modelParameters {
            try container.encode(modelParameters, forKey: .modelParameters)
        } else {
            try container.encodeNil(forKey: .modelParameters)
        }
    }

    private enum CodingKeys: String, CodingKey {
        case model, modelParameters
    }
}

public struct SessionResponse: Decodable, Equatable, Sendable {
    public let ok: Bool
    public let session: SessionDto?

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        ok = try container.decodeIfPresent(Bool.self, forKey: .ok) ?? true
        session = try container.decodeIfPresent(SessionDto.self, forKey: .session)
    }

    private enum CodingKeys: String, CodingKey {
        case ok, session
    }
}

/// `POST /api/sessions/:id/leader` — hand the default-answer role to a member.
/// Mobile has no entry point yet; the types are synced with the protocol.
public struct SetSessionLeaderRequest: Encodable, Equatable, Sendable {
    public let agentId: String

    public init(agentId: String) {
        self.agentId = agentId
    }
}

public struct SetSessionLeaderResponse: Decodable, Equatable, Sendable {
    public let ok: Bool
    public let leaderId: String

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        ok = try container.decodeIfPresent(Bool.self, forKey: .ok) ?? true
        leaderId = try container.decodeIfPresent(String.self, forKey: .leaderId) ?? ""
    }

    private enum CodingKeys: String, CodingKey { case ok, leaderId }
}

/// `POST /api/sessions` — create a session and optionally start its first room turn in one round trip.
public struct CreateSessionRequest: Encodable, Equatable, Sendable {
    public let workspaceId: String?
    public let runtime: String?
    public let agentId: String?
    public let permissionMode: String?
    public let model: String?
    public let modelParameters: [String: String]?
    public let title: String?
    public let prompt: String?
    public let mentions: [String]?
    public let commandId: String?
    public let attachmentIds: [String]?

    public init(
        workspaceId: String? = nil,
        runtime: String? = nil,
        agentId: String? = nil,
        permissionMode: String? = nil,
        model: String? = nil,
        modelParameters: [String: String]? = nil,
        title: String? = nil,
        prompt: String? = nil,
        mentions: [String]? = nil,
        commandId: String? = nil,
        attachmentIds: [String]? = nil
    ) {
        self.workspaceId = workspaceId
        self.runtime = runtime
        self.agentId = agentId
        self.permissionMode = permissionMode
        self.model = model
        self.modelParameters = modelParameters
        self.title = title
        self.prompt = prompt
        self.mentions = mentions
        self.commandId = commandId
        self.attachmentIds = attachmentIds
    }
}

public struct CreateSessionResponse: Decodable, Equatable, Sendable {
    public let session: SessionDto
    public let turn: TurnDispatchDto?

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        session = try container.decode(SessionDto.self, forKey: .session)
        turn = try container.decodeIfPresent(TurnDispatchDto.self, forKey: .turn)
    }

    private enum CodingKeys: String, CodingKey { case session, turn }
}

/// `POST /api/sessions/:id/turns` — send a user question to a room session.
public struct CreateTurnRequest: Encodable, Equatable, Sendable {
    public let prompt: String
    public let mentions: [String]?
    public let parseMentions: Bool?
    public let commandId: String?
    public let attachmentIds: [String]?

    public init(
        prompt: String,
        mentions: [String]? = nil,
        parseMentions: Bool? = nil,
        commandId: String? = nil,
        attachmentIds: [String]? = nil
    ) {
        self.prompt = prompt
        self.mentions = mentions
        self.parseMentions = parseMentions
        self.commandId = commandId
        self.attachmentIds = attachmentIds
    }
}

/// Concise bullet entry in a session's top-right overview panel.
public struct SessionOverviewItemDto: Decodable, Equatable, Sendable {
    public let id: String
    public let content: String
    public let source: String
    public let authorAgentId: String?
    public let createdAt: Int64
    public let updatedAt: Int64

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        content = try container.decodeIfPresent(String.self, forKey: .content) ?? ""
        source = try container.decodeIfPresent(String.self, forKey: .source) ?? "ai"
        authorAgentId = try container.decodeIfPresent(String.self, forKey: .authorAgentId)
        createdAt = try container.decodeIfPresent(Int64.self, forKey: .createdAt) ?? 0
        updatedAt = try container.decodeIfPresent(Int64.self, forKey: .updatedAt) ?? 0
    }

    private enum CodingKeys: String, CodingKey {
        case id, content, source, authorAgentId, createdAt, updatedAt
    }
}

public struct SessionOverviewResponse: Decodable, Equatable, Sendable {
    public let sessionId: String
    public let items: [SessionOverviewItemDto]

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        sessionId = try container.decodeIfPresent(String.self, forKey: .sessionId) ?? ""
        items = try container.decodeIfPresent([SessionOverviewItemDto].self, forKey: .items) ?? []
    }

    private enum CodingKeys: String, CodingKey { case sessionId, items }
}

public struct CreateSessionOverviewItemRequest: Encodable, Equatable, Sendable {
    public let content: String
    public init(content: String) { self.content = content }
}

public struct UpdateSessionOverviewItemRequest: Encodable, Equatable, Sendable {
    public let content: String
    public init(content: String) { self.content = content }
}

public struct SessionOverviewItemMutationResponse: Decodable, Equatable, Sendable {
    public let sessionId: String
    public let item: SessionOverviewItemDto?
    public let items: [SessionOverviewItemDto]

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        sessionId = try container.decodeIfPresent(String.self, forKey: .sessionId) ?? ""
        item = try container.decodeIfPresent(SessionOverviewItemDto.self, forKey: .item)
        items = try container.decodeIfPresent([SessionOverviewItemDto].self, forKey: .items) ?? []
    }

    private enum CodingKeys: String, CodingKey { case sessionId, item, items }
}

public struct SessionOverviewDeleteResponse: Decodable, Equatable, Sendable {
    public let sessionId: String
    public let items: [SessionOverviewItemDto]

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        sessionId = try container.decodeIfPresent(String.self, forKey: .sessionId) ?? ""
        items = try container.decodeIfPresent([SessionOverviewItemDto].self, forKey: .items) ?? []
    }

    private enum CodingKeys: String, CodingKey { case sessionId, items }
}

public struct OrganizeSessionOverviewResponse: Decodable, Equatable, Sendable {
    public let turnId: String
    public let taskId: String
    public let agentId: String
    public let agentName: String

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        turnId = try container.decodeIfPresent(String.self, forKey: .turnId) ?? ""
        taskId = try container.decodeIfPresent(String.self, forKey: .taskId) ?? ""
        agentId = try container.decodeIfPresent(String.self, forKey: .agentId) ?? ""
        agentName = try container.decodeIfPresent(String.self, forKey: .agentName) ?? ""
    }

    private enum CodingKeys: String, CodingKey { case turnId, taskId, agentId, agentName }
}
