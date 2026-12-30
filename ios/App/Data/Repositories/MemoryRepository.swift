import Foundation
import PabootClient
import PabootProtocol

/// Memory v2: read L1 brief / L2 items / L3 episodes + edit / forget. Workspace switches stay on desktop.
final class MemoryRepository {
    private let session: DaemonSession

    init(session: DaemonSession = .shared) {
        self.session = session
    }

    func list(workspaceId: String) async throws -> [MemoryItemDto] {
        let client = try clientOrThrow()
        do {
            return try await client.api.memoryItems(scope: scope(workspaceId)).items
        } catch {
            throw map(error)
        }
    }

    func status(workspaceId: String) async throws -> MemoryStatusDto {
        let client = try clientOrThrow()
        do {
            return try await client.api.memoryStatus(scope: scope(workspaceId))
        } catch {
            throw map(error)
        }
    }

    func settings(workspaceId: String) async throws -> WorkspaceMemoryDto {
        let client = try clientOrThrow()
        do {
            return try await client.api.workspaceMemory(id: workspaceId)
        } catch {
            throw map(error)
        }
    }

    func brief(workspaceId: String, agentId: String? = nil) async throws -> MemoryBriefDto {
        let client = try clientOrThrow()
        do {
            return try await client.api.memoryBrief(scope: scope(workspaceId), agentId: agentId)
        } catch {
            throw map(error)
        }
    }

    func localBots(workspaceId: String) async throws -> [AgentProfileDto] {
        let client = try clientOrThrow()
        do {
            let response = try await client.api.workspaceAgents(
                workspaceId: workspaceId,
                includeDisabled: true
            )
            return response.agents.filter { $0.kind != "peer" }
        } catch {
            throw map(error)
        }
    }

    func episodes(workspaceId: String) async throws -> [MemoryEpisodeDto] {
        let client = try clientOrThrow()
        do {
            return try await client.api.memoryEpisodes(scope: scope(workspaceId)).episodes
        } catch {
            throw map(error)
        }
    }

    func update(
        workspaceId: String,
        id: String,
        content: String,
        keywords: [String]
    ) async throws -> MemoryItemDto {
        let client = try clientOrThrow()
        do {
            guard let item = try await client.api.updateMemoryItem(
                id: id,
                scope: scope(workspaceId),
                body: UpdateMemoryItemRequest(
                    content: content.trimmingCharacters(in: .whitespacesAndNewlines),
                    keywords: keywords
                )
            ).item else {
                throw WorkspaceRepositoryError.failed("daemon 未返回记忆")
            }
            return item
        } catch let error as WorkspaceRepositoryError {
            throw error
        } catch {
            throw map(error)
        }
    }

    func forget(workspaceId: String, id: String) async throws {
        let client = try clientOrThrow()
        do {
            _ = try await client.api.forgetMemoryItem(id: id, scope: scope(workspaceId))
        } catch {
            throw map(error)
        }
    }

    private func scope(_ workspaceId: String) -> String {
        "workspace:\(workspaceId)"
    }

    private func clientOrThrow() throws -> PabootClient {
        guard let client = session.client else {
            throw WorkspaceRepositoryError.notConnected
        }
        return client
    }

    private func map(_ error: Error) -> WorkspaceRepositoryError {
        guard let error = error as? PabootError else {
            return .failed(error.localizedDescription)
        }
        switch error {
        case .http(let status, _) where status == 401 || status == 403:
            return .unauthorized
        case .http(let status, let apiError):
            return .failed(apiError?.message ?? apiError?.error ?? "HTTP \(status)")
        case .transport, .invalidResponse, .invalidURL, .decoding, .cancelled:
            return .failed(error.localizedDescription)
        }
    }
}
