import Foundation
import PabootClient
import PabootProtocol

/// Reads and mutates global todos through the active daemon connection.
final class TodoRepository {
    private let executor: DaemonRequestExecutor

    init(session: DaemonSession = .shared) {
        self.executor = DaemonRequestExecutor(session: session)
    }

    func list() async throws -> [TodoDto] {
        try await executor.run { try await $0.api.todos(status: "all").todos }
    }

    func create(title: String, priority: String, workspaceId: String?) async throws -> TodoDto {
        try await executor.run {
            try await $0.api.createTodo(
                CreateTodoRequest(title: title, priority: priority, workspaceId: workspaceId)
            ).todo
        }
    }

    func update(id: String, body: UpdateTodoRequest) async throws -> TodoDto {
        try await executor.run { try await $0.api.updateTodo(id: id, body: body).todo }
    }

    func delete(id: String) async throws {
        try await executor.run { _ = try await $0.api.deleteTodo(id: id) }
    }

    func addSubtask(id: String, title: String) async throws -> TodoDto {
        try await executor.run { try await $0.api.addTodoSubtask(id: id, title: title).todo }
    }

    func toggleSubtask(id: String, subtaskId: String, done: Bool) async throws -> TodoDto {
        try await executor.run {
            try await $0.api.updateTodoSubtask(id: id, subtaskId: subtaskId, done: done).todo
        }
    }

    func deleteSubtask(id: String, subtaskId: String) async throws -> TodoDto {
        try await executor.run {
            try await $0.api.deleteTodoSubtask(id: id, subtaskId: subtaskId).todo
        }
    }
}
