/// `GET /api/agents` 的一项（后端插件化 runtime）。
public struct AgentDto: Decodable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let bin: String
    /// daemon 探测 `--version` 的结果. 缺省视为 `true`: an older daemon omitting this field
    /// must not grey out every agent.
    public let available: Bool

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        name = try container.decodeIfPresent(String.self, forKey: .name) ?? ""
        bin = try container.decodeIfPresent(String.self, forKey: .bin) ?? ""
        available = try container.decodeIfPresent(Bool.self, forKey: .available) ?? true
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, bin, available
    }
}

public struct AgentsResponse: Decodable, Equatable, Sendable {
    public let agents: [AgentDto]

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        agents = try container.decodeIfPresent([AgentDto].self, forKey: .agents) ?? []
    }

    private enum CodingKeys: String, CodingKey {
        case agents
    }
}

public struct ModelParameterValueDto: Decodable, Equatable, Sendable {
    public let id: String
    public let label: String

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        label = try container.decodeIfPresent(String.self, forKey: .label) ?? ""
    }

    private enum CodingKeys: String, CodingKey {
        case id, label
    }
}

/// 模型自带的可调参数（如 `reasoningEffort`）；客户端按描述符动态渲染。
public struct ModelParameterDto: Decodable, Equatable, Sendable {
    public let id: String
    public let label: String
    public let values: [ModelParameterValueDto]
    public let defaultId: String?

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        label = try container.decodeIfPresent(String.self, forKey: .label) ?? ""
        values = try container.decodeIfPresent([ModelParameterValueDto].self, forKey: .values) ?? []
        defaultId = try container.decodeIfPresent(String.self, forKey: .defaultId)
    }

    private enum CodingKeys: String, CodingKey {
        case id, label, values, defaultId
    }
}

/// `GET /api/agents/:id/models` 的一项。
public struct ModelOptionDto: Decodable, Equatable, Sendable {
    public let id: String
    public let label: String
    /// Display name of the upstream provider (used to group multi-provider models).
    public let providerLabel: String?
    public let parameters: [ModelParameterDto]
    public let supportsImages: Bool?
    public let isDefault: Bool

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        label = try container.decodeIfPresent(String.self, forKey: .label) ?? ""
        providerLabel = try container.decodeIfPresent(String.self, forKey: .providerLabel)
        parameters = try container.decodeIfPresent([ModelParameterDto].self, forKey: .parameters) ?? []
        supportsImages = try container.decodeIfPresent(Bool.self, forKey: .supportsImages)
        isDefault = try container.decodeIfPresent(Bool.self, forKey: .isDefault) ?? false
    }

    private enum CodingKeys: String, CodingKey {
        case id, label, providerLabel, parameters, supportsImages, isDefault
    }
}

public struct AgentModelsResponse: Decodable, Equatable, Sendable {
    public let models: [ModelOptionDto]

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        models = try container.decodeIfPresent([ModelOptionDto].self, forKey: .models) ?? []
    }

    private enum CodingKeys: String, CodingKey {
        case models
    }
}

/// 订阅套餐里的一个计量窗口（5 小时 / 每周 / 限定模型的每周…）。
public struct QuotaWindowDto: Decodable, Equatable, Sendable {
    public let id: String
    /// 可直接渲染的标签：`5 小时`、`每周`、`每周 · Sonnet`。
    public let label: String
    /// 该窗口已用掉的百分比，0–100。
    public let utilization: Double
    /// 窗口重置时间（epoch ms）；runtime 不提供时为 nil。
    public let resetsAt: Int64?
    public let windowMins: Int64?

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decodeIfPresent(String.self, forKey: .id) ?? ""
        label = try container.decodeIfPresent(String.self, forKey: .label) ?? ""
        utilization = try container.decodeIfPresent(Double.self, forKey: .utilization) ?? 0
        resetsAt = try container.decodeIfPresent(Int64.self, forKey: .resetsAt)
        windowMins = try container.decodeIfPresent(Int64.self, forKey: .windowMins)
    }

    private enum CodingKeys: String, CodingKey {
        case id, label, utilization, resetsAt, windowMins
    }
}

/// `GET /api/agents/:id/quota` —— 订阅套餐还剩多少。
///
/// 只有 `billing == "subscription"` 才值得展示：自己填 API key 的 runtime（DeepSeek
/// Harness、内置 runtime）按 token 计费、没有滚动窗口。
public struct RuntimeQuotaDto: Decodable, Equatable, Sendable {
    public let runtime: String
    /// subscription / api_key / none / unknown。
    public let billing: String
    public let supported: Bool
    public let reason: String?
    public let planType: String?
    public let windows: [QuotaWindowDto]
    public let fetchedAt: Int64?
    public let error: String?

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        runtime = try container.decodeIfPresent(String.self, forKey: .runtime) ?? ""
        billing = try container.decodeIfPresent(String.self, forKey: .billing) ?? "unknown"
        supported = try container.decodeIfPresent(Bool.self, forKey: .supported) ?? false
        reason = try container.decodeIfPresent(String.self, forKey: .reason)
        planType = try container.decodeIfPresent(String.self, forKey: .planType)
        windows = try container.decodeIfPresent([QuotaWindowDto].self, forKey: .windows) ?? []
        fetchedAt = try container.decodeIfPresent(Int64.self, forKey: .fetchedAt)
        error = try container.decodeIfPresent(String.self, forKey: .error)
    }

    private enum CodingKeys: String, CodingKey {
        case runtime, billing, supported, reason, planType, windows, fetchedAt, error
    }
}

public struct RuntimeQuotaResponse: Decodable, Equatable, Sendable {
    public let quota: RuntimeQuotaDto

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        quota = try container.decode(RuntimeQuotaDto.self, forKey: .quota)
    }

    private enum CodingKeys: String, CodingKey {
        case quota
    }
}

// MARK: - 会话里的 agent（一份可复用的助手定义）
//
// 与上面的 `AgentDto` 区分：那个是「后端插件的 runtime」（claude / codex），
// 这个是「房间里干活的那个助手」——有名字、简介、自己的目录与权限上限。
// 一个 runtime 可以承载多个 AgentProfile。

/// `GET /api/workspaces/:id/agents` 的一项。
///
/// 刻意不含机制字段（`readOnly` / `permissionCeiling` / `skills`）：那是创建者的视角，
/// `@` 候选和普通成员不需要看到。详情走 `AgentProfileDetailDto`。
public struct AgentProfileDto: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let name: String
    /// daemon 已在空值上回退到 `name`，客户端可直接渲染。
    public let summary: String
    public let avatar: String?
    /// builtin | runtime | peer
    public let kind: String
    /// 实际执行用哪个 backend：builtin / claude / codex / deepseek / peer
    public let backend: String
    /// 外部 CLI：群聊里只允许显式 @。
    public let heavy: Bool
    public let enabled: Bool
    /// 背后那个东西现在能不能跑（CLI 装了 / key 有 / 对端在线）。
    public let online: Bool
    /// enabled ∧ online —— 唯一能真正被 @ 起任务的状态。
    public let available: Bool
    /// Read-only helpers do not take the room's write slot. Old daemons omit it;
    /// default to writable so a client never offers an invalid group member.
    public let readOnly: Bool
    /// 1:1 Bot 聊天记录自动清理天数；nil = 永久保留。
    public let historyRetentionDays: Int?
    /// 模版预设 Bot 标识；用户自建 Bot 为 nil。
    public let templateBotKey: String?
    /// 内置系统角色（如 `space_manager` = 空间管家）；普通 Bot 为 nil。
    public let systemRole: String?
    /// Synthesized leader ("默认"): roster-only, never an @ candidate.
    public let isImplicit: Bool

    public var isSpaceManager: Bool { systemRole == "space_manager" }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        summary = try c.decodeIfPresent(String.self, forKey: .summary) ?? ""
        avatar = try c.decodeIfPresent(String.self, forKey: .avatar)
        kind = try c.decodeIfPresent(String.self, forKey: .kind) ?? "builtin"
        backend = try c.decodeIfPresent(String.self, forKey: .backend) ?? "builtin"
        heavy = try c.decodeIfPresent(Bool.self, forKey: .heavy) ?? false
        enabled = try c.decodeIfPresent(Bool.self, forKey: .enabled) ?? true
        // 旧 daemon 不发这两个字段：缺省成 true，否则所有助手都会被置灰。
        online = try c.decodeIfPresent(Bool.self, forKey: .online) ?? true
        available = try c.decodeIfPresent(Bool.self, forKey: .available) ?? true
        readOnly = try c.decodeIfPresent(Bool.self, forKey: .readOnly) ?? false
        historyRetentionDays = try c.decodeIfPresent(Int.self, forKey: .historyRetentionDays)
        templateBotKey = try c.decodeIfPresent(String.self, forKey: .templateBotKey)
        systemRole = try c.decodeIfPresent(String.self, forKey: .systemRole)
        isImplicit = try c.decodeIfPresent(Bool.self, forKey: .isImplicit) ?? false
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, summary, avatar, kind, backend, heavy, enabled, online, available
        case readOnly, historyRetentionDays, templateBotKey, systemRole, isImplicit
    }
}

public struct AgentProfilesResponse: Decodable, Equatable, Sendable {
    public let agents: [AgentProfileDto]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        agents = try c.decodeIfPresent([AgentProfileDto].self, forKey: .agents) ?? []
    }

    private enum CodingKeys: String, CodingKey { case agents }
}

/// `GET /api/agent-profiles/:id` —— 创建者视角，含机制字段。
public struct AgentProfileDetailDto: Decodable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let summary: String
    public let avatar: String?
    public let kind: String
    public let backend: String
    public let heavy: Bool
    public let enabled: Bool
    public let online: Bool
    public let available: Bool
    public let workspaceId: String
    public let instructions: String
    public let model: String?
    public let modelParameters: [String: String]?
    /// workspace 内的执行目录；nil = 主目录。
    public let cwd: String?
    /// 附加可操作目录，每项都在 workspace 内。
    public let extraDirs: [String]
    public let readOnly: Bool
    /// ask | acceptEdits | bypass —— 这个 agent 的权限上限。
    public let permissionCeiling: String
    public let skills: [String]?
    public let historyRetentionDays: Int?
    public let templateBotKey: String?
    public let systemRole: String?
    public let version: Int
    public let isImplicit: Bool
    public let createdAt: Int64
    public let updatedAt: Int64

    public var isSpaceManager: Bool { systemRole == "space_manager" }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        summary = try c.decodeIfPresent(String.self, forKey: .summary) ?? ""
        avatar = try c.decodeIfPresent(String.self, forKey: .avatar)
        kind = try c.decodeIfPresent(String.self, forKey: .kind) ?? "builtin"
        backend = try c.decodeIfPresent(String.self, forKey: .backend) ?? "builtin"
        heavy = try c.decodeIfPresent(Bool.self, forKey: .heavy) ?? false
        enabled = try c.decodeIfPresent(Bool.self, forKey: .enabled) ?? true
        online = try c.decodeIfPresent(Bool.self, forKey: .online) ?? true
        available = try c.decodeIfPresent(Bool.self, forKey: .available) ?? true
        workspaceId = try c.decodeIfPresent(String.self, forKey: .workspaceId) ?? ""
        instructions = try c.decodeIfPresent(String.self, forKey: .instructions) ?? ""
        model = try c.decodeIfPresent(String.self, forKey: .model)
        modelParameters = try c.decodeIfPresent([String: String].self, forKey: .modelParameters)
        cwd = try c.decodeIfPresent(String.self, forKey: .cwd)
        extraDirs = try c.decodeIfPresent([String].self, forKey: .extraDirs) ?? []
        readOnly = try c.decodeIfPresent(Bool.self, forKey: .readOnly) ?? false
        permissionCeiling = try c.decodeIfPresent(String.self, forKey: .permissionCeiling) ?? "auto"
        skills = try c.decodeIfPresent([String].self, forKey: .skills)
        historyRetentionDays = try c.decodeIfPresent(Int.self, forKey: .historyRetentionDays)
        templateBotKey = try c.decodeIfPresent(String.self, forKey: .templateBotKey)
        systemRole = try c.decodeIfPresent(String.self, forKey: .systemRole)
        version = try c.decodeIfPresent(Int.self, forKey: .version) ?? 1
        isImplicit = try c.decodeIfPresent(Bool.self, forKey: .isImplicit) ?? false
        createdAt = try c.decodeIfPresent(Int64.self, forKey: .createdAt) ?? 0
        updatedAt = try c.decodeIfPresent(Int64.self, forKey: .updatedAt) ?? 0
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, summary, avatar, kind, backend, heavy, enabled, online, available
        case workspaceId, instructions, model, modelParameters, cwd, extraDirs
        case readOnly, permissionCeiling, skills, historyRetentionDays, templateBotKey, systemRole
        case version, isImplicit, createdAt, updatedAt
    }
}

public struct AgentProfileDetailResponse: Decodable, Equatable, Sendable {
    public let agent: AgentProfileDetailDto
    public let maxSummaryChars: Int

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        agent = try c.decode(AgentProfileDetailDto.self, forKey: .agent)
        maxSummaryChars = try c.decodeIfPresent(Int.self, forKey: .maxSummaryChars) ?? 40
    }

    private enum CodingKeys: String, CodingKey { case agent, maxSummaryChars }
}

/// `GET /api/sessions/:id/agents` 的一项：成员身份 + 是否已有对话。
public struct SessionAgentDto: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let summary: String
    public let avatar: String?
    public let kind: String
    public let backend: String
    public let heavy: Bool
    public let enabled: Bool
    public let online: Bool
    public let available: Bool
    public let readOnly: Bool
    /// leader | member
    public let role: String
    /// 这个 agent 在本会话是否已有自己的上下文（「清空上下文」作用的对象）。
    public let hasContext: Bool
    /// queued | running; nil = idle.
    public let taskStatus: String?
    /// The queued/running task behind `taskStatus`, for a per-task cancel.
    public let taskId: String?

    public var isLeader: Bool { role == "leader" }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        summary = try c.decodeIfPresent(String.self, forKey: .summary) ?? ""
        avatar = try c.decodeIfPresent(String.self, forKey: .avatar)
        kind = try c.decodeIfPresent(String.self, forKey: .kind) ?? "builtin"
        backend = try c.decodeIfPresent(String.self, forKey: .backend) ?? "builtin"
        heavy = try c.decodeIfPresent(Bool.self, forKey: .heavy) ?? false
        enabled = try c.decodeIfPresent(Bool.self, forKey: .enabled) ?? true
        online = try c.decodeIfPresent(Bool.self, forKey: .online) ?? true
        available = try c.decodeIfPresent(Bool.self, forKey: .available) ?? true
        readOnly = try c.decodeIfPresent(Bool.self, forKey: .readOnly) ?? false
        role = try c.decodeIfPresent(String.self, forKey: .role) ?? "member"
        hasContext = try c.decodeIfPresent(Bool.self, forKey: .hasContext) ?? false
        taskStatus = try c.decodeIfPresent(String.self, forKey: .taskStatus)
        taskId = try c.decodeIfPresent(String.self, forKey: .taskId)
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, summary, avatar, kind, backend, heavy, enabled, online, available, readOnly
        case role, hasContext, taskStatus, taskId
    }
}

/// 房间容量（含 leader）；老 daemon 不发这个字段。
public struct RoomCapacityDto: Decodable, Equatable, Sendable {
    public let used: Int
    public let max: Int
}

public struct SessionAgentsResponse: Decodable, Equatable, Sendable {
    public let leaderId: String?
    public let agents: [SessionAgentDto]
    public let capacity: RoomCapacityDto?

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        leaderId = try c.decodeIfPresent(String.self, forKey: .leaderId)
        agents = try c.decodeIfPresent([SessionAgentDto].self, forKey: .agents) ?? []
        capacity = try c.decodeIfPresent(RoomCapacityDto.self, forKey: .capacity)
    }

    private enum CodingKeys: String, CodingKey { case leaderId, agents, capacity }
}

/// 新建 / 编辑 agent 的请求体；字段都可选，daemon 只改传了的。
public struct AgentProfileRequest: Encodable, Sendable {
    public var name: String?
    public var summary: String?
    public var avatar: String?
    public var kind: String?
    public var runtime: String?
    public var instructions: String?
    public var model: String?
    public var cwd: String?
    public var extraDirs: [String]?
    public var readOnly: Bool?
    public var permissionCeiling: String?
    public var skills: [String]?
    public var historyRetentionDays: Int?
    /// True 时显式编码 `"historyRetentionDays": null`，用于把保留天数重置为永久保留。
    public var clearHistoryRetentionDays: Bool
    public var heavy: Bool?
    public var enabled: Bool?

    public init(
        name: String? = nil,
        summary: String? = nil,
        avatar: String? = nil,
        kind: String? = nil,
        runtime: String? = nil,
        instructions: String? = nil,
        model: String? = nil,
        cwd: String? = nil,
        extraDirs: [String]? = nil,
        readOnly: Bool? = nil,
        permissionCeiling: String? = nil,
        skills: [String]? = nil,
        historyRetentionDays: Int? = nil,
        clearHistoryRetentionDays: Bool = false,
        heavy: Bool? = nil,
        enabled: Bool? = nil
    ) {
        self.name = name
        self.summary = summary
        self.avatar = avatar
        self.kind = kind
        self.runtime = runtime
        self.instructions = instructions
        self.model = model
        self.cwd = cwd
        self.extraDirs = extraDirs
        self.readOnly = readOnly
        self.permissionCeiling = permissionCeiling
        self.skills = skills
        self.historyRetentionDays = historyRetentionDays
        self.clearHistoryRetentionDays = clearHistoryRetentionDays
        self.heavy = heavy
        self.enabled = enabled
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(name, forKey: .name)
        try c.encodeIfPresent(summary, forKey: .summary)
        try c.encodeIfPresent(avatar, forKey: .avatar)
        try c.encodeIfPresent(kind, forKey: .kind)
        try c.encodeIfPresent(runtime, forKey: .runtime)
        try c.encodeIfPresent(instructions, forKey: .instructions)
        try c.encodeIfPresent(model, forKey: .model)
        try c.encodeIfPresent(cwd, forKey: .cwd)
        try c.encodeIfPresent(extraDirs, forKey: .extraDirs)
        try c.encodeIfPresent(readOnly, forKey: .readOnly)
        try c.encodeIfPresent(permissionCeiling, forKey: .permissionCeiling)
        try c.encodeIfPresent(skills, forKey: .skills)
        if clearHistoryRetentionDays {
            try c.encodeNil(forKey: .historyRetentionDays)
        } else {
            try c.encodeIfPresent(historyRetentionDays, forKey: .historyRetentionDays)
        }
        try c.encodeIfPresent(heavy, forKey: .heavy)
        try c.encodeIfPresent(enabled, forKey: .enabled)
    }

    private enum CodingKeys: String, CodingKey {
        case name, summary, avatar, kind, runtime, instructions, model, cwd, extraDirs
        case readOnly, permissionCeiling, skills, historyRetentionDays, heavy, enabled
    }
}
