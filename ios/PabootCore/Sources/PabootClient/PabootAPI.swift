#if canImport(Darwin)
import Foundation
import PabootProtocol

/// REST surface of the daemon. Every path mirrors `daemon/src/types/api.ts`.
public final class PabootAPI {
    private let location: DaemonLocation
    private let http: HTTPClient

    public init(location: DaemonLocation, http: HTTPClient = HTTPClient()) {
        self.location = location
        self.http = http
    }

    // MARK: - Discovery / config

    public func health() async throws -> HealthDto {
        try await get("api/health", authenticated: false, as: HealthDto.self)
    }

    public func config() async throws -> ConfigResponse {
        try await get("api/config", authenticated: true, as: ConfigResponse.self)
    }

    public func updateConfig(_ body: UpdateConfigRequest) async throws -> ConfigUpdateResponse {
        try await request(
            "PATCH",
            path: "api/config",
            body: try encode(body),
            authenticated: true,
            as: ConfigUpdateResponse.self
        )
    }

    public func spaceTemplates() async throws -> SpaceTemplatesResponse {
        try await get("api/space-templates", authenticated: true, as: SpaceTemplatesResponse.self)
    }

    public func workspaces() async throws -> WorkspacesResponse {
        try await get("api/workspaces", authenticated: true, as: WorkspacesResponse.self)
    }

    public func createWorkspace(_ body: CreateWorkspaceRequest) async throws -> WorkspaceResponse {
        try await request(
            "POST",
            path: "api/workspaces",
            body: try encode(body),
            authenticated: true,
            as: WorkspaceResponse.self
        )
    }

    public func applyWorkspaceTemplate(
        id: String,
        templateKey: String?
    ) async throws -> ApplyWorkspaceTemplateResponse {
        try await request(
            "PUT",
            path: "api/workspaces/\(id)/template",
            body: try encode(ApplyWorkspaceTemplateRequest(templateKey: templateKey)),
            authenticated: true,
            as: ApplyWorkspaceTemplateResponse.self
        )
    }

    public func resetWorkspaceTemplate(
        id: String,
        docs: Bool = true,
        bots: Bool = true
    ) async throws -> ResetWorkspaceTemplateResponse {
        try await request(
            "POST",
            path: "api/workspaces/\(id)/template/reset",
            body: try encode(ResetWorkspaceTemplateRequest(docs: docs, bots: bots)),
            authenticated: true,
            as: ResetWorkspaceTemplateResponse.self
        )
    }

    public func updateWorkspace(id: String, body: UpdateWorkspaceRequest) async throws -> WorkspaceResponse {
        try await request(
            "PATCH",
            path: "api/workspaces/\(id)",
            body: try encode(body),
            authenticated: true,
            as: WorkspaceResponse.self
        )
    }

    public func workspaceInstructions(id: String) async throws -> WorkspaceInstructionsDto {
        try await get("api/workspaces/\(id)/instructions", authenticated: true, as: WorkspaceInstructionsDto.self)
    }

    public func updateWorkspaceInstructions(
        id: String,
        content: String
    ) async throws -> WorkspaceInstructionsDto {
        try await request(
            "PUT",
            path: "api/workspaces/\(id)/instructions",
            body: try encode(UpdateWorkspaceInstructionsRequest(content: content)),
            authenticated: true,
            as: WorkspaceInstructionsDto.self
        )
    }

    public func deleteWorkspace(id: String, cascade: Bool = false) async throws -> OkResponse {
        var query: [URLQueryItem] = []
        if cascade {
            query.append(URLQueryItem(name: "cascade", value: "1"))
        }
        return try await request(
            "DELETE",
            path: "api/workspaces/\(id)",
            query: query,
            authenticated: true,
            as: OkResponse.self
        )
    }

    // MARK: - Knowledge (K0)

    public func knowledge(
        workspaceId: String,
        status: String? = nil,
        verified: Bool? = nil,
        query: String? = nil
    ) async throws -> KnowledgeDocsResponse {
        var items: [URLQueryItem] = []
        if let status, !status.isEmpty {
            items.append(URLQueryItem(name: "status", value: status))
        }
        if let verified {
            items.append(URLQueryItem(name: "verified", value: verified ? "true" : "false"))
        }
        if let query, !query.isEmpty {
            items.append(URLQueryItem(name: "q", value: query))
        }
        return try await get(
            "api/workspaces/\(workspaceId)/knowledge",
            query: items,
            authenticated: true,
            as: KnowledgeDocsResponse.self
        )
    }

    public func knowledgeDoc(workspaceId: String, id: String) async throws -> KnowledgeDocResponse {
        try await get(
            "api/workspaces/\(workspaceId)/knowledge/\(id)",
            authenticated: true,
            as: KnowledgeDocResponse.self
        )
    }

    public func verifyKnowledge(
        workspaceId: String,
        id: String,
        verified: Bool
    ) async throws -> KnowledgeVerifyResponse {
        try await request(
            "POST",
            path: "api/workspaces/\(workspaceId)/knowledge/\(id)/verify",
            body: try encode(KnowledgeVerifyRequest(verified: verified)),
            authenticated: true,
            as: KnowledgeVerifyResponse.self
        )
    }

    // MARK: - Memory v2

    public func memoryItems(scope: String, status: String? = nil) async throws -> MemoryItemsResponse {
        var items = [URLQueryItem(name: "scope", value: scope)]
        if let status, !status.isEmpty {
            items.append(URLQueryItem(name: "status", value: status))
        }
        return try await get("api/memory/items", query: items, authenticated: true, as: MemoryItemsResponse.self)
    }

    public func createMemoryItem(
        scope: String,
        body: CreateMemoryItemRequest
    ) async throws -> MemoryItemResponse {
        try await request(
            "POST",
            path: "api/memory/items",
            query: [URLQueryItem(name: "scope", value: scope)],
            body: try encode(body),
            authenticated: true,
            as: MemoryItemResponse.self
        )
    }

    public func updateMemoryItem(
        id: String,
        scope: String,
        body: UpdateMemoryItemRequest
    ) async throws -> MemoryItemResponse {
        try await request(
            "PATCH",
            path: "api/memory/items/\(id)",
            query: [URLQueryItem(name: "scope", value: scope)],
            body: try encode(body),
            authenticated: true,
            as: MemoryItemResponse.self
        )
    }

    public func forgetMemoryItem(id: String, scope: String) async throws -> OkResponse {
        try await request(
            "DELETE",
            path: "api/memory/items/\(id)",
            query: [URLQueryItem(name: "scope", value: scope)],
            authenticated: true,
            as: OkResponse.self
        )
    }

    public func memoryStatus(scope: String) async throws -> MemoryStatusDto {
        try await get(
            "api/memory/status",
            query: [URLQueryItem(name: "scope", value: scope)],
            authenticated: true,
            as: MemoryStatusDto.self
        )
    }

    public func memoryBrief(scope: String, agentId: String? = nil) async throws -> MemoryBriefDto {
        var query = [URLQueryItem(name: "scope", value: scope)]
        if let agentId, !agentId.isEmpty {
            query.append(URLQueryItem(name: "agentId", value: agentId))
        }
        return try await get(
            "api/memory/brief",
            query: query,
            authenticated: true,
            as: MemoryBriefDto.self
        )
    }

    public func memoryEpisodes(scope: String) async throws -> MemoryEpisodesResponse {
        try await get(
            "api/memory/episodes",
            query: [URLQueryItem(name: "scope", value: scope)],
            authenticated: true,
            as: MemoryEpisodesResponse.self
        )
    }

    public func memorySearch(scope: String, q: String) async throws -> MemorySearchResponse {
        try await get(
            "api/memory/search",
            query: [
                URLQueryItem(name: "scope", value: scope),
                URLQueryItem(name: "q", value: q),
            ],
            authenticated: true,
            as: MemorySearchResponse.self
        )
    }

    public func setMemorySessionMode(_ body: MemorySessionModeRequest) async throws -> MemorySessionModeResponse {
        try await request(
            "PATCH",
            path: "api/memory/session",
            body: try encode(body),
            authenticated: true,
            as: MemorySessionModeResponse.self
        )
    }

    public func workspaceMemory(id: String) async throws -> WorkspaceMemoryDto {
        try await get(
            "api/workspaces/\(id)/memory",
            query: [],
            authenticated: true,
            as: WorkspaceMemoryDto.self
        )
    }

    public func addWorkspaceDir(id: String, path: String) async throws -> WorkspaceDirsResponse {
        try await request(
            "POST",
            path: "api/workspaces/\(id)/dirs",
            body: try encode(WorkspaceDirsRequest(path: path)),
            authenticated: true,
            as: WorkspaceDirsResponse.self
        )
    }

    public func removeWorkspaceDir(id: String, path: String) async throws -> WorkspaceDirsResponse {
        try await request(
            "DELETE",
            path: "api/workspaces/\(id)/dirs",
            body: try encode(WorkspaceDirsRequest(path: path)),
            authenticated: true,
            as: WorkspaceDirsResponse.self
        )
    }

    public func addWorkspaceShortcut(id: String, path: String) async throws -> WorkspaceShortcutsResponse {
        try await request(
            "POST",
            path: "api/workspaces/\(id)/shortcuts",
            body: try encode(WorkspaceDirsRequest(path: path)),
            authenticated: true,
            as: WorkspaceShortcutsResponse.self
        )
    }

    public func removeWorkspaceShortcut(id: String, path: String) async throws -> WorkspaceShortcutsResponse {
        try await request(
            "DELETE",
            path: "api/workspaces/\(id)/shortcuts",
            body: try encode(WorkspaceDirsRequest(path: path)),
            authenticated: true,
            as: WorkspaceShortcutsResponse.self
        )
    }

    /// One level of the daemon host's directory tree, folders only. `path == nil` means `~`.
    public func directories(path: String? = nil, showHidden: Bool = false) async throws -> DirectoriesResponse {
        var query: [URLQueryItem] = []
        if let path, !path.isEmpty {
            query.append(URLQueryItem(name: "path", value: path))
        }
        if showHidden {
            query.append(URLQueryItem(name: "showHidden", value: "true"))
        }
        return try await get("api/fs/directories", query: query, authenticated: true, as: DirectoriesResponse.self)
    }

    // MARK: - Files / changes

    public func changes(workspaceId: String? = nil, root: String? = nil) async throws -> ChangesResponse {
        var query: [URLQueryItem] = []
        if let workspaceId, !workspaceId.isEmpty {
            query.append(URLQueryItem(name: "workspaceId", value: workspaceId))
        }
        if let root, !root.isEmpty {
            query.append(URLQueryItem(name: "root", value: root))
        }
        return try await get("api/changes", query: query, authenticated: true, as: ChangesResponse.self)
    }

    public func changeDiff(
        workspaceId: String? = nil,
        root: String? = nil,
        path: String
    ) async throws -> DiffResponse {
        var query: [URLQueryItem] = [URLQueryItem(name: "path", value: path)]
        if let workspaceId, !workspaceId.isEmpty {
            query.append(URLQueryItem(name: "workspaceId", value: workspaceId))
        }
        if let root, !root.isEmpty {
            query.append(URLQueryItem(name: "root", value: root))
        }
        return try await get("api/changes/diff", query: query, authenticated: true, as: DiffResponse.self)
    }

    public func files(
        workspaceId: String? = nil,
        root: String? = nil,
        path: String? = nil,
        cursor: String? = nil,
        limit: Int? = nil,
        showHidden: Bool = false,
        showIgnored: Bool = false
    ) async throws -> FilesResponse {
        var query: [URLQueryItem] = []
        if let workspaceId, !workspaceId.isEmpty {
            query.append(URLQueryItem(name: "workspaceId", value: workspaceId))
        }
        if let root, !root.isEmpty {
            query.append(URLQueryItem(name: "root", value: root))
        }
        if let path, !path.isEmpty {
            query.append(URLQueryItem(name: "path", value: path))
        }
        if let cursor, !cursor.isEmpty {
            query.append(URLQueryItem(name: "cursor", value: cursor))
        }
        if let limit {
            query.append(URLQueryItem(name: "limit", value: String(limit)))
        }
        if showHidden {
            query.append(URLQueryItem(name: "showHidden", value: "true"))
        }
        if showIgnored {
            query.append(URLQueryItem(name: "showIgnored", value: "true"))
        }
        return try await get("api/files", query: query, authenticated: true, as: FilesResponse.self)
    }

    public func fileContent(
        workspaceId: String? = nil,
        root: String? = nil,
        path: String
    ) async throws -> FileContentDto {
        var query: [URLQueryItem] = [URLQueryItem(name: "path", value: path)]
        if let workspaceId, !workspaceId.isEmpty {
            query.append(URLQueryItem(name: "workspaceId", value: workspaceId))
        }
        if let root, !root.isEmpty {
            query.append(URLQueryItem(name: "root", value: root))
        }
        return try await get("api/files/content", query: query, authenticated: true, as: FileContentDto.self)
    }

    /// Raw bytes for media preview. Auth stays in the header; the token never enters a URL.
    public func fileRaw(
        workspaceId: String? = nil,
        root: String? = nil,
        path: String
    ) async throws -> Data {
        var query: [URLQueryItem] = [URLQueryItem(name: "path", value: path)]
        if let workspaceId, !workspaceId.isEmpty {
            query.append(URLQueryItem(name: "workspaceId", value: workspaceId))
        }
        if let root, !root.isEmpty {
            query.append(URLQueryItem(name: "root", value: root))
        }
        let request = try makeRequest(
            method: "GET",
            path: "api/files/raw",
            query: query,
            body: nil,
            authenticated: true
        )
        let (data, _) = try await http.send(request)
        return data
    }

    public func agents() async throws -> AgentsResponse {
        try await get("api/agents", authenticated: true, as: AgentsResponse.self)
    }

    public func models(agentId: String) async throws -> AgentModelsResponse {
        try await get("api/agents/\(agentId)/models", authenticated: true, as: AgentModelsResponse.self)
    }

    /// 订阅额度（只有订阅套餐的 runtime 有数值，其余答 `supported=false`）。
    public func quota(agentId: String, refresh: Bool = false) async throws -> RuntimeQuotaResponse {
        let suffix = refresh ? "?refresh=1" : ""
        return try await get("api/agents/\(agentId)/quota\(suffix)", authenticated: true, as: RuntimeQuotaResponse.self)
    }

    // MARK: - 会话里的 agent（可复用的助手定义）
    //
    // 与上面的 `agents()`（runtime 插件清单）不同：这里是「房间里干活的那个助手」。
    // 端点挂在 `/api/agent-profiles`，老 daemon 上会 404 —— 调用方据此把入口藏起来，
    // 而不是当成错误弹给用户。

    public func workspaceAgents(
        workspaceId: String,
        includeDisabled: Bool = false
    ) async throws -> AgentProfilesResponse {
        try await get(
            "api/workspaces/\(workspaceId)/agents",
            query: includeDisabled ? [URLQueryItem(name: "includeDisabled", value: "1")] : [],
            authenticated: true,
            as: AgentProfilesResponse.self
        )
    }

    public func createAgentProfile(
        workspaceId: String,
        body: AgentProfileRequest
    ) async throws -> AgentProfileDetailResponse {
        try await request(
            "POST",
            path: "api/workspaces/\(workspaceId)/agents",
            body: try JSONEncoder().encode(body),
            authenticated: true,
            as: AgentProfileDetailResponse.self
        )
    }

    public func agentProfile(id: String) async throws -> AgentProfileDetailResponse {
        try await get("api/agent-profiles/\(id)", authenticated: true, as: AgentProfileDetailResponse.self)
    }

    public func updateAgentProfile(
        id: String,
        body: AgentProfileRequest
    ) async throws -> AgentProfileDetailResponse {
        try await request(
            "PATCH",
            path: "api/agent-profiles/\(id)",
            body: try JSONEncoder().encode(body),
            authenticated: true,
            as: AgentProfileDetailResponse.self
        )
    }

    public func deleteAgentProfile(id: String) async throws {
        _ = try await http.send(
            try makeRequest(
                method: "DELETE",
                path: "api/agent-profiles/\(id)",
                query: [],
                body: nil,
                authenticated: true
            )
        )
    }

    // MARK: - 快捷输入（按会话或按 Bot）

    public func quickPrompts(scopeType: String, scopeId: String) async throws -> QuickPromptsResponse {
        try await get(
            "api/quick-prompts",
            query: [
                URLQueryItem(name: "scopeType", value: scopeType),
                URLQueryItem(name: "scopeId", value: scopeId),
            ],
            authenticated: true,
            as: QuickPromptsResponse.self
        )
    }

    public func createQuickPrompt(body: CreateQuickPromptRequest) async throws -> QuickPromptResponse {
        try await request(
            "POST",
            path: "api/quick-prompts",
            body: try encode(body),
            authenticated: true,
            as: QuickPromptResponse.self
        )
    }

    public func updateQuickPrompt(id: String, body: UpdateQuickPromptRequest) async throws -> QuickPromptResponse {
        try await request(
            "PATCH",
            path: "api/quick-prompts/\(id)",
            body: try encode(body),
            authenticated: true,
            as: QuickPromptResponse.self
        )
    }

    public func deleteQuickPrompt(id: String) async throws {
        _ = try await http.send(
            try makeRequest(
                method: "DELETE",
                path: "api/quick-prompts/\(id)",
                query: [],
                body: nil,
                authenticated: true
            )
        )
    }

    // MARK: - MCP servers（用户自定义，stdio 或远程）

    public func mcpServers() async throws -> McpServersResponse {
        try await get("api/mcp-servers", authenticated: true, as: McpServersResponse.self)
    }

    public func mcpServer(id: String) async throws -> McpServerResponse {
        try await get("api/mcp-servers/\(id)", authenticated: true, as: McpServerResponse.self)
    }

    public func createMcpServer(body: McpServerRequest) async throws -> McpServerResponse {
        try await request(
            "POST",
            path: "api/mcp-servers",
            body: try JSONEncoder().encode(body),
            authenticated: true,
            as: McpServerResponse.self
        )
    }

    public func updateMcpServer(id: String, body: McpServerRequest) async throws -> McpServerResponse {
        try await request(
            "PATCH",
            path: "api/mcp-servers/\(id)",
            body: try JSONEncoder().encode(body),
            authenticated: true,
            as: McpServerResponse.self
        )
    }

    public func deleteMcpServer(id: String) async throws {
        _ = try await http.send(
            try makeRequest(
                method: "DELETE",
                path: "api/mcp-servers/\(id)",
                query: [],
                body: nil,
                authenticated: true
            )
        )
    }

    public func testMcpServer(id: String) async throws -> McpServerTestResponse {
        try await request(
            "POST",
            path: "api/mcp-servers/\(id)/test",
            body: nil,
            authenticated: true,
            as: McpServerTestResponse.self
        )
    }

    // MARK: - 技能（全局 + 按工作区）

    public func skills() async throws -> SkillsResponse {
        try await get("api/skills", authenticated: true, as: SkillsResponse.self)
    }

    public func skill(id: String) async throws -> SkillResponse {
        try await get("api/skills/\(id)", authenticated: true, as: SkillResponse.self)
    }

    public func upsertSkill(id: String, body: UpsertSkillRequest) async throws -> SkillResponse {
        try await request(
            "PUT",
            path: "api/skills/\(id)",
            body: try JSONEncoder().encode(body),
            authenticated: true,
            as: SkillResponse.self
        )
    }

    public func deleteSkill(id: String) async throws {
        _ = try await http.send(
            try makeRequest(
                method: "DELETE",
                path: "api/skills/\(id)",
                query: [],
                body: nil,
                authenticated: true
            )
        )
    }

    public func setSkillRuntimes(
        id: String,
        body: SkillRuntimesRequest
    ) async throws -> SkillRuntimesResponse {
        try await request(
            "PUT",
            path: "api/skills/\(id)/runtimes",
            body: try JSONEncoder().encode(body),
            authenticated: true,
            as: SkillRuntimesResponse.self
        )
    }

    public func workspaceSkills(workspaceId: String) async throws -> SkillsResponse {
        try await get(
            "api/workspaces/\(workspaceId)/skills",
            authenticated: true,
            as: SkillsResponse.self
        )
    }

    public func workspaceSkill(workspaceId: String, id: String) async throws -> SkillResponse {
        try await get(
            "api/workspaces/\(workspaceId)/skills/\(id)",
            authenticated: true,
            as: SkillResponse.self
        )
    }

    public func upsertWorkspaceSkill(
        workspaceId: String,
        id: String,
        body: UpsertSkillRequest
    ) async throws -> SkillResponse {
        try await request(
            "PUT",
            path: "api/workspaces/\(workspaceId)/skills/\(id)",
            body: try JSONEncoder().encode(body),
            authenticated: true,
            as: SkillResponse.self
        )
    }

    public func deleteWorkspaceSkill(workspaceId: String, id: String) async throws {
        _ = try await http.send(
            try makeRequest(
                method: "DELETE",
                path: "api/workspaces/\(workspaceId)/skills/\(id)",
                query: [],
                body: nil,
                authenticated: true
            )
        )
    }

    public func setWorkspaceSkillRuntimes(
        workspaceId: String,
        id: String,
        body: SkillRuntimesRequest
    ) async throws -> SkillRuntimesResponse {
        try await request(
            "PUT",
            path: "api/workspaces/\(workspaceId)/skills/\(id)/runtimes",
            body: try JSONEncoder().encode(body),
            authenticated: true,
            as: SkillRuntimesResponse.self
        )
    }

    // MARK: - runtime 目录里已有的技能 / zip 导入

    public func runtimeSkills() async throws -> RuntimeSkillsResponse {
        try await get("api/runtime-skills", authenticated: true, as: RuntimeSkillsResponse.self)
    }

    public func workspaceRuntimeSkills(workspaceId: String) async throws -> RuntimeSkillsResponse {
        try await get(
            "api/workspaces/\(workspaceId)/runtime-skills",
            authenticated: true,
            as: RuntimeSkillsResponse.self
        )
    }

    public func deleteRuntimeSkill(runtime: String, id: String) async throws -> OkResponse {
        try await request(
            "DELETE",
            path: "api/runtime-skills/\(runtime)/\(id)",
            authenticated: true,
            as: OkResponse.self
        )
    }

    public func deleteWorkspaceRuntimeSkill(
        workspaceId: String,
        runtime: String,
        id: String
    ) async throws -> OkResponse {
        try await request(
            "DELETE",
            path: "api/workspaces/\(workspaceId)/runtime-skills/\(runtime)/\(id)",
            authenticated: true,
            as: OkResponse.self
        )
    }

    public func importSkill(
        workspaceId: String?,
        data: Data,
        id: String?,
        overwrite: Bool
    ) async throws -> SkillResponse {
        var query: [URLQueryItem] = []
        if let id, !id.isEmpty { query.append(URLQueryItem(name: "id", value: id)) }
        if overwrite { query.append(URLQueryItem(name: "overwrite", value: "1")) }
        let path = workspaceId.map { "api/workspaces/\($0)/skills/import" } ?? "api/skills/import"
        return try await request(
            "POST",
            path: path,
            query: query,
            body: data,
            contentType: "application/zip",
            authenticated: true,
            as: SkillResponse.self
        )
    }

    public func sessionAgents(sessionId: String) async throws -> SessionAgentsResponse {
        try await get("api/sessions/\(sessionId)/agents", authenticated: true, as: SessionAgentsResponse.self)
    }

    public func addSessionAgent(sessionId: String, agentId: String) async throws {
        _ = try await http.send(
            try makeRequest(
                method: "POST",
                path: "api/sessions/\(sessionId)/agents",
                query: [],
                body: try JSONSerialization.data(withJSONObject: ["agentId": agentId]),
                authenticated: true
            )
        )
    }

    public func removeSessionAgent(sessionId: String, agentId: String) async throws {
        _ = try await http.send(
            try makeRequest(
                method: "DELETE",
                path: "api/sessions/\(sessionId)/agents/\(agentId)",
                query: [],
                body: nil,
                authenticated: true
            )
        )
    }

    /// 重置某个 agent 在本会话的对话。
    ///
    /// 只清 paboot 侧的 thread 绑定；runtime 自己存的记忆清不掉 —— 文案要说清。
    public func resetAgentContext(sessionId: String, agentId: String) async throws {
        _ = try await http.send(
            try makeRequest(
                method: "POST",
                path: "api/sessions/\(sessionId)/agents/\(agentId)/reset-context",
                query: [],
                body: nil,
                authenticated: true
            )
        )
    }

    // MARK: - LLM providers

    public func providers() async throws -> ProvidersResponse {
        try await get("api/providers", authenticated: true, as: ProvidersResponse.self)
    }

    public func createProvider(_ body: ProviderCreateRequest) async throws -> ProviderResponse {
        try await request(
            "POST",
            path: "api/providers",
            body: try encode(body),
            authenticated: true,
            as: ProviderResponse.self
        )
    }

    public func updateProvider(id: String, body: ProviderUpdateRequest) async throws -> ProviderResponse {
        try await request(
            "PATCH",
            path: "api/providers/\(id)",
            body: try encode(body),
            authenticated: true,
            as: ProviderResponse.self
        )
    }

    public func deleteProvider(id: String) async throws -> OkResponse {
        try await request(
            "DELETE",
            path: "api/providers/\(id)",
            authenticated: true,
            as: OkResponse.self
        )
    }

    public func testProvider(id: String) async throws -> ProviderTestResponse {
        try await request(
            "POST",
            path: "api/providers/\(id)/test",
            authenticated: true,
            as: ProviderTestResponse.self
        )
    }

    public func refreshProviderModels(id: String) async throws -> ProviderResponse {
        try await request(
            "POST",
            path: "api/providers/\(id)/models/refresh",
            authenticated: true,
            as: ProviderResponse.self
        )
    }

    // MARK: - Sessions

    public func sessions(workspaceId: String? = nil) async throws -> SessionsResponse {
        var query: [URLQueryItem] = []
        if let workspaceId {
            query.append(URLQueryItem(name: "workspaceId", value: workspaceId))
        }
        return try await get("api/sessions", query: query, authenticated: true, as: SessionsResponse.self)
    }

    public func session(id: String, limit: Int? = nil) async throws -> SessionDetailResponse {
        var query: [URLQueryItem] = []
        if let limit {
            query.append(URLQueryItem(name: "limit", value: String(limit)))
        }
        return try await get("api/sessions/\(id)", query: query, authenticated: true, as: SessionDetailResponse.self)
    }

    public func sessionMessages(
        id: String,
        beforeSeq: Int64? = nil,
        limit: Int? = nil
    ) async throws -> SessionMessagesPageResponse {
        var query: [URLQueryItem] = []
        if let beforeSeq {
            query.append(URLQueryItem(name: "beforeSeq", value: String(beforeSeq)))
        }
        if let limit {
            query.append(URLQueryItem(name: "limit", value: String(limit)))
        }
        return try await get(
            "api/sessions/\(id)/messages",
            query: query,
            authenticated: true,
            as: SessionMessagesPageResponse.self
        )
    }

    public func createSession(_ body: CreateSessionRequest) async throws -> CreateSessionResponse {
        try await request(
            "POST",
            path: "api/sessions",
            body: try encode(body),
            authenticated: true,
            as: CreateSessionResponse.self
        )
    }

    public func createTurn(sessionId: String, body: CreateTurnRequest) async throws -> TurnDispatchDto {
        try await request(
            "POST",
            path: "api/sessions/\(sessionId)/turns",
            body: try encode(body),
            authenticated: true,
            as: TurnDispatchDto.self
        )
    }

    public func cancelSession(id: String) async throws -> OkResponse {
        try await request(
            "POST",
            path: "api/sessions/\(id)/cancel",
            authenticated: true,
            as: OkResponse.self
        )
    }

    public func renameSession(id: String, title: String) async throws -> RenameResponse {
        try await request(
            "PATCH",
            path: "api/sessions/\(id)",
            body: try encode(RenameRequest(title: title)),
            authenticated: true,
            as: RenameResponse.self
        )
    }

    public func clearSessionHistory(id: String) async throws -> OkResponse {
        try await request("POST", path: "api/sessions/\(id)/clear-history", authenticated: true, as: OkResponse.self)
    }

    public func sessionOverview(id: String) async throws -> SessionOverviewResponse {
        try await request("GET", path: "api/sessions/\(id)/overview", authenticated: true, as: SessionOverviewResponse.self)
    }

    public func addSessionOverviewItem(id: String, content: String) async throws -> SessionOverviewItemMutationResponse {
        try await request(
            "POST",
            path: "api/sessions/\(id)/overview/items",
            body: try encode(CreateSessionOverviewItemRequest(content: content)),
            authenticated: true,
            as: SessionOverviewItemMutationResponse.self
        )
    }

    public func updateSessionOverviewItem(
        id: String,
        itemId: String,
        content: String
    ) async throws -> SessionOverviewItemMutationResponse {
        try await request(
            "PATCH",
            path: "api/sessions/\(id)/overview/items/\(itemId)",
            body: try encode(UpdateSessionOverviewItemRequest(content: content)),
            authenticated: true,
            as: SessionOverviewItemMutationResponse.self
        )
    }

    public func deleteSessionOverviewItem(id: String, itemId: String) async throws -> SessionOverviewDeleteResponse {
        try await request(
            "DELETE",
            path: "api/sessions/\(id)/overview/items/\(itemId)",
            authenticated: true,
            as: SessionOverviewDeleteResponse.self
        )
    }

    public func organizeSessionOverview(id: String) async throws -> OrganizeSessionOverviewResponse {
        try await request(
            "POST",
            path: "api/sessions/\(id)/overview/organize",
            authenticated: true,
            as: OrganizeSessionOverviewResponse.self
        )
    }

    public func deleteSession(id: String) async throws -> OkResponse {
        try await request("DELETE", path: "api/sessions/\(id)", authenticated: true, as: OkResponse.self)
    }

    public func updateSessionModel(id: String, body: UpdateSessionModelRequest) async throws -> SessionResponse {
        try await request(
            "PATCH",
            path: "api/sessions/\(id)/model",
            body: try encode(body),
            authenticated: true,
            as: SessionResponse.self
        )
    }

    public func sessionPermissions(id: String) async throws -> SessionPermissionsResponse {
        try await get(
            "api/sessions/\(id)/permissions",
            authenticated: true,
            as: SessionPermissionsResponse.self
        )
    }

    public func updateSessionPermissions(
        id: String,
        mode: String
    ) async throws -> UpdateSessionPermissionsResponse {
        try await request(
            "PATCH",
            path: "api/sessions/\(id)/permissions",
            body: try encode(UpdateSessionPermissionsRequest(mode: mode)),
            authenticated: true,
            as: UpdateSessionPermissionsResponse.self
        )
    }

    public func deletePermissionGrant(sessionId: String, toolName: String) async throws -> OkResponse {
        var allowed = CharacterSet.urlPathAllowed
        allowed.remove(charactersIn: "/")
        let encoded = toolName.addingPercentEncoding(withAllowedCharacters: allowed) ?? toolName
        return try await request(
            "DELETE",
            path: "api/sessions/\(sessionId)/permissions/grants/\(encoded)",
            authenticated: true,
            as: OkResponse.self
        )
    }

    public func deletePermissionGrants(sessionId: String) async throws -> OkResponse {
        try await request(
            "DELETE",
            path: "api/sessions/\(sessionId)/permissions/grants",
            authenticated: true,
            as: OkResponse.self
        )
    }

    // MARK: - Runs

    public func runs(workspaceId: String? = nil) async throws -> RunsResponse {
        var query: [URLQueryItem] = []
        if let workspaceId {
            query.append(URLQueryItem(name: "workspaceId", value: workspaceId))
        }
        return try await get("api/runs", query: query, authenticated: true, as: RunsResponse.self)
    }

    public func runEvents(id: String, after: Int64? = nil) async throws -> EventsResponse {
        var query: [URLQueryItem] = []
        if let after {
            query.append(URLQueryItem(name: "after", value: String(after)))
        }
        return try await get("api/runs/\(id)/events", query: query, authenticated: true, as: EventsResponse.self)
    }

    public func runEventsBatch(runIds: [String]) async throws -> BatchRunEventsResponse {
        try await request(
            "POST",
            path: "api/runs/events/batch",
            body: try encode(BatchRunEventsRequest(runIds: runIds)),
            authenticated: true,
            as: BatchRunEventsResponse.self
        )
    }

    public func cancelRun(id: String) async throws -> OkResponse {
        try await request("POST", path: "api/runs/\(id)/cancel", authenticated: true, as: OkResponse.self)
    }

    public func decidePermission(
        id: String,
        decision: String,
        reason: String? = nil,
        response: JSONValue? = nil
    ) async throws -> OkResponse {
        let body = PermissionDecisionRequest(decision: decision, reason: reason, response: response)
        return try await request(
            "POST",
            path: "api/permissions/\(id)/decision",
            body: try encode(body),
            authenticated: true,
            as: OkResponse.self
        )
    }

    // MARK: - Scheduled tasks

    public func scheduledTasks(workspaceId: String? = nil, sessionId: String? = nil) async throws
        -> ScheduledTasksResponse
    {
        var query: [URLQueryItem] = []
        if let workspaceId {
            query.append(URLQueryItem(name: "workspaceId", value: workspaceId))
        }
        if let sessionId {
            query.append(URLQueryItem(name: "sessionId", value: sessionId))
        }
        return try await get("api/scheduled-tasks", query: query, authenticated: true, as: ScheduledTasksResponse.self)
    }

    public func scheduledTask(id: String) async throws -> ScheduledTaskDetailResponse {
        try await get("api/scheduled-tasks/\(id)", authenticated: true, as: ScheduledTaskDetailResponse.self)
    }

    public func createScheduledTask(_ body: CreateScheduledTaskRequest) async throws -> ScheduledTaskResponse {
        try await request(
            "POST",
            path: "api/scheduled-tasks",
            body: try encode(body),
            authenticated: true,
            as: ScheduledTaskResponse.self
        )
    }

    public func updateScheduledTask(
        id: String,
        body: UpdateScheduledTaskRequest
    ) async throws -> ScheduledTaskResponse {
        try await request(
            "PATCH",
            path: "api/scheduled-tasks/\(id)",
            body: try encode(body),
            authenticated: true,
            as: ScheduledTaskResponse.self
        )
    }

    public func deleteScheduledTask(id: String) async throws -> DeletedScheduledTaskResponse {
        try await request(
            "DELETE",
            path: "api/scheduled-tasks/\(id)",
            authenticated: true,
            as: DeletedScheduledTaskResponse.self
        )
    }

    public func runScheduledTaskNow(id: String) async throws -> RunNowResponse {
        try await request(
            "POST",
            path: "api/scheduled-tasks/\(id)/run-now",
            authenticated: true,
            as: RunNowResponse.self
        )
    }

    /// Opens (or creates) the reusable AI authoring chat for this workspace and
    /// starts its first run. The caller switches to the returned session.
    public func startTaskConfigSession(
        workspaceId: String?,
        runtime: String? = nil
    ) async throws -> TaskConfigSessionResponse {
        struct Body: Encodable {
            let workspaceId: String?
            let runtime: String?
        }
        return try await request(
            "POST",
            path: "api/scheduled-tasks/config-session",
            body: try encode(Body(workspaceId: workspaceId, runtime: runtime)),
            authenticated: true,
            as: TaskConfigSessionResponse.self
        )
    }

    // MARK: - Global todos

    public func todos(status: String? = "all") async throws -> TodosResponse {
        var query: [URLQueryItem] = []
        if let status {
            query.append(URLQueryItem(name: "status", value: status))
        }
        return try await get("api/todos", query: query, authenticated: true, as: TodosResponse.self)
    }

    public func todoTags() async throws -> TodoTagsResponse {
        try await get("api/todos/tags", authenticated: true, as: TodoTagsResponse.self)
    }

    public func createTodo(_ body: CreateTodoRequest) async throws -> TodoResponse {
        try await request(
            "POST",
            path: "api/todos",
            body: try encode(body),
            authenticated: true,
            as: TodoResponse.self
        )
    }

    public func updateTodo(id: String, body: UpdateTodoRequest) async throws -> TodoResponse {
        try await request(
            "PATCH",
            path: "api/todos/\(id)",
            body: try encode(body),
            authenticated: true,
            as: TodoResponse.self
        )
    }

    public func deleteTodo(id: String) async throws -> OkResponse {
        try await request("DELETE", path: "api/todos/\(id)", authenticated: true, as: OkResponse.self)
    }

    public func addTodoSubtask(id: String, title: String) async throws -> TodoResponse {
        try await request(
            "POST",
            path: "api/todos/\(id)/subtasks",
            body: try encode(TodoSubtaskBody(title: title)),
            authenticated: true,
            as: TodoResponse.self
        )
    }

    public func updateTodoSubtask(id: String, subtaskId: String, done: Bool) async throws -> TodoResponse {
        try await request(
            "PATCH",
            path: "api/todos/\(id)/subtasks/\(subtaskId)",
            body: try encode(TodoSubtaskBody(done: done)),
            authenticated: true,
            as: TodoResponse.self
        )
    }

    public func deleteTodoSubtask(id: String, subtaskId: String) async throws -> TodoResponse {
        try await request(
            "DELETE",
            path: "api/todos/\(id)/subtasks/\(subtaskId)",
            authenticated: true,
            as: TodoResponse.self
        )
    }

    // MARK: - Plumbing

    private func get<T: Decodable>(
        _ path: String,
        query: [URLQueryItem] = [],
        authenticated: Bool,
        as type: T.Type
    ) async throws -> T {
        try await request(
            "GET",
            path: path,
            query: query,
            body: nil,
            authenticated: authenticated,
            as: type
        )
    }

    private func request<T: Decodable>(
        _ method: String,
        path: String,
        query: [URLQueryItem] = [],
        body: Data? = nil,
        contentType: String? = nil,
        authenticated: Bool,
        as type: T.Type
    ) async throws -> T {
        let request = try makeRequest(
            method: method,
            path: path,
            query: query,
            body: body,
            authenticated: authenticated,
            contentType: contentType
        )
        return try await http.send(request, as: type)
    }

    public func uploadAttachment(_ data: Data, contentType: String) async throws -> AttachmentDto {
        let request = try makeRequest(
            method: "POST",
            path: "api/attachments",
            query: [],
            body: data,
            authenticated: true,
            contentType: contentType
        )
        let (body, _) = try await http.send(request)
        do {
            return try JSONDecoder().decode(AttachmentDto.self, from: body)
        } catch {
            throw PabootError.decoding(String(describing: error))
        }
    }

    public func attachment(id: String) async throws -> Data {
        let request = try makeRequest(
            method: "GET",
            path: "api/attachments/\(id)",
            query: [],
            body: nil,
            authenticated: true
        )
        let (data, _) = try await http.send(request)
        return data
    }

    private func makeRequest(
        method: String,
        path: String,
        query: [URLQueryItem],
        body: Data?,
        authenticated: Bool,
        contentType: String? = nil
    ) throws -> URLRequest {
        guard var components = URLComponents(
            url: location.baseURL.appendingPathComponent(path),
            resolvingAgainstBaseURL: false
        ) else {
            throw PabootError.invalidURL
        }
        if !query.isEmpty {
            components.queryItems = query
        }
        guard let url = components.url else {
            throw PabootError.invalidURL
        }

        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            request.httpBody = body
            request.setValue(contentType ?? "application/json", forHTTPHeaderField: "Content-Type")
        }
        if authenticated {
            request.setValue("Bearer \(location.token)", forHTTPHeaderField: "Authorization")
        }
        return request
    }

    private func encode<T: Encodable>(_ value: T) throws -> Data {
        do {
            return try JSONEncoder().encode(value)
        } catch {
            throw PabootError.decoding(String(describing: error))
        }
    }
}
#endif
