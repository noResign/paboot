import Foundation
import PabootProtocol

/// Data boundary for the K0 knowledge list screen (read-only on mobile).
@MainActor
final class KnowledgeListViewModel {
    let workspaceId: String
    let workspaceName: String

    private let repository: KnowledgeRepository
    private let workspaceRepository: WorkspaceRepository

    init(
        workspaceId: String,
        workspaceName: String,
        repository: KnowledgeRepository = KnowledgeRepository(),
        workspaceRepository: WorkspaceRepository = WorkspaceRepository()
    ) {
        self.workspaceId = workspaceId
        self.workspaceName = workspaceName
        self.repository = repository
        self.workspaceRepository = workspaceRepository
    }

    func load(query: String) async throws -> (documents: [KnowledgeDocDto], instructions: WorkspaceInstructionsDto?) {
        async let docsTask = repository.list(
            workspaceId: workspaceId,
            status: nil,
            verified: nil,
            query: query.isEmpty ? nil : query
        )
        async let instructionsTask: WorkspaceInstructionsDto? = try? await workspaceRepository.instructions(
            workspaceId: workspaceId
        )
        let docs = try await docsTask
        let instructions = await instructionsTask
        return (docs, instructions)
    }

    func makeDetailViewModel(documentId: String) -> KnowledgeDetailViewModel {
        KnowledgeDetailViewModel(
            workspaceId: workspaceId,
            documentId: documentId,
            repository: repository
        )
    }
}

/// Data boundary for reading a single knowledge document.
@MainActor
final class KnowledgeDetailViewModel {
    let preloaded: (title: String, path: String, body: String)?

    private let workspaceId: String?
    private let documentId: String?
    private let repository: KnowledgeRepository

    init(
        workspaceId: String,
        documentId: String,
        repository: KnowledgeRepository = KnowledgeRepository()
    ) {
        self.workspaceId = workspaceId
        self.documentId = documentId
        self.preloaded = nil
        self.repository = repository
    }

    init(title: String, path: String, body: String) {
        self.workspaceId = nil
        self.documentId = nil
        self.preloaded = (title: title, path: path, body: body)
        self.repository = KnowledgeRepository()
    }

    func loadDetail() async throws -> KnowledgeDocDetailDto? {
        guard let workspaceId, let documentId else { return nil }
        return try await repository.detail(workspaceId: workspaceId, id: documentId)
    }
}
