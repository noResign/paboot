import Combine
import Foundation
import PabootProtocol

/// Drives the new-session sheet: loads workspaces, available runtimes, and default permission policy.
@MainActor
final class NewSessionViewModel {
    struct State {
        var agents: [AgentDto] = []
        var selectedWorkspace: WorkspaceDto?
        var selectedAgent: AgentDto?
        var bypassAllowed = true
        var permissionOptions = PermissionModeOptions.options(runtime: nil)
        var selectedPermissionMode = "auto"
        var isLoading = false
        var error: String?
    }

    @Published private(set) var state = State()

    private let workspaceRepository: WorkspaceRepository
    private let providerRepository: ProviderRepository
    private let workspaceSelection: WorkspaceSelection

    init(
        workspaceRepository: WorkspaceRepository = WorkspaceRepository(),
        providerRepository: ProviderRepository = ProviderRepository(),
        workspaceSelection: WorkspaceSelection? = nil
    ) {
        self.workspaceRepository = workspaceRepository
        self.providerRepository = providerRepository
        self.workspaceSelection = workspaceSelection ?? .shared
    }

    func load() {
        state.isLoading = true
        state.error = nil

        Task { [weak self] in
            guard let self else { return }
            defer { self.state.isLoading = false }

            do {
                async let workspacesRequest = self.workspaceRepository.listWorkspaces()
                async let agentsRequest = self.providerRepository.agents()
                async let configRequest = self.workspaceRepository.config()

                let workspaces = try await workspacesRequest
                let agents = try await agentsRequest
                let config = try await configRequest

                // Only runtimes this machine can start; builtin leads.
                let available = agents.filter { $0.available }
                let builtin = available.filter { $0.id == "builtin" }
                let rest = available.filter { $0.id != "builtin" }
                let orderedAgents = builtin + rest

                let workspace = workspaces.first(where: {
                    $0.id == self.workspaceSelection.selectedId
                }) ?? workspaces.first(where: { $0.isDefault }) ?? workspaces.first

                // Workspace default wins, then the first available agent.
                var agent: AgentDto?
                if let preferred = workspace?.defaultRuntime {
                    agent = agents.first(where: { $0.id == preferred && $0.available })
                }
                if agent == nil {
                    agent = agents.first(where: { $0.available })
                }

                let bypassAllowed = config.bypassAllowed
                let requested = workspace?.defaultPermissionMode ?? config.defaultPermissionMode
                let options = PermissionModeOptions.options(
                    runtime: agent?.id,
                    bypassAllowed: bypassAllowed
                )
                let clamped = PermissionModeOptions.clamp(requested, bypassAllowed: bypassAllowed)
                let selectedMode = options.contains(where: { $0.mode == clamped }) ? clamped : "auto"

                self.state.agents = orderedAgents
                self.state.selectedWorkspace = workspace
                self.state.selectedAgent = agent
                self.state.bypassAllowed = bypassAllowed
                self.state.permissionOptions = options
                self.state.selectedPermissionMode = selectedMode
            } catch {
                self.state.error = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            }
        }
    }

    func selectAgent(_ agent: AgentDto) {
        let options = PermissionModeOptions.options(
            runtime: agent.id,
            bypassAllowed: state.bypassAllowed
        )
        let clamped = PermissionModeOptions.clamp(
            state.selectedPermissionMode,
            bypassAllowed: state.bypassAllowed
        )
        state.selectedAgent = agent
        state.permissionOptions = options
        state.selectedPermissionMode = options.contains(where: { $0.mode == clamped }) ? clamped : "auto"
    }

    func selectPermissionMode(at index: Int) {
        guard state.permissionOptions.indices.contains(index) else { return }
        state.selectedPermissionMode = state.permissionOptions[index].mode
    }
}
