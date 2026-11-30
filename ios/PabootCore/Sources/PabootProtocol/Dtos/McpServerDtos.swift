import Foundation

/// 用户自定义 MCP server。与 `daemon/src/types/api.ts` 对齐。

/// 列表项：env / header 的值不下发，只给键名。
public struct McpServerDto: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let transport: String
    public let command: String?
    public let args: [String]
    public let envKeys: [String]
    public let url: String?
    public let headerKeys: [String]
    public let enabled: Bool
    public let createdAt: Int64
    public let updatedAt: Int64

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        transport = try c.decodeIfPresent(String.self, forKey: .transport) ?? "stdio"
        command = try c.decodeIfPresent(String.self, forKey: .command)
        args = try c.decodeIfPresent([String].self, forKey: .args) ?? []
        envKeys = try c.decodeIfPresent([String].self, forKey: .envKeys) ?? []
        url = try c.decodeIfPresent(String.self, forKey: .url)
        headerKeys = try c.decodeIfPresent([String].self, forKey: .headerKeys) ?? []
        enabled = try c.decodeIfPresent(Bool.self, forKey: .enabled) ?? true
        createdAt = try c.decodeIfPresent(Int64.self, forKey: .createdAt) ?? 0
        updatedAt = try c.decodeIfPresent(Int64.self, forKey: .updatedAt) ?? 0
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, transport, command, args, envKeys, url, headerKeys,
             enabled, createdAt, updatedAt
    }
}

public struct McpServersResponse: Decodable, Equatable, Sendable {
    public let servers: [McpServerDto]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        servers = try c.decodeIfPresent([McpServerDto].self, forKey: .servers) ?? []
    }

    private enum CodingKeys: String, CodingKey { case servers }
}

/// 编辑态：包含 env / header 的值。
public struct McpServerDetailDto: Decodable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let transport: String
    public let command: String?
    public let args: [String]
    public let env: [String: String]
    public let url: String?
    public let headers: [String: String]
    public let enabled: Bool

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        transport = try c.decodeIfPresent(String.self, forKey: .transport) ?? "stdio"
        command = try c.decodeIfPresent(String.self, forKey: .command)
        args = try c.decodeIfPresent([String].self, forKey: .args) ?? []
        env = try c.decodeIfPresent([String: String].self, forKey: .env) ?? [:]
        url = try c.decodeIfPresent(String.self, forKey: .url)
        headers = try c.decodeIfPresent([String: String].self, forKey: .headers) ?? [:]
        enabled = try c.decodeIfPresent(Bool.self, forKey: .enabled) ?? true
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, transport, command, args, env, url, headers, enabled
    }
}

public struct McpServerResponse: Decodable, Equatable, Sendable {
    public let server: McpServerDetailDto

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        server = try c.decode(McpServerDetailDto.self, forKey: .server)
    }

    private enum CodingKeys: String, CodingKey { case server }
}

public struct McpServerRequest: Encodable, Sendable {
    public var name: String
    public var transport: String
    public var command: String?
    public var args: [String]?
    public var env: [String: String]?
    public var url: String?
    public var headers: [String: String]?
    public var enabled: Bool?

    public init(
        name: String,
        transport: String,
        command: String? = nil,
        args: [String]? = nil,
        env: [String: String]? = nil,
        url: String? = nil,
        headers: [String: String]? = nil,
        enabled: Bool? = nil
    ) {
        self.name = name
        self.transport = transport
        self.command = command
        self.args = args
        self.env = env
        self.url = url
        self.headers = headers
        self.enabled = enabled
    }
}

public struct McpServerToolDto: Decodable, Equatable, Sendable {
    public let name: String
    public let description: String

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        description = try c.decodeIfPresent(String.self, forKey: .description) ?? ""
    }

    private enum CodingKeys: String, CodingKey { case name, description }
}

public struct McpServerTestResponse: Decodable, Equatable, Sendable {
    public let ok: Bool
    public let tools: [McpServerToolDto]
    public let error: String?

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        ok = try c.decodeIfPresent(Bool.self, forKey: .ok) ?? false
        tools = try c.decodeIfPresent([McpServerToolDto].self, forKey: .tools) ?? []
        error = try c.decodeIfPresent(String.self, forKey: .error)
    }

    private enum CodingKeys: String, CodingKey { case ok, tools, error }
}
