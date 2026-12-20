/// Workspace 与目录选择器的 wire 模型。
public struct WorkspaceDto: Decodable, Equatable, Sendable {
    public let id: String
    public let name: String
    /// 主目录，也是新会话的 spawn cwd。
    public let path: String
    /// 额外授予该工作区的目录；该工作区所有会话都继承。
    public let dirs: [String]
    /// 文件 Tab 的浏览书签。**不授予 agent 任何权限**。
    public let shortcutDirs: [String]
    public let isDefault: Bool
    /// 旧客户端的兼容镜像；新代码用 `builtinKey` 判断受管空间。
    public let isBuiltin: Bool
    /// 内置空间定义的身份；nil = 用户自建工作区。
    public let builtinKey: String?
    /// 绑定的空间模版 key（支持 1:N 多目录复用）。
    public let templateKey: String?
    /// 最近一次套用的模版版本。
    public let templateVersion: String?
    /// 为 true 时表示主目录是 daemon 托管的多仓库容器目录。
    public let managedCwd: Bool
    /// 已绑定模版的只读元信息。
    public let templateMeta: WorkspaceTemplateMetaDto?
    /// `dev` | `life`；旧 daemon 不发时按 dev 处理。
    public let family: String
    /// `off` | `portable` | `full`；只有 life 有意义。
    public let profileMode: String
    /// dev 专用：life 是否可单向读；默认关。
    public let lifeReadable: Bool
    /// 新建会话默认 runtime；nil = 跟随全局（claude）。
    public let defaultRuntime: String?
    /// 新建会话默认权限模式；nil = 跟随全局。
    public let defaultPermissionMode: String?
    public let enabled: Bool
    public let sessionCount: Int
    public let createdAt: Int64
    public let lastUsedAt: Int64

    /// 受管内置空间：不可删、归属某个定义。管理语义只看这个。
    public var isManagedBuiltinSpace: Bool { isBuiltin || !(builtinKey ?? "").isEmpty }

    /// 个人空间语义（名称 / 欢迎页 / 隐藏目录与知识卡片）。行为轴，不是管理身份。
    public var isPersonalSpace: Bool { family == "life" }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        name = try container.decodeIfPresent(String.self, forKey: .name) ?? ""
        path = try container.decodeIfPresent(String.self, forKey: .path) ?? ""
        dirs = try container.decodeIfPresent([String].self, forKey: .dirs) ?? []
        shortcutDirs = try container.decodeIfPresent([String].self, forKey: .shortcutDirs) ?? []
        isDefault = try container.decodeIfPresent(Bool.self, forKey: .isDefault) ?? false
        isBuiltin = try container.decodeIfPresent(Bool.self, forKey: .isBuiltin) ?? false
        builtinKey = try container.decodeIfPresent(String.self, forKey: .builtinKey)
        templateKey = try container.decodeIfPresent(String.self, forKey: .templateKey)
        templateVersion = try container.decodeIfPresent(String.self, forKey: .templateVersion)
        managedCwd = try container.decodeIfPresent(Bool.self, forKey: .managedCwd) ?? false
        templateMeta = try container.decodeIfPresent(WorkspaceTemplateMetaDto.self, forKey: .templateMeta)
        family = try container.decodeIfPresent(String.self, forKey: .family) ?? "dev"
        profileMode = try container.decodeIfPresent(String.self, forKey: .profileMode) ?? "portable"
        lifeReadable = try container.decodeIfPresent(Bool.self, forKey: .lifeReadable) ?? false
        defaultRuntime = try container.decodeIfPresent(String.self, forKey: .defaultRuntime)
        defaultPermissionMode = try container.decodeIfPresent(String.self, forKey: .defaultPermissionMode)
        enabled = try container.decodeIfPresent(Bool.self, forKey: .enabled) ?? true
        sessionCount = try container.decodeIfPresent(Int.self, forKey: .sessionCount) ?? 0
        createdAt = try container.decodeIfPresent(Int64.self, forKey: .createdAt) ?? 0
        lastUsedAt = try container.decodeIfPresent(Int64.self, forKey: .lastUsedAt) ?? 0
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, path, dirs, shortcutDirs, isDefault, isBuiltin, builtinKey, enabled
        case templateKey, templateVersion, managedCwd, templateMeta
        case family, profileMode, lifeReadable, defaultRuntime, defaultPermissionMode
        case sessionCount, createdAt, lastUsedAt
    }
}

public struct WorkspacesResponse: Decodable, Equatable, Sendable {
    public let workspaces: [WorkspaceDto]

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        workspaces = try container.decodeIfPresent([WorkspaceDto].self, forKey: .workspaces) ?? []
    }

    private enum CodingKeys: String, CodingKey {
        case workspaces
    }
}

public struct CreateWorkspaceRequest: Encodable, Equatable, Sendable {
    public let name: String?
    public let path: String?
    public let managedCwd: Bool?
    public let templateKey: String?
    public let dirs: [String]?

    public init(
        name: String? = nil,
        path: String? = nil,
        managedCwd: Bool? = nil,
        templateKey: String? = nil,
        dirs: [String]? = nil
    ) {
        self.name = name
        self.path = path
        self.managedCwd = managedCwd
        self.templateKey = templateKey
        self.dirs = dirs
    }
}

public struct UpdateWorkspaceRequest: Encodable, Equatable, Sendable {
    public let name: String?
    public let isDefault: Bool?
    public let enabled: Bool?
    public let defaultRuntime: String?
    public let defaultPermissionMode: String?

    public init(
        name: String? = nil,
        isDefault: Bool? = nil,
        enabled: Bool? = nil,
        defaultRuntime: String? = nil,
        defaultPermissionMode: String? = nil
    ) {
        self.name = name
        self.isDefault = isDefault
        self.enabled = enabled
        self.defaultRuntime = defaultRuntime
        self.defaultPermissionMode = defaultPermissionMode
    }
}

public struct WorkspaceResponse: Decodable, Equatable, Sendable {
    public let ok: Bool
    public let workspace: WorkspaceDto?

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        ok = try container.decodeIfPresent(Bool.self, forKey: .ok) ?? false
        workspace = try container.decodeIfPresent(WorkspaceDto.self, forKey: .workspace)
    }

    private enum CodingKeys: String, CodingKey {
        case ok, workspace
    }
}

public struct WorkspaceDirsRequest: Encodable, Equatable, Sendable {
    public let path: String

    public init(path: String) {
        self.path = path
    }
}

public struct WorkspaceDirsResponse: Decodable, Equatable, Sendable {
    public let ok: Bool
    public let dirs: [String]

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        ok = try container.decodeIfPresent(Bool.self, forKey: .ok) ?? false
        dirs = try container.decodeIfPresent([String].self, forKey: .dirs) ?? []
    }

    private enum CodingKeys: String, CodingKey {
        case ok, dirs
    }
}

public struct WorkspaceShortcutsResponse: Decodable, Equatable, Sendable {
    public let ok: Bool
    public let shortcutDirs: [String]

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        ok = try container.decodeIfPresent(Bool.self, forKey: .ok) ?? false
        shortcutDirs = try container.decodeIfPresent([String].self, forKey: .shortcutDirs) ?? []
    }

    private enum CodingKeys: String, CodingKey {
        case ok, shortcutDirs
    }
}

public struct DirectoryEntryDto: Decodable, Equatable, Sendable {
    public let name: String
    public let path: String
    public let isWorkspace: Bool
}

/// `GET /api/fs/directories` — one level of a tree, folders only.
public struct DirectoriesResponse: Decodable, Equatable, Sendable {
    public let path: String
    public let parent: String?
    public let entries: [DirectoryEntryDto]

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        path = try container.decodeIfPresent(String.self, forKey: .path) ?? ""
        parent = try container.decodeIfPresent(String.self, forKey: .parent)
        entries = try container.decodeIfPresent([DirectoryEntryDto].self, forKey: .entries) ?? []
    }

    private enum CodingKeys: String, CodingKey {
        case path, parent, entries
    }
}

public struct SpaceUiQuickActionDto: Decodable, Equatable, Sendable {
    public let id: String
    public let label: String
    public let description: String?
    public let botKey: String?
    public let prompt: String
}

public struct SpaceUiNavItemDto: Decodable, Equatable, Sendable {
    public let id: String
    public let label: String
    public let icon: String?
    public let order: Int?
    public let viewKey: String
}

public struct SpaceUiManifestDto: Decodable, Equatable, Sendable {
    public let icon: String?
    public let accent: String?
    public let tagline: String?
    public let modules: [String]?
    public let uiProfile: String?
    public let quickActions: [SpaceUiQuickActionDto]?
    public let navItems: [SpaceUiNavItemDto]?
}

public struct SpaceTemplateBotPreviewDto: Decodable, Equatable, Sendable {
    public let key: String
    public let name: String
    public let summary: String
    public let avatar: String?
    public let readOnly: Bool
}

public struct SpaceTemplateDto: Decodable, Equatable, Sendable {
    public let key: String
    public let name: String
    public let description: String
    public let mode: String
    public let family: String
    public let order: Int
    public let version: String
    public let hasBin: Bool
    public let hasSkills: Bool
    public let hasMcp: Bool?
    public let skillIds: [String]
    public let bots: [SpaceTemplateBotPreviewDto]
    public let ui: SpaceUiManifestDto?
}

public struct WorkspaceTemplateMetaDto: Decodable, Equatable, Sendable {
    public let key: String
    public let name: String
    public let description: String
    public let mode: String
    public let version: String
    public let hasBin: Bool
    public let hasSkills: Bool
    public let hasMcp: Bool?
    public let botCount: Int
    public let ui: SpaceUiManifestDto?
}

public struct SpaceTemplatesResponse: Decodable, Equatable, Sendable {
    public let templates: [SpaceTemplateDto]

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        templates = try container.decodeIfPresent([SpaceTemplateDto].self, forKey: .templates) ?? []
    }

    private enum CodingKeys: String, CodingKey {
        case templates
    }
}

public struct ApplyWorkspaceTemplateRequest: Encodable, Equatable, Sendable {
    public let templateKey: String?

    public init(templateKey: String?) {
        self.templateKey = templateKey
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        if let templateKey {
            try container.encode(templateKey, forKey: .templateKey)
        } else {
            try container.encodeNil(forKey: .templateKey)
        }
    }

    private enum CodingKeys: String, CodingKey {
        case templateKey
    }
}

public struct ApplyWorkspaceTemplateResponse: Decodable, Equatable, Sendable {
    public let ok: Bool
    public let workspace: WorkspaceDto?
    public let seededDocs: [String]
    public let seededBots: [String]

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        ok = try container.decodeIfPresent(Bool.self, forKey: .ok) ?? false
        workspace = try container.decodeIfPresent(WorkspaceDto.self, forKey: .workspace)
        seededDocs = try container.decodeIfPresent([String].self, forKey: .seededDocs) ?? []
        seededBots = try container.decodeIfPresent([String].self, forKey: .seededBots) ?? []
    }

    private enum CodingKeys: String, CodingKey {
        case ok, workspace, seededDocs, seededBots
    }
}

public struct ResetWorkspaceTemplateRequest: Encodable, Equatable, Sendable {
    public let docs: Bool
    public let bots: Bool

    public init(docs: Bool = true, bots: Bool = true) {
        self.docs = docs
        self.bots = bots
    }
}

public struct ResetWorkspaceTemplateResponse: Decodable, Equatable, Sendable {
    public let ok: Bool
    public let workspace: WorkspaceDto?
    public let restoredDocs: [String]
    public let restoredBots: [String]

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        ok = try container.decodeIfPresent(Bool.self, forKey: .ok) ?? false
        workspace = try container.decodeIfPresent(WorkspaceDto.self, forKey: .workspace)
        restoredDocs = try container.decodeIfPresent([String].self, forKey: .restoredDocs) ?? []
        restoredBots = try container.decodeIfPresent([String].self, forKey: .restoredBots) ?? []
    }

    private enum CodingKeys: String, CodingKey {
        case ok, workspace, restoredDocs, restoredBots
    }
}

public struct WorkspaceInstructionsDto: Decodable, Equatable, Sendable {
    public let files: [String]
    public let source: String?
    public let content: String
    public let updatedAt: Int64?
    public let diverged: Bool
    /// `"repo"` (`CLAUDE.md` / `AGENTS.md`) or `"workspace_doc"` (`WORKSPACE.md`).
    public let backing: String?

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        files = try container.decodeIfPresent([String].self, forKey: .files) ?? []
        source = try container.decodeIfPresent(String.self, forKey: .source)
        content = try container.decodeIfPresent(String.self, forKey: .content) ?? ""
        updatedAt = try container.decodeIfPresent(Int64.self, forKey: .updatedAt)
        diverged = try container.decodeIfPresent(Bool.self, forKey: .diverged) ?? false
        backing = try container.decodeIfPresent(String.self, forKey: .backing)
    }

    private enum CodingKeys: String, CodingKey {
        case files, source, content, updatedAt, diverged, backing
    }
}

public struct UpdateWorkspaceInstructionsRequest: Encodable, Equatable, Sendable {
    public let content: String

    public init(content: String) {
        self.content = content
    }
}
