import Combine
import Foundation
import PabootClient
import PabootProtocol

/// Owns quick prompts scoped to either the current 1:1 Bot or the current session.
@MainActor
final class QuickPromptController {
    struct State: Equatable {
        var prompts: [QuickPromptDto] = []
        var supported = true
        var saving = false
        var error: String?
    }

    @Published private(set) var state = State()

    private let repository: QuickPromptRepository

    init(repository: QuickPromptRepository) {
        self.repository = repository
    }

    static func scopeKey(sessionId: String?, directAgentId: String?) -> String? {
        if let directId = directAgentId, !directId.isEmpty {
            return "agent:\(directId)"
        }
        if let sid = sessionId, !sid.isEmpty {
            return "session:\(sid)"
        }
        return nil
    }

    private static func scope(sessionId: String?, directAgentId: String?) -> (type: String, id: String)? {
        if let directId = directAgentId, !directId.isEmpty {
            return ("agent", directId)
        }
        if let sid = sessionId, !sid.isEmpty {
            return ("session", sid)
        }
        return nil
    }

    func load(sessionId: String?, directAgentId: String?) {
        guard let scope = Self.scope(sessionId: sessionId, directAgentId: directAgentId) else { return }
        Task { [weak self] in
            guard let self else { return }
            do {
                let prompts = try await self.repository.list(scopeType: scope.type, scopeId: scope.id)
                self.state.supported = true
                self.state.prompts = prompts
                self.state.error = nil
            } catch let error as PabootError {
                if case .http(let status, _) = error, status == 404 {
                    self.state.supported = false
                    self.state.prompts = []
                } else {
                    self.state.error = error.localizedDescription
                }
            } catch {
                self.state.error = error.localizedDescription
            }
        }
    }

    func create(
        label: String,
        content: String,
        sessionId: String?,
        directAgentId: String?
    ) async -> Bool {
        guard let scope = Self.scope(sessionId: sessionId, directAgentId: directAgentId) else { return false }
        let trimmed = content.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !state.saving else { return false }
        state.saving = true
        state.error = nil
        defer { state.saving = false }
        do {
            let created = try await repository.create(
                scopeType: scope.type,
                scopeId: scope.id,
                label: label.trimmingCharacters(in: .whitespacesAndNewlines),
                content: trimmed
            )
            state.prompts.append(created)
            return true
        } catch {
            state.error = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            return false
        }
    }

    func update(id: String, label: String, content: String) async -> Bool {
        let trimmed = content.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !state.saving else { return false }
        state.saving = true
        state.error = nil
        defer { state.saving = false }
        do {
            let updated = try await repository.update(
                id: id,
                label: label.trimmingCharacters(in: .whitespacesAndNewlines),
                content: trimmed
            )
            state.prompts = state.prompts.map { $0.id == id ? updated : $0 }
            return true
        } catch {
            state.error = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            return false
        }
    }

    func delete(id: String) async {
        guard !state.saving else { return }
        state.saving = true
        state.error = nil
        defer { state.saving = false }
        do {
            try await repository.delete(id: id)
            state.prompts.removeAll { $0.id == id }
        } catch {
            state.error = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
        }
    }

    func clearError() {
        state.error = nil
    }
}
