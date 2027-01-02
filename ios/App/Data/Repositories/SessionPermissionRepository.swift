import Foundation
import PabootClient
import PabootProtocol

/// Session-level permission mode and "allow all" grants.
final class SessionPermissionRepository {
    private let executor: DaemonRequestExecutor

    init(session: DaemonSession = .shared) {
        self.executor = DaemonRequestExecutor(session: session, apiErrorMessage: Self.friendlyMessage)
    }

    func permissions(sessionId: String) async throws -> SessionPermissionsResponse {
        try await executor.run { try await $0.api.sessionPermissions(id: sessionId) }
    }

    func updateMode(sessionId: String, mode: String) async throws {
        try await executor.run { _ = try await $0.api.updateSessionPermissions(id: sessionId, mode: mode) }
    }

    func revokeGrant(sessionId: String, toolName: String) async throws {
        try await executor.run {
            _ = try await $0.api.deletePermissionGrant(sessionId: sessionId, toolName: toolName)
        }
    }

    func revokeAll(sessionId: String) async throws {
        try await executor.run { _ = try await $0.api.deletePermissionGrants(sessionId: sessionId) }
    }

    private static func friendlyMessage(apiError: ApiError?, status: Int) -> String? {
        if apiError?.code == "session_not_found" {
            return "会话不存在，可能已经被删除"
        }
        return nil
    }
}
