import Foundation

/// `GET /api/quick-prompts` 的一项：会话或 Bot 绑定的快捷输入短语。
public struct QuickPromptDto: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    /// `session` | `agent`
    public let scopeType: String
    public let scopeId: String
    /// 可选短标签；为空时客户端截取 content 前段展示。
    public let label: String
    public let content: String
    public let sortOrder: Int
    public let createdAt: Int64
    public let updatedAt: Int64

    public init(
        id: String,
        scopeType: String = "session",
        scopeId: String = "",
        label: String = "",
        content: String = "",
        sortOrder: Int = 0,
        createdAt: Int64 = 0,
        updatedAt: Int64 = 0
    ) {
        self.id = id
        self.scopeType = scopeType
        self.scopeId = scopeId
        self.label = label
        self.content = content
        self.sortOrder = sortOrder
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        scopeType = try c.decodeIfPresent(String.self, forKey: .scopeType) ?? "session"
        scopeId = try c.decodeIfPresent(String.self, forKey: .scopeId) ?? ""
        label = try c.decodeIfPresent(String.self, forKey: .label) ?? ""
        content = try c.decodeIfPresent(String.self, forKey: .content) ?? ""
        sortOrder = try c.decodeIfPresent(Int.self, forKey: .sortOrder) ?? 0
        createdAt = try c.decodeIfPresent(Int64.self, forKey: .createdAt) ?? 0
        updatedAt = try c.decodeIfPresent(Int64.self, forKey: .updatedAt) ?? 0
    }

    private enum CodingKeys: String, CodingKey {
        case id, scopeType, scopeId, label, content, sortOrder, createdAt, updatedAt
    }
}

public struct QuickPromptsResponse: Decodable, Equatable, Sendable {
    public let prompts: [QuickPromptDto]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        prompts = try c.decodeIfPresent([QuickPromptDto].self, forKey: .prompts) ?? []
    }

    private enum CodingKeys: String, CodingKey { case prompts }
}

public struct QuickPromptResponse: Decodable, Equatable, Sendable {
    public let prompt: QuickPromptDto
}

public struct CreateQuickPromptRequest: Encodable, Equatable, Sendable {
    public let scopeType: String
    public let scopeId: String
    public let label: String
    public let content: String

    public init(scopeType: String, scopeId: String, label: String = "", content: String) {
        self.scopeType = scopeType
        self.scopeId = scopeId
        self.label = label
        self.content = content
    }
}

public struct UpdateQuickPromptRequest: Encodable, Equatable, Sendable {
    public let label: String?
    public let content: String?
    public let sortOrder: Int?

    public init(label: String? = nil, content: String? = nil, sortOrder: Int? = nil) {
        self.label = label
        self.content = content
        self.sortOrder = sortOrder
    }
}
