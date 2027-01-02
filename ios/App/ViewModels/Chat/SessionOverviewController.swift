import Combine
import Foundation
import PabootProtocol

/// Owns the session overview sheet items, CRUD mutations, and one-click AI organize action.
@MainActor
final class SessionOverviewController {
    struct State: Equatable {
        var items: [SessionOverviewItemDto] = []
        var loading = false
        var saving = false
        var organizing = false
        var error: String?
    }

    @Published private(set) var state = State()

    private let repository: any ChatRepositoryProtocol

    init(repository: any ChatRepositoryProtocol) {
        self.repository = repository
    }

    func applyRemoteItems(_ items: [SessionOverviewItemDto]) {
        state.items = items
    }

    func load(sessionId: String?, currentSessionId: @escaping () -> String?, silent: Bool = false) {
        guard let sid = sessionId else { return }
        if !silent { state.loading = true }
        Task { [weak self] in
            guard let self else { return }
            defer {
                if !silent { self.state.loading = false }
            }
            do {
                let response = try await self.repository.sessionOverview(sessionId: sid)
                if currentSessionId() == sid {
                    self.state.items = response.items
                    self.state.error = nil
                }
            } catch {
                if currentSessionId() == sid && !silent {
                    self.state.error = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
                }
            }
        }
    }

    func add(sessionId: String?, currentSessionId: @escaping () -> String?, content: String) {
        guard let sid = sessionId else { return }
        let trimmed = content.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !state.saving else { return }
        state.saving = true
        state.error = nil
        Task { [weak self] in
            guard let self else { return }
            defer { self.state.saving = false }
            do {
                let response = try await self.repository.addSessionOverviewItem(sessionId: sid, content: trimmed)
                if currentSessionId() == sid {
                    self.state.items = response.items
                }
            } catch {
                self.state.error = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            }
        }
    }

    func update(
        sessionId: String?,
        currentSessionId: @escaping () -> String?,
        id itemId: String,
        content: String
    ) {
        guard let sid = sessionId else { return }
        let trimmed = content.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !state.saving else { return }
        state.saving = true
        state.error = nil
        Task { [weak self] in
            guard let self else { return }
            defer { self.state.saving = false }
            do {
                let response = try await self.repository.updateSessionOverviewItem(
                    sessionId: sid,
                    itemId: itemId,
                    content: trimmed
                )
                if currentSessionId() == sid {
                    self.state.items = response.items
                }
            } catch {
                self.state.error = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            }
        }
    }

    func delete(sessionId: String?, currentSessionId: @escaping () -> String?, id itemId: String) {
        guard let sid = sessionId, !state.saving else { return }
        state.saving = true
        state.error = nil
        Task { [weak self] in
            guard let self else { return }
            defer { self.state.saving = false }
            do {
                let response = try await self.repository.deleteSessionOverviewItem(sessionId: sid, itemId: itemId)
                if currentSessionId() == sid {
                    self.state.items = response.items
                }
            } catch {
                self.state.error = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            }
        }
    }

    func organize(
        sessionId: String?,
        isStreaming: Bool,
        onEnsureStream: @escaping (String) -> Void,
        onDispatched: (() -> Void)? = nil
    ) {
        guard let sid = sessionId, !state.organizing, !isStreaming else { return }
        state.organizing = true
        state.error = nil
        Task { [weak self] in
            guard let self else { return }
            defer { self.state.organizing = false }
            do {
                _ = try await self.repository.organizeSessionOverview(sessionId: sid)
                onEnsureStream(sid)
                onDispatched?()
            } catch {
                self.state.error = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            }
        }
    }

    func clearError() {
        state.error = nil
    }
}
