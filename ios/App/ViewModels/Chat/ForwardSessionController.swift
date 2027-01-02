import Combine
import Foundation
import PabootProtocol

/// Owns target-session loading and forwarding a message conclusion to another session.
@MainActor
final class ForwardSessionController {
    struct State: Equatable {
        var targets: [SessionDto] = []
        var loading = false
        var submitting = false
        var error: String?
    }

    @Published private(set) var state = State()

    private let repository: any ChatRepositoryProtocol
    private let sessionRepository: SessionRepository

    init(
        repository: any ChatRepositoryProtocol,
        sessionRepository: SessionRepository
    ) {
        self.repository = repository
        self.sessionRepository = sessionRepository
    }

    static func buildForwardedPrompt(note: String, conclusion: String) -> String {
        let trimmedNote = note.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedBody = conclusion.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmedNote.isEmpty { return trimmedBody }
        if trimmedBody.isEmpty { return trimmedNote }
        return "\(trimmedNote)\n\n\(trimmedBody)"
    }

    func loadTargets(workspaceId: String?, currentSessionId: String?) {
        state.error = nil
        state.loading = true
        Task { [weak self] in
            guard let self else { return }
            defer { self.state.loading = false }
            do {
                let sessions = try await self.sessionRepository.loadSessions(workspaceId: workspaceId)
                self.state.targets = sessions
                    .filter { $0.id != currentSessionId && $0.purpose != "task_config" }
                    .sorted { $0.lastActiveAt > $1.lastActiveAt }
            } catch {
                self.state.error = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            }
        }
    }

    func forwardToSession(target: SessionDto, note: String, conclusion: String) async -> Bool {
        let prompt = Self.buildForwardedPrompt(note: note, conclusion: conclusion)
        guard !prompt.isEmpty, !state.submitting else { return false }
        state.submitting = true
        state.error = nil
        defer { state.submitting = false }
        do {
            _ = try await repository.createTurn(
                sessionId: target.id,
                request: CreateTurnRequest(
                    prompt: prompt,
                    mentions: [],
                    parseMentions: false
                )
            )
            return true
        } catch {
            state.error = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            return false
        }
    }

    func clearError() {
        state.error = nil
    }
}
