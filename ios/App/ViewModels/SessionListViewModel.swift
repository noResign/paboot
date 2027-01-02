import Combine
import Foundation
import PabootProtocol

/// Drives the session list: one selected workspace, sessions grouped by cwd.
@MainActor
final class SessionListViewModel {
    struct State {
        var workspaces: [WorkspaceDto] = []
        var selectedWorkspaceID: String?
        var selectedWorkspacePath: String?
        var bots: [AgentProfileDto] = []
        var directSessionsByAgent: [String: SessionDto] = [:]
        var openingBotId: String?
        var sectionPrefs = SessionSectionPrefs()
        var model = SessionListModel()
        var isLoading = true
        var loadError: String?
        var requiresReconnect = false
        var actionError: String?
    }

    @Published private(set) var state = State()

    private let repository: SessionRepository
    private let agentRepository: any AgentRepositoryProtocol
    private var loadGeneration = 0
    private var rawSessions: [SessionDto] = []
    private var currentWorkspace: WorkspaceDto?

    init(
        repository: SessionRepository = SessionRepository(),
        agentRepository: any AgentRepositoryProtocol = AgentRepository()
    ) {
        self.repository = repository
        self.agentRepository = agentRepository
    }

    func load(showLoading: Bool) async {
        loadGeneration += 1
        let generation = loadGeneration

        if showLoading {
            state.isLoading = true
        }

        defer {
            if generation == loadGeneration {
                state.isLoading = false
            }
        }

        do {
            let snapshot = try await repository.loadWorkspaces()
            guard generation == loadGeneration else { return }

            let workspace = resolveWorkspace(from: snapshot)
            WorkspaceSelection.shared.select(id: workspace?.id, path: workspace?.path)
            state.workspaces = snapshot.workspaces
            state.selectedWorkspaceID = workspace?.id
            state.selectedWorkspacePath = workspace?.path

            async let sessionsTask = repository.loadSessions(workspaceId: workspace?.id)
            async let botsTask: [AgentProfileDto] = {
                guard let wsId = workspace?.id else { return [] }
                return ((try? await agentRepository.listByWorkspace(workspaceId: wsId)) ?? [])
                    .filter { !$0.isImplicit && $0.enabled }
            }()
            let (sessions, bots) = try await (sessionsTask, botsTask)
            guard generation == loadGeneration else { return }

            for session in sessions {
                if let runId = session.runningRunId {
                    RunNotifications.shared.watch(runId: runId, sessionId: session.id,
                                                  title: session.directAgentName ?? session.title ?? "会话")
                }
            }
            applySessions(sessions, bots: bots, workspace: workspace)
            state.loadError = nil
            state.requiresReconnect = false
        } catch {
            guard generation == loadGeneration else { return }
            handleLoadError(error)
        }
    }

    /// Switching is local state plus one sessions fetch; the workspace list itself is reused.
    func selectWorkspace(_ workspace: WorkspaceDto) async {
        guard workspace.enabled else { return }
        guard workspace.id != state.selectedWorkspaceID else { return }

        WorkspaceSelection.shared.select(id: workspace.id, path: workspace.path)
        state.selectedWorkspaceID = workspace.id
        state.selectedWorkspacePath = workspace.path
        state.model = SessionListModel()
        state.isLoading = true

        loadGeneration += 1
        let generation = loadGeneration
        defer {
            if generation == loadGeneration {
                state.isLoading = false
            }
        }

        do {
            async let sessionsTask = repository.loadSessions(workspaceId: workspace.id)
            async let botsTask: [AgentProfileDto] = ((try? await agentRepository.listByWorkspace(workspaceId: workspace.id)) ?? [])
                .filter { !$0.isImplicit && $0.enabled }
            let (sessions, bots) = try await (sessionsTask, botsTask)
            guard generation == loadGeneration else { return }

            for session in sessions {
                if let runId = session.runningRunId {
                    RunNotifications.shared.watch(runId: runId, sessionId: session.id,
                                                  title: session.directAgentName ?? session.title ?? "会话")
                }
            }
            applySessions(sessions, bots: bots, workspace: workspace)
            state.loadError = nil
            state.requiresReconnect = false
        } catch {
            guard generation == loadGeneration else { return }
            handleLoadError(error)
        }
    }

    func rename(id: String, title: String) async {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            state.actionError = "名称不能为空"
            return
        }

        do {
            try await repository.rename(id: id, title: trimmed)
            await load(showLoading: false)
        } catch {
            handleActionError(error)
        }
    }

    func delete(id: String) async {
        do {
            try await repository.delete(id: id)
            await load(showLoading: false)
        } catch {
            handleActionError(error)
        }
    }

    func openDirectBot(_ bot: AgentProfileDto) async -> SessionDto? {
        if let existing = state.directSessionsByAgent[bot.id] {
            return existing
        }
        guard let workspaceId = state.selectedWorkspaceID else {
            state.actionError = "请先选择一个工作区"
            return nil
        }
        guard state.openingBotId == nil else { return nil }
        state.openingBotId = bot.id
        defer { state.openingBotId = nil }
        do {
            let session = try await repository.openOrCreateDirectSession(
                workspaceId: workspaceId,
                directAgentId: bot.id
            )
            state.directSessionsByAgent[bot.id] = session
            return session
        } catch {
            handleActionError(error)
            return nil
        }
    }

    func toggleSection(_ keyPath: WritableKeyPath<SessionSectionPrefs, Bool>) {
        state.sectionPrefs[keyPath: keyPath].toggle()
        state.sectionPrefs.save(workspaceId: state.selectedWorkspaceID)
        applySessions(rawSessions, bots: state.bots, workspace: currentWorkspace)
    }

    func consumeActionError() {
        state.actionError = nil
    }

    private func applySessions(_ sessions: [SessionDto], bots: [AgentProfileDto], workspace: WorkspaceDto?) {
        rawSessions = sessions
        currentWorkspace = workspace
        let prefs = SessionSectionPrefs.load(workspaceId: workspace?.id)
        let enabledBotIds = Set(bots.map(\.id))
        var primaryByAgent: [String: SessionDto] = [:]
        for s in sessions.sorted(by: { $0.lastActiveAt > $1.lastActiveAt }) {
            guard let agentId = s.directAgentId, enabledBotIds.contains(agentId) else { continue }
            if primaryByAgent[agentId] == nil {
                primaryByAgent[agentId] = s
            }
        }
        let primaryIds = Set(primaryByAgent.values.map(\.id))
        let visible = sessions.filter { !primaryIds.contains($0.id) }
        state.bots = bots
        state.directSessionsByAgent = primaryByAgent
        state.sectionPrefs = prefs
        state.model = SessionGrouping.model(sessions: visible, workspace: workspace, sections: prefs)
    }

    private func resolveWorkspace(from snapshot: WorkspaceSnapshot) -> WorkspaceDto? {
        let enabled = snapshot.workspaces.filter { $0.enabled }
        if let saved = WorkspaceSelection.shared.selectedId,
           let match = enabled.first(where: { $0.id == saved }) {
            return match
        }
        if let defaultId = snapshot.defaultWorkspaceId,
           let match = enabled.first(where: { $0.id == defaultId }) {
            return match
        }
        return enabled.first(where: { $0.isDefault }) ?? enabled.first
    }

    private func handleLoadError(_ error: Error) {
        if let error = error as? DaemonRepositoryError {
            switch error {
            case .unauthorized, .notConnected:
                clearForReconnect(error)
            case .unsupported:
                if state.model.isEmpty {
                    state.loadError = error.errorDescription
                } else {
                    state.actionError = error.errorDescription
                }
            case .failed(let message):
                if state.model.isEmpty {
                    state.loadError = message
                } else {
                    state.actionError = message
                }
            }
        } else {
            if state.model.isEmpty {
                state.loadError = error.localizedDescription
            } else {
                state.actionError = error.localizedDescription
            }
        }
    }

    private func handleActionError(_ error: Error) {
        if let error = error as? DaemonRepositoryError {
            switch error {
            case .unauthorized, .notConnected:
                clearForReconnect(error)
            case .unsupported:
                state.actionError = error.errorDescription
            case .failed(let message):
                state.actionError = message
            }
        } else {
            state.actionError = error.localizedDescription
        }
    }

    private func clearForReconnect(_ error: DaemonRepositoryError) {
        state.workspaces = []
        state.selectedWorkspaceID = nil
        state.selectedWorkspacePath = nil
        state.bots = []
        state.directSessionsByAgent = [:]
        state.model = SessionListModel()
        state.requiresReconnect = true
        state.loadError = error.errorDescription
    }
}
