import UIKit

/// Lightweight composition root that centralizes shared stores, session transport,
/// and ViewModel construction instead of scattering `.shared` lookups across screens.
@MainActor
final class AppContainer {
    static let shared = AppContainer()

    let connectionStore: ConnectionStore
    let daemonSession: DaemonSession
    let workspaceSelection: WorkspaceSelection
    let runNotifications: RunNotifications

    init(
        connectionStore: ConnectionStore? = nil,
        daemonSession: DaemonSession = .shared,
        workspaceSelection: WorkspaceSelection? = nil,
        runNotifications: RunNotifications? = nil
    ) {
        self.connectionStore = connectionStore ?? .shared
        self.daemonSession = daemonSession
        self.workspaceSelection = workspaceSelection ?? .shared
        self.runNotifications = runNotifications ?? .shared
    }

    // MARK: - Repositories

    func makeConnectRepository() -> ConnectRepository { ConnectRepository() }
    func makeSessionRepository() -> SessionRepository { SessionRepository(session: daemonSession) }
    func makeWorkspaceRepository() -> WorkspaceRepository { WorkspaceRepository(session: daemonSession) }
    func makeFilesRepository() -> FilesRepository { FilesRepository(session: daemonSession) }
    func makeChatRepository() -> ChatRepository { ChatRepository(session: daemonSession) }
    func makeAgentRepository() -> AgentRepository { AgentRepository(session: daemonSession) }
    func makeQuickPromptRepository() -> QuickPromptRepository { QuickPromptRepository(session: daemonSession) }
    func makeAsrRepository() -> AsrRepository { AsrRepository() }
    func makeScheduledTaskRepository() -> ScheduledTaskRepository { ScheduledTaskRepository(session: daemonSession) }
    func makeTodoRepository() -> TodoRepository { TodoRepository(session: daemonSession) }

    // MARK: - ViewModels & Screens

    func makeConnectViewModel() -> ConnectViewModel {
        ConnectViewModel(repository: makeConnectRepository(), store: connectionStore)
    }

    func makeSessionListViewModel() -> SessionListViewModel {
        SessionListViewModel(
            repository: makeSessionRepository(),
            agentRepository: makeAgentRepository()
        )
    }

    func makeFilesViewModel() -> FilesViewModel {
        FilesViewModel(repository: makeFilesRepository())
    }

    func makeScheduledTasksViewModel(sessionFilterId: String? = nil) -> ScheduledTasksViewModel {
        ScheduledTasksViewModel(
            repository: makeScheduledTaskRepository(),
            sessionRepository: makeSessionRepository(),
            sessionFilterId: sessionFilterId
        )
    }

    func makeTodosViewModel() -> TodosViewModel {
        TodosViewModel(
            repository: makeTodoRepository(),
            workspaceRepository: makeWorkspaceRepository()
        )
    }

    func makeSettingsViewModel() -> SettingsViewModel {
        SettingsViewModel(repository: makeWorkspaceRepository())
    }

    func makeChatViewModel(
        sessionId: String?,
        workspaceId: String? = nil,
        runtime: String? = nil,
        permissionMode: String? = nil,
        title: String? = nil
    ) -> ChatViewModel {
        ChatViewModel(
            sessionId: sessionId,
            workspaceId: workspaceId,
            runtime: runtime,
            permissionMode: permissionMode,
            title: title,
            repository: makeChatRepository(),
            asrRepository: makeAsrRepository(),
            agentRepository: makeAgentRepository(),
            quickPromptRepository: makeQuickPromptRepository(),
            sessionRepository: makeSessionRepository()
        )
    }

    func makeMainTabBarController() -> MainTabBarController {
        MainTabBarController(navigationControllers: [
            MainTabBarController.makeNavigation(root: SessionsViewController(viewModel: makeSessionListViewModel())),
            MainTabBarController.makeNavigation(root: FilesViewController(viewModel: makeFilesViewModel())),
            MainTabBarController.makeNavigation(root: TasksHubViewController(
                tasksViewModel: makeScheduledTasksViewModel(),
                todosViewModel: makeTodosViewModel()
            )),
            MainTabBarController.makeNavigation(root: SettingsViewController(viewModel: makeSettingsViewModel())),
        ])
    }
}
