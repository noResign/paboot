import Foundation
import PabootClient
import PabootProtocol

/// 会话或 Bot 绑定的快捷输入短语仓库。
final class QuickPromptRepository {
    private let session: DaemonSession

    init(session: DaemonSession = .shared) {
        self.session = session
    }

    private func api() throws -> PabootAPI {
        guard let client = session.client else {
            throw ChatRepositoryError.notConnected
        }
        return client.api
    }

    func list(scopeType: String, scopeId: String) async throws -> [QuickPromptDto] {
        try await api().quickPrompts(scopeType: scopeType, scopeId: scopeId).prompts
    }

    func create(scopeType: String, scopeId: String, label: String, content: String) async throws -> QuickPromptDto {
        try await api().createQuickPrompt(
            body: CreateQuickPromptRequest(
                scopeType: scopeType,
                scopeId: scopeId,
                label: label,
                content: content
            )
        ).prompt
    }

    func update(id: String, label: String? = nil, content: String? = nil, sortOrder: Int? = nil) async throws -> QuickPromptDto {
        try await api().updateQuickPrompt(
            id: id,
            body: UpdateQuickPromptRequest(label: label, content: content, sortOrder: sortOrder)
        ).prompt
    }

    func delete(id: String) async throws {
        try await api().deleteQuickPrompt(id: id)
    }
}
