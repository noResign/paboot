import Foundation
import PabootProtocol

/// Data boundary for Memory v2 screens (L1 brief, L2 items, L3 episodes, edit & forget).
@MainActor
final class MemoryViewModel {
    let workspaceId: String
    let workspaceName: String
    let family: String

    private let repository: MemoryRepository

    init(
        workspaceId: String,
        workspaceName: String,
        family: String = "life",
        repository: MemoryRepository = MemoryRepository()
    ) {
        self.workspaceId = workspaceId
        self.workspaceName = workspaceName
        self.family = family
        self.repository = repository
    }

    func loadSettings() async -> WorkspaceMemoryDto? {
        try? await repository.settings(workspaceId: workspaceId)
    }

    func loadItems() async throws -> [MemoryItemDto] {
        try await repository.list(workspaceId: workspaceId)
    }

    func loadStatus() async throws -> MemoryStatusDto {
        try await repository.status(workspaceId: workspaceId)
    }

    func loadLocalBots() async -> [AgentProfileDto]? {
        try? await repository.localBots(workspaceId: workspaceId)
    }

    func loadBrief(agentId: String?) async -> MemoryBriefDto? {
        try? await repository.brief(workspaceId: workspaceId, agentId: agentId)
    }

    func loadEpisodes() async -> [MemoryEpisodeDto]? {
        try? await repository.episodes(workspaceId: workspaceId)
    }

    func updateItem(id: String, content: String, keywords: [String]) async throws -> MemoryItemDto {
        try await repository.update(
            workspaceId: workspaceId,
            id: id,
            content: content,
            keywords: keywords
        )
    }

    func forgetItem(id: String) async throws {
        try await repository.forget(workspaceId: workspaceId, id: id)
    }
}
