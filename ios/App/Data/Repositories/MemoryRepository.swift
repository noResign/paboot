import Foundation
import PabootClient
import PabootProtocol

/// Memory v2: read L1 brief / L2 items / L3 episodes + edit / forget. Workspace switches stay on desktop.
final class MemoryRepository {
    private let executor: DaemonRequestExecutor

    init(session: DaemonSession = .shared) {
        self.executor = DaemonRequestExecutor(session: session)
    }

    func list(workspaceId: String) async throws -> [MemoryItemDto] {
        try await executor.run { try await $0.api.memoryItems(scope: scope(workspaceId)).items }
    }

    func status(workspaceId: String) async throws -> MemoryStatusDto {
        try await executor.run { try await $0.api.memoryStatus(scope: scope(workspaceId)) }
    }

    func settings(workspaceId: String) async throws -> WorkspaceMemoryDto {
        try await executor.run { try await $0.api.workspaceMemory(id: workspaceId) }
    }

    func brief(workspaceId: String, agentId: String? = nil) async throws -> MemoryBriefDto {
        try await executor.run { try await $0.api.memoryBrief(scope: scope(workspaceId), agentId: agentId) }
    }

    func localBots(workspaceId: String) async throws -> [AgentProfileDto] {
        try await executor.run {
            let response = try await $0.api.workspaceAgents(
                workspaceId: workspaceId,
                includeDisabled: true
            )
            return response.agents.filter { $0.kind != "peer" }
        }
    }

    func episodes(workspaceId: String) async throws -> [MemoryEpisodeDto] {
        try await executor.run { try await $0.api.memoryEpisodes(scope: scope(workspaceId)).episodes }
    }

    func update(
        workspaceId: String,
        id: String,
        content: String,
        keywords: [String]
    ) async throws -> MemoryItemDto {
        try await executor.run {
            guard let item = try await $0.api.updateMemoryItem(
                id: id,
                scope: scope(workspaceId),
                body: UpdateMemoryItemRequest(
                    content: content.trimmingCharacters(in: .whitespacesAndNewlines),
                    keywords: keywords
                )
            ).item else {
                throw DaemonRepositoryError.failed("daemon 未返回记忆")
            }
            return item
        }
    }

    func forget(workspaceId: String, id: String) async throws {
        try await executor.run { _ = try await $0.api.forgetMemoryItem(id: id, scope: scope(workspaceId)) }
    }

    private func scope(_ workspaceId: String) -> String {
        "workspace:\(workspaceId)"
    }
}
