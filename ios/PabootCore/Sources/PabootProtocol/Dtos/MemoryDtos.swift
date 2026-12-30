/// Memory v2 wire models (`MemoryItemDto` / `MemoryEpisodeDto` / `MemoryBriefDto` /
/// `MemoryStatusDto`). Mobile reads, edits and forgets; workspace switches stay on desktop.
public struct MemoryItemEvidenceDto: Decodable, Equatable, Sendable {
    public let sourceId: String
    public let quote: String?

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        sourceId = try container.decodeIfPresent(String.self, forKey: .sourceId) ?? ""
        quote = try container.decodeIfPresent(String.self, forKey: .quote)
    }

    private enum CodingKeys: String, CodingKey {
        case sourceId, quote
    }
}

public struct MemoryItemDto: Decodable, Equatable, Sendable {
    public let id: String
    public let scope: String
    public let scopeLabel: String
    public let endId: String?
    public let agentId: String?
    public let agentName: String?
    public let category: String
    public let topicKey: String
    public let content: String
    public let keywords: [String]
    public let authority: String
    public let shareClass: String?
    public let promotedFrom: String?
    public let confidence: Double
    public let importance: Double
    public let sensitivity: String
    public let status: String
    public let hitCount: Int
    public let lastUsedAt: Int64?
    public let evidence: [MemoryItemEvidenceDto]
    public let createdAt: Int64
    public let updatedAt: Int64

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        scope = try container.decodeIfPresent(String.self, forKey: .scope) ?? ""
        scopeLabel = try container.decodeIfPresent(String.self, forKey: .scopeLabel) ?? ""
        endId = try container.decodeIfPresent(String.self, forKey: .endId)
        agentId = try container.decodeIfPresent(String.self, forKey: .agentId)
        agentName = try container.decodeIfPresent(String.self, forKey: .agentName)
        category = try container.decodeIfPresent(String.self, forKey: .category) ?? "context"
        topicKey = try container.decodeIfPresent(String.self, forKey: .topicKey) ?? ""
        content = try container.decodeIfPresent(String.self, forKey: .content) ?? ""
        keywords = try container.decodeIfPresent([String].self, forKey: .keywords) ?? []
        authority = try container.decodeIfPresent(String.self, forKey: .authority) ?? "derived"
        shareClass = try container.decodeIfPresent(String.self, forKey: .shareClass)
        promotedFrom = try container.decodeIfPresent(String.self, forKey: .promotedFrom)
        confidence = try container.decodeIfPresent(Double.self, forKey: .confidence) ?? 0
        importance = try container.decodeIfPresent(Double.self, forKey: .importance) ?? 0
        sensitivity = try container.decodeIfPresent(String.self, forKey: .sensitivity) ?? "normal"
        status = try container.decodeIfPresent(String.self, forKey: .status) ?? "active"
        hitCount = try container.decodeIfPresent(Int.self, forKey: .hitCount) ?? 0
        lastUsedAt = try container.decodeIfPresent(Int64.self, forKey: .lastUsedAt)
        evidence = try container.decodeIfPresent([MemoryItemEvidenceDto].self, forKey: .evidence) ?? []
        createdAt = try container.decodeIfPresent(Int64.self, forKey: .createdAt) ?? 0
        updatedAt = try container.decodeIfPresent(Int64.self, forKey: .updatedAt) ?? 0
    }

    private enum CodingKeys: String, CodingKey {
        case id, scope, scopeLabel, endId, agentId, agentName, category, topicKey, content, keywords, authority
        case shareClass, promotedFrom, confidence, importance, sensitivity, status
        case hitCount, lastUsedAt, evidence, createdAt, updatedAt
    }
}

public struct MemoryItemsResponse: Decodable, Equatable, Sendable {
    public let items: [MemoryItemDto]

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        items = try container.decodeIfPresent([MemoryItemDto].self, forKey: .items) ?? []
    }

    private enum CodingKeys: String, CodingKey {
        case items
    }
}

public struct MemoryItemResponse: Decodable, Equatable, Sendable {
    public let item: MemoryItemDto?

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        item = try container.decodeIfPresent(MemoryItemDto.self, forKey: .item)
    }

    private enum CodingKeys: String, CodingKey {
        case item
    }
}

public struct CreateMemoryItemRequest: Encodable, Equatable, Sendable {
    public let category: String
    public let content: String
    public let topicKey: String?
    public let keywords: [String]?
    public let sensitivity: String?
    public let agentId: String?

    public init(
        category: String,
        content: String,
        topicKey: String? = nil,
        keywords: [String]? = nil,
        sensitivity: String? = nil,
        agentId: String? = nil
    ) {
        self.category = category
        self.content = content
        self.topicKey = topicKey
        self.keywords = keywords
        self.sensitivity = sensitivity
        self.agentId = agentId
    }
}

public struct UpdateMemoryItemRequest: Encodable, Equatable, Sendable {
    public let category: String?
    public let topicKey: String?
    public let content: String?
    public let keywords: [String]?
    public let sensitivity: String?

    public init(
        category: String? = nil,
        topicKey: String? = nil,
        content: String? = nil,
        keywords: [String]? = nil,
        sensitivity: String? = nil
    ) {
        self.category = category
        self.topicKey = topicKey
        self.content = content
        self.keywords = keywords
        self.sensitivity = sensitivity
    }
}

public struct MemoryBriefDto: Decodable, Equatable, Sendable {
    public let scope: String
    public let markdown: String
    public let charCount: Int
    public let usedItemIds: [String]
    public let truncated: Bool
    public let builtAt: Int64

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        scope = try container.decodeIfPresent(String.self, forKey: .scope) ?? ""
        markdown = try container.decodeIfPresent(String.self, forKey: .markdown) ?? ""
        charCount = try container.decodeIfPresent(Int.self, forKey: .charCount) ?? 0
        usedItemIds = try container.decodeIfPresent([String].self, forKey: .usedItemIds) ?? []
        truncated = try container.decodeIfPresent(Bool.self, forKey: .truncated) ?? false
        builtAt = try container.decodeIfPresent(Int64.self, forKey: .builtAt) ?? 0
    }

    private enum CodingKeys: String, CodingKey {
        case scope, markdown, charCount, usedItemIds, truncated, builtAt
    }
}

public struct MemoryEpisodeDto: Decodable, Equatable, Sendable {
    public let id: String
    public let scope: String
    public let scopeLabel: String
    public let endId: String?
    public let sessionId: String
    public let lastRunId: String?
    public let title: String
    public let summary: String
    public let outcomes: [String]
    public let handoff: String
    public let filesRead: [String]
    public let filesModified: [String]
    public let createdAt: Int64
    public let updatedAt: Int64

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decodeIfPresent(String.self, forKey: .id) ?? ""
        scope = try container.decodeIfPresent(String.self, forKey: .scope) ?? ""
        scopeLabel = try container.decodeIfPresent(String.self, forKey: .scopeLabel) ?? ""
        endId = try container.decodeIfPresent(String.self, forKey: .endId)
        sessionId = try container.decodeIfPresent(String.self, forKey: .sessionId) ?? ""
        lastRunId = try container.decodeIfPresent(String.self, forKey: .lastRunId)
        title = try container.decodeIfPresent(String.self, forKey: .title) ?? ""
        summary = try container.decodeIfPresent(String.self, forKey: .summary) ?? ""
        outcomes = try container.decodeIfPresent([String].self, forKey: .outcomes) ?? []
        handoff = try container.decodeIfPresent(String.self, forKey: .handoff) ?? ""
        filesRead = try container.decodeIfPresent([String].self, forKey: .filesRead) ?? []
        filesModified = try container.decodeIfPresent([String].self, forKey: .filesModified) ?? []
        createdAt = try container.decodeIfPresent(Int64.self, forKey: .createdAt) ?? 0
        updatedAt = try container.decodeIfPresent(Int64.self, forKey: .updatedAt) ?? 0
    }

    private enum CodingKeys: String, CodingKey {
        case id, scope, scopeLabel, endId, sessionId, lastRunId, title, summary
        case outcomes, handoff, filesRead, filesModified, createdAt, updatedAt
    }
}

public struct MemoryEpisodesResponse: Decodable, Equatable, Sendable {
    public let episodes: [MemoryEpisodeDto]

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        episodes = try container.decodeIfPresent([MemoryEpisodeDto].self, forKey: .episodes) ?? []
    }

    private enum CodingKeys: String, CodingKey {
        case episodes
    }
}

public struct MemorySearchHitDto: Decodable, Equatable, Sendable {
    public let kind: String
    public let id: String
    public let scope: String
    public let endId: String?
    public let title: String
    public let snippet: String
    public let score: Double
    public let category: String?
    public let path: String?
    public let files: [String]

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        kind = try container.decodeIfPresent(String.self, forKey: .kind) ?? "item"
        id = try container.decodeIfPresent(String.self, forKey: .id) ?? ""
        scope = try container.decodeIfPresent(String.self, forKey: .scope) ?? ""
        endId = try container.decodeIfPresent(String.self, forKey: .endId)
        title = try container.decodeIfPresent(String.self, forKey: .title) ?? ""
        snippet = try container.decodeIfPresent(String.self, forKey: .snippet) ?? ""
        score = try container.decodeIfPresent(Double.self, forKey: .score) ?? 0
        category = try container.decodeIfPresent(String.self, forKey: .category)
        path = try container.decodeIfPresent(String.self, forKey: .path)
        files = try container.decodeIfPresent([String].self, forKey: .files) ?? []
    }

    private enum CodingKeys: String, CodingKey {
        case kind, id, scope, endId, title, snippet, score, category, path, files
    }
}

public struct MemorySearchResponse: Decodable, Equatable, Sendable {
    public let hits: [MemorySearchHitDto]

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        hits = try container.decodeIfPresent([MemorySearchHitDto].self, forKey: .hits) ?? []
    }

    private enum CodingKeys: String, CodingKey {
        case hits
    }
}

public struct WorkspaceMemoryDto: Decodable, Equatable, Sendable {
    public let workspaceId: String
    public let enabled: Bool
    public let injectionEnabled: Bool
    public let profileMode: String?
    public let lifeReadable: Bool?
    public let providerOverride: String?

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        workspaceId = try container.decodeIfPresent(String.self, forKey: .workspaceId) ?? ""
        enabled = try container.decodeIfPresent(Bool.self, forKey: .enabled) ?? false
        injectionEnabled = try container.decodeIfPresent(Bool.self, forKey: .injectionEnabled) ?? true
        profileMode = try container.decodeIfPresent(String.self, forKey: .profileMode)
        lifeReadable = try container.decodeIfPresent(Bool.self, forKey: .lifeReadable)
        providerOverride = try container.decodeIfPresent(String.self, forKey: .providerOverride)
    }

    private enum CodingKeys: String, CodingKey {
        case workspaceId, enabled, injectionEnabled, profileMode, lifeReadable, providerOverride
    }
}

public struct MemoryStatusDto: Decodable, Equatable, Sendable {
    public let scope: String
    public let pendingSources: Int
    public let lastConsolidatedAt: Int64?
    public let lastSuccessAt: Int64?
    public let consecutiveFailures: Int
    public let extractionModel: String?
    public let modelAvailable: Bool
    public let enabled: Bool

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        scope = try container.decodeIfPresent(String.self, forKey: .scope) ?? ""
        pendingSources = try container.decodeIfPresent(Int.self, forKey: .pendingSources) ?? 0
        lastConsolidatedAt = try container.decodeIfPresent(Int64.self, forKey: .lastConsolidatedAt)
        lastSuccessAt = try container.decodeIfPresent(Int64.self, forKey: .lastSuccessAt)
        consecutiveFailures = try container.decodeIfPresent(Int.self, forKey: .consecutiveFailures) ?? 0
        extractionModel = try container.decodeIfPresent(String.self, forKey: .extractionModel)
        modelAvailable = try container.decodeIfPresent(Bool.self, forKey: .modelAvailable) ?? false
        enabled = try container.decodeIfPresent(Bool.self, forKey: .enabled) ?? true
    }

    private enum CodingKeys: String, CodingKey {
        case scope, pendingSources, lastConsolidatedAt, lastSuccessAt
        case consecutiveFailures, extractionModel, modelAvailable, enabled
    }
}

public struct MemorySessionModeRequest: Encodable, Equatable, Sendable {
    public let sessionId: String
    public let mode: String

    public init(sessionId: String, mode: String) {
        self.sessionId = sessionId
        self.mode = mode
    }
}

public struct MemorySessionModeResponse: Decodable, Equatable, Sendable {
    public let sessionId: String
    public let mode: String

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        sessionId = try container.decodeIfPresent(String.self, forKey: .sessionId) ?? ""
        mode = try container.decodeIfPresent(String.self, forKey: .mode) ?? "normal"
    }

    private enum CodingKeys: String, CodingKey {
        case sessionId, mode
    }
}
