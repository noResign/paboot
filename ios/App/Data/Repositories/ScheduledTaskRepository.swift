import Foundation
import PabootClient
import PabootProtocol

/// Reads and mutates scheduled tasks through the active daemon connection.
final class ScheduledTaskRepository {
    private let executor: DaemonRequestExecutor

    init(session: DaemonSession = .shared) {
        self.executor = DaemonRequestExecutor(session: session)
    }

    func list(workspaceId: String?, sessionId: String? = nil) async throws -> [ScheduledTaskDto] {
        try await executor.run {
            try await $0.api.scheduledTasks(workspaceId: workspaceId, sessionId: sessionId).tasks
        }
    }

    func detail(id: String) async throws -> ScheduledTaskDetailResponse {
        try await executor.run { try await $0.api.scheduledTask(id: id) }
    }

    func startConfigSession(workspaceId: String?) async throws -> TaskConfigSessionResponse {
        try await executor.run { try await $0.api.startTaskConfigSession(workspaceId: workspaceId) }
    }

    func update(id: String, body: UpdateScheduledTaskRequest) async throws -> ScheduledTaskDto {
        try await executor.run { try await $0.api.updateScheduledTask(id: id, body: body).task }
    }

    func setEnabled(id: String, enabled: Bool) async throws {
        try await executor.run {
            _ = try await $0.api.updateScheduledTask(
                id: id,
                body: UpdateScheduledTaskRequest(enabled: enabled)
            )
        }
    }

    func runNow(id: String) async throws {
        try await executor.run { _ = try await $0.api.runScheduledTaskNow(id: id) }
    }

    func delete(id: String) async throws {
        try await executor.run { _ = try await $0.api.deleteScheduledTask(id: id) }
    }
}
