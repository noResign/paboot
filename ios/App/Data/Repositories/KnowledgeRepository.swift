import Foundation
import PabootClient
import PabootProtocol

/// K0 knowledge: auto-collected; mobile only toggles the verification marker.
final class KnowledgeRepository {
    private let executor: DaemonRequestExecutor

    init(session: DaemonSession = .shared) {
        self.executor = DaemonRequestExecutor(session: session)
    }

    func list(
        workspaceId: String,
        status: String? = nil,
        verified: Bool? = nil,
        query: String? = nil
    ) async throws -> [KnowledgeDocDto] {
        try await executor.run {
            try await $0.api.knowledge(
                workspaceId: workspaceId,
                status: status,
                verified: verified,
                query: query
            ).documents
        }
    }

    func detail(workspaceId: String, id: String) async throws -> KnowledgeDocDetailDto {
        try await executor.run {
            guard let document = try await $0.api.knowledgeDoc(workspaceId: workspaceId, id: id).document else {
                throw DaemonRepositoryError.failed("daemon 未返回文档")
            }
            return document
        }
    }

    func setVerified(workspaceId: String, id: String, verified: Bool) async throws -> KnowledgeDocDto {
        try await executor.run {
            guard let document = try await $0.api.verifyKnowledge(
                workspaceId: workspaceId,
                id: id,
                verified: verified
            ).document else {
                throw DaemonRepositoryError.failed("daemon 未返回文档")
            }
            return document
        }
    }
}
