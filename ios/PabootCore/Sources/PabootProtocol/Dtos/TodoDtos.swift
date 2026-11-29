import Foundation

/// Global-todo wire models. Mirrors `daemon/src/types/api.ts`.

public struct TodoSubtaskDto: Decodable, Equatable, Sendable {
    public let id: String
    public let title: String
    public let done: Bool
}

public struct TodoDto: Decodable, Equatable, Sendable {
    public let id: String
    public let title: String
    public let dueAt: Int64?
    /// none | low | medium | high
    public let priority: String
    /// open | done
    public let status: String
    /// user | ai
    public let source: String
    /// Origin workspace; nil = untagged/personal.
    public let workspaceId: String?
    public let sourceSessionId: String?
    public let tags: [String]
    public let subtasks: [TodoSubtaskDto]
    public let completedAt: Int64?
    public let createdAt: Int64
    public let updatedAt: Int64

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        title = try container.decodeIfPresent(String.self, forKey: .title) ?? ""
        dueAt = try container.decodeIfPresent(Int64.self, forKey: .dueAt)
        priority = try container.decodeIfPresent(String.self, forKey: .priority) ?? "none"
        status = try container.decodeIfPresent(String.self, forKey: .status) ?? "open"
        source = try container.decodeIfPresent(String.self, forKey: .source) ?? "user"
        workspaceId = try container.decodeIfPresent(String.self, forKey: .workspaceId)
        sourceSessionId = try container.decodeIfPresent(String.self, forKey: .sourceSessionId)
        tags = try container.decodeIfPresent([String].self, forKey: .tags) ?? []
        subtasks = try container.decodeIfPresent([TodoSubtaskDto].self, forKey: .subtasks) ?? []
        completedAt = try container.decodeIfPresent(Int64.self, forKey: .completedAt)
        createdAt = try container.decodeIfPresent(Int64.self, forKey: .createdAt) ?? 0
        updatedAt = try container.decodeIfPresent(Int64.self, forKey: .updatedAt) ?? 0
    }

    private enum CodingKeys: String, CodingKey {
        case id, title, dueAt, priority, status, source, workspaceId, sourceSessionId
        case tags, subtasks, completedAt, createdAt, updatedAt
    }
}

public struct TodosResponse: Decodable, Equatable, Sendable {
    public let todos: [TodoDto]

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        todos = try container.decodeIfPresent([TodoDto].self, forKey: .todos) ?? []
    }

    private enum CodingKeys: String, CodingKey { case todos }
}

public struct TodoResponse: Decodable, Equatable, Sendable {
    public let todo: TodoDto
}

public struct TodoTagsResponse: Decodable, Equatable, Sendable {
    public let tags: [String]

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        tags = try container.decodeIfPresent([String].self, forKey: .tags) ?? []
    }

    private enum CodingKeys: String, CodingKey { case tags }
}

public struct CreateTodoRequest: Encodable, Sendable {
    public let title: String
    public let dueAt: Int64?
    public let priority: String?
    public let workspaceId: String?
    public let tags: [String]?
    public let subtasks: [String]?

    public init(
        title: String,
        dueAt: Int64? = nil,
        priority: String? = nil,
        workspaceId: String? = nil,
        tags: [String]? = nil,
        subtasks: [String]? = nil
    ) {
        self.title = title
        self.dueAt = dueAt
        self.priority = priority
        self.workspaceId = workspaceId
        self.tags = tags
        self.subtasks = subtasks
    }
}

public struct UpdateTodoRequest: Encodable, Sendable {
    public let title: String?
    public let priority: String?
    public let status: String?
    public let workspaceId: String?
    public let tags: [String]?

    public init(
        title: String? = nil,
        priority: String? = nil,
        status: String? = nil,
        workspaceId: String? = nil,
        tags: [String]? = nil
    ) {
        self.title = title
        self.priority = priority
        self.status = status
        self.workspaceId = workspaceId
        self.tags = tags
    }
}

public struct TodoSubtaskBody: Encodable, Sendable {
    public let title: String?
    public let done: Bool?

    public init(title: String? = nil, done: Bool? = nil) {
        self.title = title
        self.done = done
    }
}
