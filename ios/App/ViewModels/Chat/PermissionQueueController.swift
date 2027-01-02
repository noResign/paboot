import Combine
import Foundation
import PabootProtocol

/// Owns the FIFO permission-approval queue and decision submission state for a chat session.
@MainActor
final class PermissionQueueController {
    struct State: Equatable {
        var permission: PendingPermission?
        var submittingPermissionId: String?
        var permissionError: String?
    }

    @Published private(set) var state = State()

    private let repository: any ChatRepositoryProtocol
    private var queue: [PendingPermission] = []
    private var seenIds: Set<String> = []

    init(repository: any ChatRepositoryProtocol) {
        self.repository = repository
    }

    func handleRequest(_ request: NormalizedEvent.PermissionRequest, runId: String) {
        let status = request.status ?? "pending"

        if status == "pending" {
            guard !seenIds.contains(request.permissionId) else { return }
            seenIds.insert(request.permissionId)

            let pending = PendingPermission(
                permissionId: request.permissionId,
                runId: runId,
                toolName: request.toolName,
                toolInput: request.toolInput,
                status: status
            )
            if state.permission == nil {
                state.permission = pending
            } else {
                queue.append(pending)
            }
        } else {
            dismiss(id: request.permissionId)
        }
    }

    func dismiss(id: String) {
        // Both the decision response and SSE resolution may arrive, in either order.
        // Remember resolved IDs so a stale pending replay cannot resurrect them.
        seenIds.insert(id)
        queue.removeAll { $0.permissionId == id }
        guard state.permission?.permissionId == id else { return }
        state.permissionError = nil
        state.permission = queue.isEmpty ? nil : queue.removeFirst()
    }

    func clearAll() {
        queue.removeAll()
        seenIds.removeAll()
        state.permission = nil
        state.permissionError = nil
    }

    func decide(
        _ decision: String,
        permissionId: String,
        response: JSONValue? = nil,
        onError: @escaping (String) -> Void
    ) {
        guard let permission = state.permission,
              permission.permissionId == permissionId,
              state.submittingPermissionId != permissionId else { return }
        state.submittingPermissionId = permissionId
        state.permissionError = nil

        Task { [weak self] in
            guard let self else { return }
            defer {
                if self.state.submittingPermissionId == permissionId {
                    self.state.submittingPermissionId = nil
                }
            }
            do {
                try await self.repository.decidePermission(
                    id: permission.permissionId,
                    decision: decision,
                    response: response
                )
                self.dismiss(id: permissionId)
            } catch {
                guard self.state.permission?.permissionId == permissionId else { return }
                let message = (error as? LocalizedError)?.errorDescription
                    ?? error.localizedDescription
                if permission.toolName == "UserInput" {
                    self.state.permissionError = message
                } else {
                    onError(message)
                }
            }
        }
    }
}
