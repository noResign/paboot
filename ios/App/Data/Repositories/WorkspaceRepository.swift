import Foundation
import PabootClient
import PabootProtocol

/// Workspace, config and directory-browsing calls for the settings screens.
final class WorkspaceRepository {
    private let executor: DaemonRequestExecutor

    init(session: DaemonSession = .shared) {
        self.executor = DaemonRequestExecutor(session: session, apiErrorMessage: Self.friendlyMessage)
    }

    func health() async throws -> HealthDto {
        try await executor.run { try await $0.api.health() }
    }

    func listWorkspaces() async throws -> [WorkspaceDto] {
        try await executor.run { try await $0.api.workspaces().workspaces }
    }

    func config() async throws -> ConfigResponse {
        try await executor.run { try await $0.api.config() }
    }

    func updateConfig(defaultPermissionMode: String) async throws -> ConfigUpdateResponse {
        try await executor.run {
            try await $0.api.updateConfig(
                UpdateConfigRequest(defaultPermissionMode: defaultPermissionMode)
            )
        }
    }

    func updateReplyStyle(_ replyStyle: ReplyStyleDto) async throws -> ConfigUpdateResponse {
        try await executor.run {
            try await $0.api.updateConfig(UpdateConfigRequest(replyStyle: replyStyle))
        }
    }

    func updateDefaultModel(_ modelId: String?) async throws -> ConfigUpdateResponse {
        try await executor.run {
            let trimmed = modelId?.trimmingCharacters(in: .whitespacesAndNewlines)
            let body = (trimmed == nil || trimmed?.isEmpty == true)
                ? UpdateConfigRequest(clearDefaultModel: true)
                : UpdateConfigRequest(defaultModel: trimmed)
            return try await $0.api.updateConfig(body)
        }
    }

    func updateMemoryModel(_ modelId: String?) async throws -> ConfigUpdateResponse {
        try await executor.run {
            let trimmed = modelId?.trimmingCharacters(in: .whitespacesAndNewlines)
            let body = (trimmed == nil || trimmed?.isEmpty == true)
                ? UpdateConfigRequest(clearMemoryModel: true)
                : UpdateConfigRequest(memoryModel: trimmed)
            return try await $0.api.updateConfig(body)
        }
    }

    func listSpaceTemplates() async throws -> [SpaceTemplateDto] {
        try await executor.run { try await $0.api.spaceTemplates().templates }
    }

    /// Creates a workspace. Returns the created workspace or an error message for the caller.
    func createWorkspace(
        path: String? = nil,
        name: String? = nil,
        managedCwd: Bool = false,
        templateKey: String? = nil
    ) async throws -> WorkspaceDto {
        try await executor.run {
            let response = try await $0.api.createWorkspace(
                CreateWorkspaceRequest(
                    name: name?.isEmpty == true ? nil : name,
                    path: managedCwd ? nil : path,
                    managedCwd: managedCwd ? true : nil,
                    templateKey: templateKey?.isEmpty == true ? nil : templateKey
                )
            )
            guard let workspace = response.workspace else {
                throw DaemonRepositoryError.failed("daemon 未返回工作区信息")
            }
            return workspace
        }
    }

    func instructions(workspaceId: String) async throws -> WorkspaceInstructionsDto {
        try await executor.run { try await $0.api.workspaceInstructions(id: workspaceId) }
    }

    func applyWorkspaceTemplate(id: String, templateKey: String?) async throws {
        try await executor.run { _ = try await $0.api.applyWorkspaceTemplate(id: id, templateKey: templateKey) }
    }

    func resetWorkspaceTemplate(id: String, docs: Bool = true, bots: Bool = true) async throws {
        try await executor.run { _ = try await $0.api.resetWorkspaceTemplate(id: id, docs: docs, bots: bots) }
    }

    func updateWorkspace(
        id: String,
        name: String? = nil,
        enabled: Bool? = nil
    ) async throws {
        try await executor.run {
            _ = try await $0.api.updateWorkspace(
                id: id,
                body: UpdateWorkspaceRequest(name: name, enabled: enabled)
            )
        }
    }

    func deleteWorkspace(id: String, cascade: Bool) async throws {
        try await executor.run { _ = try await $0.api.deleteWorkspace(id: id, cascade: cascade) }
    }

    func addDir(workspaceId: String, path: String) async throws {
        try await executor.run { _ = try await $0.api.addWorkspaceDir(id: workspaceId, path: path) }
    }

    func removeDir(workspaceId: String, path: String) async throws {
        try await executor.run { _ = try await $0.api.removeWorkspaceDir(id: workspaceId, path: path) }
    }

    /// Returns the complete shortcut list after the change.
    func addShortcut(workspaceId: String, path: String) async throws -> [String] {
        try await executor.run { try await $0.api.addWorkspaceShortcut(id: workspaceId, path: path).shortcutDirs }
    }

    /// Returns the complete shortcut list after the change.
    func removeShortcut(workspaceId: String, path: String) async throws -> [String] {
        try await executor.run { try await $0.api.removeWorkspaceShortcut(id: workspaceId, path: path).shortcutDirs }
    }

    func directories(path: String?, showHidden: Bool) async throws -> DirectoriesResponse {
        try await executor.run { try await $0.api.directories(path: path, showHidden: showHidden) }
    }

    private static func friendlyMessage(apiError: ApiError?, status: Int) -> String? {
        switch apiError?.code {
        case "workspace_exists":
            return "该目录已经是工作区"
        case "workspace_not_found":
            return "工作区不存在，可能已经被删除"
        case "workspace_is_default":
            return "最后一个工作区不能删除，请先添加另一个工作区"
        case "workspace_is_builtin":
            return "这是内置的默认工作区，不能删除或停用"
        case "workspace_not_empty":
            return "工作区里还有会话，需要选择同时删除会话"
        case "workspace_disabled":
            return "该工作区已停用"
        case "directory_not_found", "invalid_directory":
            return "目录不存在或不可访问"
        case "primary_dir":
            return "主目录不能同时作为附加目录"
        case "dir_exists":
            return "该目录已经在附加目录里"
        case "shortcut_exists":
            return "该目录已经在标签栏上"
        case "invalid_default_model":
            return "默认模型不可用，请确认该 Provider 已配置 Key 且模型已启用"
        case "invalid_memory_model":
            return "记忆模型不可用，请确认该 Provider 已配置 Key 且模型已启用"
        case "bad_request":
            return apiError?.message ?? apiError?.error ?? "请求参数不正确"
        default:
            return nil
        }
    }
}
