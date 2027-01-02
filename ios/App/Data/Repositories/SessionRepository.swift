import Foundation
import PabootClient
import PabootProtocol

struct WorkspaceSnapshot {
    let workspaces: [WorkspaceDto]
    let defaultWorkspaceId: String?
}

/// Reads the session list for the active daemon and performs list mutations.
final class SessionRepository {
    private let executor: DaemonRequestExecutor

    init(session: DaemonSession = .shared) {
        self.executor = DaemonRequestExecutor(session: session)
    }

    func loadWorkspaces() async throws -> WorkspaceSnapshot {
        try await executor.run { client in
            async let workspacesRequest = client.api.workspaces()
            async let configRequest = client.api.config()
            let workspaces = try await workspacesRequest
            let config = try await configRequest
            return WorkspaceSnapshot(
                workspaces: workspaces.workspaces,
                defaultWorkspaceId: config.defaultWorkspaceId
            )
        }
    }

    func loadSessions(workspaceId: String?) async throws -> [SessionDto] {
        try await executor.run { try await $0.api.sessions(workspaceId: workspaceId).sessions }
    }

    /// 打开或创建某个 Bot 在当前工作区的 1:1 常驻会话；daemon 保证唯一并复用已有记录。
    func openOrCreateDirectSession(workspaceId: String, directAgentId: String) async throws -> SessionDto {
        try await executor.run {
            try await $0.api.createSession(
                CreateSessionRequest(workspaceId: workspaceId, agentId: directAgentId)
            ).session
        }
    }

    func rename(id: String, title: String) async throws {
        try await executor.run { _ = try await $0.api.renameSession(id: id, title: title) }
    }

    /// 清空 1:1 会话聊天记录。返回 `true` 表示已原地清空；返回 `false` 表示兼容旧版 daemon 回退为删除会话。
    func clearHistory(id: String) async throws -> Bool {
        try await executor.run { client in
            do {
                _ = try await client.api.clearSessionHistory(id: id)
                return true
            } catch let error as PabootError {
                if case .http(let status, _) = error, status == 404 {
                    _ = try await client.api.deleteSession(id: id)
                    return false
                }
                if case .http(let status, let apiError) = error,
                   status == 409 || apiError?.code == "run_in_progress" {
                    throw DaemonRepositoryError.failed("该 Bot 正在回答中，请先停止后再清空聊天记录")
                }
                throw error
            }
        }
    }

    func delete(id: String) async throws {
        try await executor.run { _ = try await $0.api.deleteSession(id: id) }
    }
}
