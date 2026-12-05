import Foundation

/// 技能（SKILL.md）。与 `daemon/src/types/api.ts` 对齐。

public struct SkillDto: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let description: String
    public let whenToUse: String?
    /// `workspace` | `user`
    public let source: String
    /// `user` | `workspace`
    public let scope: String
    public let workspaceId: String?
    /// 同步到哪些 runtime（`claude` / `codex` / `dsh`）；空表示只存 paboot。
    public let runtimes: [String]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        description = try c.decodeIfPresent(String.self, forKey: .description) ?? ""
        whenToUse = try c.decodeIfPresent(String.self, forKey: .whenToUse)
        source = try c.decodeIfPresent(String.self, forKey: .source) ?? "user"
        scope = try c.decodeIfPresent(String.self, forKey: .scope) ?? "user"
        workspaceId = try c.decodeIfPresent(String.self, forKey: .workspaceId)
        // An older daemon omits `runtimes`; its skills are linked into all three.
        runtimes = try c.decodeIfPresent([String].self, forKey: .runtimes)
            ?? ["claude", "codex", "dsh"]
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, description, whenToUse, source, scope, workspaceId, runtimes
    }
}

public struct SkillsResponse: Decodable, Equatable, Sendable {
    public let skills: [SkillDto]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        skills = try c.decodeIfPresent([SkillDto].self, forKey: .skills) ?? []
    }

    private enum CodingKeys: String, CodingKey { case skills }
}

public struct SkillFileDto: Decodable, Equatable, Sendable {
    public let path: String
    public let size: Int

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        path = try c.decode(String.self, forKey: .path)
        size = try c.decodeIfPresent(Int.self, forKey: .size) ?? 0
    }

    private enum CodingKeys: String, CodingKey { case path, size }
}

public struct SkillFileInput: Codable, Equatable, Sendable {
    public let path: String
    public let content: String

    public init(path: String, content: String) {
        self.path = path
        self.content = content
    }
}

public struct SkillDetailDto: Decodable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let description: String
    public let whenToUse: String?
    public let scope: String
    public let runtimes: [String]
    public let body: String
    public let allowedTools: [String]
    public let files: [SkillFileDto]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        description = try c.decodeIfPresent(String.self, forKey: .description) ?? ""
        whenToUse = try c.decodeIfPresent(String.self, forKey: .whenToUse)
        scope = try c.decodeIfPresent(String.self, forKey: .scope) ?? "user"
        runtimes = try c.decodeIfPresent([String].self, forKey: .runtimes)
            ?? ["claude", "codex", "dsh"]
        body = try c.decodeIfPresent(String.self, forKey: .body) ?? ""
        allowedTools = try c.decodeIfPresent([String].self, forKey: .allowedTools) ?? []
        files = try c.decodeIfPresent([SkillFileDto].self, forKey: .files) ?? []
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, description, whenToUse, scope, runtimes, body, allowedTools, files
    }
}

public struct SkillResponse: Decodable, Equatable, Sendable {
    public let skill: SkillDetailDto

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        skill = try c.decode(SkillDetailDto.self, forKey: .skill)
    }

    private enum CodingKeys: String, CodingKey { case skill }
}

/// Runtime 自己目录里已有的技能（含其他工具安装的）。
public struct RuntimeSkillDto: Decodable, Equatable, Identifiable, Sendable {
    public let runtime: String
    public let id: String
    public let name: String
    public let description: String
    public let whenToUse: String?
    public let path: String
    /// `dir` | `file`
    public let layout: String
    public let symlink: Bool
    public let managedByPaboot: Bool

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        runtime = try c.decode(String.self, forKey: .runtime)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? id
        description = try c.decodeIfPresent(String.self, forKey: .description) ?? ""
        whenToUse = try c.decodeIfPresent(String.self, forKey: .whenToUse)
        path = try c.decodeIfPresent(String.self, forKey: .path) ?? ""
        layout = try c.decodeIfPresent(String.self, forKey: .layout) ?? "dir"
        symlink = try c.decodeIfPresent(Bool.self, forKey: .symlink) ?? false
        managedByPaboot = try c.decodeIfPresent(Bool.self, forKey: .managedByPaboot) ?? false
    }

    private enum CodingKeys: String, CodingKey {
        case runtime, id, name, description, whenToUse, path, layout, symlink, managedByPaboot
    }
}

public struct RuntimeSkillsResponse: Decodable, Equatable, Sendable {
    public let skills: [RuntimeSkillDto]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        skills = try c.decodeIfPresent([RuntimeSkillDto].self, forKey: .skills) ?? []
    }

    private enum CodingKeys: String, CodingKey { case skills }
}

public struct SkillRuntimesRequest: Encodable, Sendable {
    public let runtimes: [String]

    public init(runtimes: [String]) {
        self.runtimes = runtimes
    }
}

public struct SkillRuntimesResponse: Decodable, Equatable, Sendable {
    public let ok: Bool
    public let id: String
    public let runtimes: [String]

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        ok = try c.decodeIfPresent(Bool.self, forKey: .ok) ?? false
        id = try c.decodeIfPresent(String.self, forKey: .id) ?? ""
        runtimes = try c.decodeIfPresent([String].self, forKey: .runtimes) ?? []
    }

    private enum CodingKeys: String, CodingKey { case ok, id, runtimes }
}

public struct UpsertSkillRequest: Encodable, Sendable {
    public var name: String?
    public var description: String
    public var whenToUse: String?
    public var allowedTools: [String]?
    public var body: String
    /// Only sent for new / AI drafts; omitting it preserves existing bundle files.
    public var files: [SkillFileInput]?

    public init(
        name: String? = nil,
        description: String,
        whenToUse: String? = nil,
        allowedTools: [String]? = nil,
        body: String,
        files: [SkillFileInput]? = nil
    ) {
        self.name = name
        self.description = description
        self.whenToUse = whenToUse
        self.allowedTools = allowedTools
        self.body = body
        self.files = files
    }
}
