/// `GET /api/config` — daemon-side defaults.
public struct ConfigWorkspaceDto: Decodable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let path: String
    public let isDefault: Bool
    public let enabled: Bool

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        name = try container.decodeIfPresent(String.self, forKey: .name) ?? ""
        path = try container.decodeIfPresent(String.self, forKey: .path) ?? ""
        isDefault = try container.decodeIfPresent(Bool.self, forKey: .isDefault) ?? false
        enabled = try container.decodeIfPresent(Bool.self, forKey: .enabled) ?? true
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, path, isDefault, enabled
    }
}

public struct ServerConfigDto: Decodable, Equatable, Sendable {
    public let host: String
    public let port: Int
    public let dataDir: String
    public let tls: Bool
    public let restartRequired: [String]

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        host = try container.decodeIfPresent(String.self, forKey: .host) ?? ""
        port = try container.decodeIfPresent(Int.self, forKey: .port) ?? 0
        dataDir = try container.decodeIfPresent(String.self, forKey: .dataDir) ?? ""
        tls = try container.decodeIfPresent(Bool.self, forKey: .tls) ?? false
        restartRequired = try container.decodeIfPresent([String].self, forKey: .restartRequired) ?? []
    }

    private enum CodingKeys: String, CodingKey {
        case host, port, dataDir, tls, restartRequired
    }
}

/// Global reply style: `mode` = off | brief | detailed | custom.
public struct ReplyStyleDto: Codable, Equatable, Sendable {
    public let mode: String
    public let custom: String?

    public init(mode: String, custom: String? = nil) {
        self.mode = mode
        self.custom = custom
    }
}

public struct ConfigResponse: Decodable, Equatable, Sendable {
    public let defaultPermissionMode: String
    /// `local` on a personal machine; `server-strict` on a deployment.
    public let securityProfile: String
    /// Whether the active profile honors `permissionMode=bypass`.
    public let bypassAllowed: Bool
    public let defaultWorkspaceId: String?
    /// `<provider>:<model>`; nil = record-only.
    public let memoryModel: String?
    /// Global reply style; older daemons omit it (treat as `brief`).
    public let replyStyle: ReplyStyleDto?
    public let workspaces: [ConfigWorkspaceDto]
    public let server: ServerConfigDto?

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        defaultPermissionMode = try container.decodeIfPresent(String.self, forKey: .defaultPermissionMode) ?? "auto"
        securityProfile = try container.decodeIfPresent(String.self, forKey: .securityProfile) ?? "local"
        bypassAllowed = try container.decodeIfPresent(Bool.self, forKey: .bypassAllowed) ?? true
        defaultWorkspaceId = try container.decodeIfPresent(String.self, forKey: .defaultWorkspaceId)
        memoryModel = try container.decodeIfPresent(String.self, forKey: .memoryModel)
        replyStyle = try container.decodeIfPresent(ReplyStyleDto.self, forKey: .replyStyle)
        workspaces = try container.decodeIfPresent([ConfigWorkspaceDto].self, forKey: .workspaces) ?? []
        server = try container.decodeIfPresent(ServerConfigDto.self, forKey: .server)
    }

    private enum CodingKeys: String, CodingKey {
        case defaultPermissionMode, securityProfile, bypassAllowed, defaultWorkspaceId, memoryModel
        case replyStyle, workspaces, server
    }
}

public struct UpdateConfigRequest: Encodable, Equatable, Sendable {
    public let defaultPermissionMode: String?
    public let defaultWorkspaceId: String?
    public let replyStyle: ReplyStyleDto?

    public init(
        defaultPermissionMode: String? = nil,
        defaultWorkspaceId: String? = nil,
        replyStyle: ReplyStyleDto? = nil
    ) {
        self.defaultPermissionMode = defaultPermissionMode
        self.defaultWorkspaceId = defaultWorkspaceId
        self.replyStyle = replyStyle
    }
}

public struct ConfigUpdateResponse: Decodable, Equatable, Sendable {
    public let ok: Bool
    public let config: ConfigResponse?

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        ok = try container.decodeIfPresent(Bool.self, forKey: .ok) ?? false
        config = try container.decodeIfPresent(ConfigResponse.self, forKey: .config)
    }

    private enum CodingKeys: String, CodingKey {
        case ok, config
    }
}
