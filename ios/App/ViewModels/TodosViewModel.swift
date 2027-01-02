import Combine
import Foundation
import PabootProtocol

@MainActor
final class TodosViewModel {
    struct State {
        var todos: [TodoDto] = []
        var workspaceNames: [String: String] = [:]
        var isLoading = true
        var error: String?
        var message: String?
    }

    @Published private(set) var state = State()

    private let repository: TodoRepository
    private let workspaceRepository: WorkspaceRepository
    private var loadGeneration = 0

    init(
        repository: TodoRepository = TodoRepository(),
        workspaceRepository: WorkspaceRepository = WorkspaceRepository()
    ) {
        self.repository = repository
        self.workspaceRepository = workspaceRepository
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
        await loadWorkspaces()
        do {
            let todos = try await repository.list()
            guard generation == loadGeneration else { return }
            state.todos = todos
            state.error = nil
        } catch {
            guard generation == loadGeneration else { return }
            state.error = error.localizedDescription
        }
    }

    func create(title: String, priority: String) async {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        // Stamp the todo with this device's selected workspace so its source
        // reads the workspace name instead of 「个人」. Only send ids the daemon
        // has confirmed — a stale local selection must not make creation fail.
        let workspaceId = WorkspaceSelection.shared.selectedId.flatMap {
            state.workspaceNames[$0] == nil ? nil : $0
        }
        do {
            upsert(try await repository.create(title: trimmed, priority: priority, workspaceId: workspaceId))
        } catch {
            state.message = error.localizedDescription
        }
    }

    func setStatus(_ todo: TodoDto, done: Bool) async {
        do {
            upsert(try await repository.update(id: todo.id, body: UpdateTodoRequest(status: done ? "done" : "open")))
        } catch {
            state.message = error.localizedDescription
        }
    }

    @discardableResult
    func update(id: String, body: UpdateTodoRequest) async -> Bool {
        do {
            upsert(try await repository.update(id: id, body: body))
            return true
        } catch {
            state.message = error.localizedDescription
            return false
        }
    }

    func delete(id: String) async {
        do {
            try await repository.delete(id: id)
            state.todos.removeAll { $0.id == id }
        } catch {
            state.message = error.localizedDescription
        }
    }

    func addSubtask(id: String, title: String) async {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        do {
            upsert(try await repository.addSubtask(id: id, title: trimmed))
        } catch {
            state.message = error.localizedDescription
        }
    }

    func toggleSubtask(id: String, subtaskId: String, done: Bool) async {
        do {
            upsert(try await repository.toggleSubtask(id: id, subtaskId: subtaskId, done: done))
        } catch {
            state.message = error.localizedDescription
        }
    }

    func deleteSubtask(id: String, subtaskId: String) async {
        do {
            upsert(try await repository.deleteSubtask(id: id, subtaskId: subtaskId))
        } catch {
            state.message = error.localizedDescription
        }
    }

    func clearMessage() {
        state.message = nil
    }

    func workspaceName(_ id: String?) -> String {
        guard let id else { return "个人" }
        return state.workspaceNames[id] ?? "已删除工作区"
    }

    private func loadWorkspaces() async {
        guard state.workspaceNames.isEmpty else { return }
        guard let workspaces = try? await workspaceRepository.listWorkspaces() else { return }
        state.workspaceNames = Dictionary(uniqueKeysWithValues: workspaces.map { ($0.id, $0.name) })
    }

    private func upsert(_ todo: TodoDto) {
        if let index = state.todos.firstIndex(where: { $0.id == todo.id }) {
            state.todos[index] = todo
        } else {
            state.todos.insert(todo, at: 0)
        }
    }
}
