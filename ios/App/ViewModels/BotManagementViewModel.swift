import Combine
import Foundation
import PabootClient
import PabootProtocol

/// Drives the Settings → Bots management page: workspace picker, Bot list, CRUD.
@MainActor
final class BotManagementViewModel {
    struct State {
        var workspaces: [WorkspaceDto] = []
        var selectedWorkspaceId: String?
        var runtimes: [AgentDto] = []
        var bots: [AgentProfileDto] = []
        var isLoading = true
        var loadError: String?
        var saving = false
        var formError: String?
        var actionError: String?
    }

    @Published private(set) var state = State()

    private let agentRepository: any AgentRepositoryProtocol
    private let sessionRepository: SessionRepository
    private let initialWorkspaceId: String?

    init(
        initialWorkspaceId: String?,
        agentRepository: any AgentRepositoryProtocol = AgentRepository(),
        sessionRepository: SessionRepository = SessionRepository()
    ) {
        self.initialWorkspaceId = initialWorkspaceId
        self.agentRepository = agentRepository
        self.sessionRepository = sessionRepository
    }

    func load() async {
        state.isLoading = true
        state.loadError = nil
        defer { state.isLoading = false }

        if let client = DaemonSession.shared.client {
            if let agentsResp = try? await client.api.agents() {
                state.runtimes = agentsResp.agents.filter(\.available)
            }
        }

        do {
            let snapshot = try await sessionRepository.loadWorkspaces()
            let enabled = snapshot.workspaces.filter(\.enabled)
            state.workspaces = enabled
            let target = initialWorkspaceId.flatMap { id in enabled.first(where: { $0.id == id })?.id }
                ?? WorkspaceSelection.shared.selectedId.flatMap { id in enabled.first(where: { $0.id == id })?.id }
                ?? snapshot.defaultWorkspaceId.flatMap { id in enabled.first(where: { $0.id == id })?.id }
                ?? enabled.first(where: \.isDefault)?.id
                ?? enabled.first?.id
            state.selectedWorkspaceId = target
            if let target {
                try await fetchBots(workspaceId: target)
            } else {
                state.bots = []
            }
        } catch {
            state.loadError = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
        }
    }

    func selectWorkspace(_ workspaceId: String) async {
        guard workspaceId != state.selectedWorkspaceId else { return }
        state.selectedWorkspaceId = workspaceId
        state.isLoading = true
        state.loadError = nil
        defer { state.isLoading = false }
        do {
            try await fetchBots(workspaceId: workspaceId)
        } catch {
            state.loadError = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
        }
    }

    func detail(botId: String) async -> AgentProfileDetailDto? {
        do {
            return try await agentRepository.detail(agentId: botId)
        } catch {
            state.actionError = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            return nil
        }
    }

    func createBot(
        name: String,
        summary: String,
        runtimeId: String,
        instructions: String,
        readOnly: Bool,
        historyRetentionDays: Int?
    ) async -> Bool {
        guard let wsId = state.selectedWorkspaceId else { return false }
        let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedName.isEmpty else {
            state.formError = "请输入 Bot 名称"
            return false
        }
        guard !state.saving else { return false }
        state.saving = true
        state.formError = nil
        defer { state.saving = false }

        let trimmedSummary = summary.trimmingCharacters(in: .whitespacesAndNewlines)
        let isBuiltin = runtimeId == "builtin"
        let request = AgentProfileRequest(
            name: trimmedName,
            summary: trimmedSummary.isEmpty ? trimmedName : trimmedSummary,
            kind: isBuiltin ? "builtin" : "runtime",
            runtime: isBuiltin ? nil : runtimeId,
            instructions: instructions.trimmingCharacters(in: .whitespacesAndNewlines),
            readOnly: readOnly,
            historyRetentionDays: historyRetentionDays
        )
        do {
            _ = try await agentRepository.create(workspaceId: wsId, body: request)
            try await fetchBots(workspaceId: wsId)
            return true
        } catch {
            state.formError = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            return false
        }
    }

    func updateBot(
        existing: AgentProfileDetailDto,
        name: String,
        summary: String,
        runtimeId: String,
        instructions: String,
        readOnly: Bool,
        historyRetentionDays: Int?
    ) async -> Bool {
        guard let wsId = state.selectedWorkspaceId else { return false }
        let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedName.isEmpty else {
            state.formError = "请输入 Bot 名称"
            return false
        }
        guard !state.saving else { return false }
        state.saving = true
        state.formError = nil
        defer { state.saving = false }

        let trimmedSummary = summary.trimmingCharacters(in: .whitespacesAndNewlines)
        let isPeer = existing.kind == "peer"
        let isSpaceManager = existing.isSpaceManager
        let isBuiltin = runtimeId == "builtin"
        let currentBackend = existing.kind == "builtin" ? "builtin" : existing.backend
        // Only send `kind`/`runtime` when backend actually changed so daemon skips
        // scanning all native sessions on rename/summary/retention-only edits.
        let backendChanged = !isPeer && !isSpaceManager && runtimeId != currentBackend
        let request = AgentProfileRequest(
            name: trimmedName,
            summary: trimmedSummary.isEmpty ? trimmedName : trimmedSummary,
            kind: backendChanged ? (isBuiltin ? "builtin" : "runtime") : nil,
            runtime: backendChanged ? (isBuiltin ? nil : runtimeId) : nil,
            instructions: isPeer ? nil : instructions.trimmingCharacters(in: .whitespacesAndNewlines),
            readOnly: isPeer ? nil : readOnly,
            historyRetentionDays: historyRetentionDays,
            clearHistoryRetentionDays: historyRetentionDays == nil
        )
        do {
            _ = try await agentRepository.update(agentId: existing.id, body: request)
            try await fetchBots(workspaceId: wsId)
            return true
        } catch {
            state.formError = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            return false
        }
    }

    func toggleBotEnabled(_ bot: AgentProfileDto) async {
        guard let wsId = state.selectedWorkspaceId, !state.saving else { return }
        state.saving = true
        defer { state.saving = false }
        let request = AgentProfileRequest(enabled: !bot.enabled)
        do {
            _ = try await agentRepository.update(agentId: bot.id, body: request)
            try await fetchBots(workspaceId: wsId)
        } catch {
            state.actionError = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
        }
    }

    func deleteBot(id: String) async -> Bool {
        guard let wsId = state.selectedWorkspaceId, !state.saving else { return false }
        state.saving = true
        defer { state.saving = false }
        do {
            try await agentRepository.delete(agentId: id)
            try await fetchBots(workspaceId: wsId)
            return true
        } catch {
            state.actionError = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            return false
        }
    }

    func clearFormError() {
        state.formError = nil
    }

    func consumeActionError() {
        state.actionError = nil
    }

    private func fetchBots(workspaceId: String) async throws {
        let all = try await agentRepository.listByWorkspace(workspaceId: workspaceId, includeDisabled: true)
        state.bots = all.filter { !$0.isImplicit }
    }
}
