import Foundation
import PabootClient
import PabootProtocol

/// Everything the chat screen needs from the daemon.
protocol ChatRepositoryProtocol {
    func config() async throws -> ConfigResponse
    func sessionDetail(id: String, limit: Int?) async throws -> SessionDetailResponse
    func sessionMessages(id: String, beforeSeq: Int64?, limit: Int?) async throws -> SessionMessagesPageResponse
    func runEvents(runId: String, after: Int64?) async throws -> [SSEFrame]
    func runEventsBatch(runIds: [String]) async throws -> [String: [SSEFrame]]
    func isRunActive(runId: String) async -> Bool?
    func runStream(runId: String, after: Int64?) -> AsyncThrowingStream<SSEFrame, Error>
    func roomStream(sessionId: String, after: Int64?) -> AsyncThrowingStream<SSEFrame, Error>
    func createSession(_ request: CreateSessionRequest) async throws -> CreateSessionResponse
    func createTurn(sessionId: String, request: CreateTurnRequest) async throws -> TurnDispatchDto
    func cancelSession(id: String) async throws
    func sessionEvents(sessionId: String) -> AsyncThrowingStream<SessionEventDto, Error>
    func cancelRun(id: String) async throws
    func decidePermission(id: String, decision: String, response: JSONValue?) async throws
    func updateModel(sessionId: String, model: String?, parameters: [String: String]?) async throws -> SessionDto?
    func updatePermissionMode(sessionId: String, mode: String) async throws
    func updateMemoryMode(sessionId: String, mode: String) async throws
    func models(agentId: String) async throws -> [ModelOptionDto]
    func quota(agentId: String) async throws -> RuntimeQuotaDto
    func uploadAttachment(data: Data, contentType: String) async throws -> AttachmentDto
    func attachmentData(id: String) async throws -> Data
    func sessionOverview(sessionId: String) async throws -> SessionOverviewResponse
    func addSessionOverviewItem(sessionId: String, content: String) async throws -> SessionOverviewItemMutationResponse
    func updateSessionOverviewItem(sessionId: String, itemId: String, content: String) async throws -> SessionOverviewItemMutationResponse
    func deleteSessionOverviewItem(sessionId: String, itemId: String) async throws -> SessionOverviewDeleteResponse
    func organizeSessionOverview(sessionId: String) async throws -> OrganizeSessionOverviewResponse
}

final class ChatRepository: ChatRepositoryProtocol, RunWatchingRepository {
    private let executor: DaemonRequestExecutor

    init(session: DaemonSession = .shared) {
        self.executor = DaemonRequestExecutor(session: session)
    }

    func config() async throws -> ConfigResponse {
        try await executor.run { try await $0.api.config() }
    }

    func sessionDetail(id: String, limit: Int? = nil) async throws -> SessionDetailResponse {
        try await executor.run { try await $0.api.session(id: id, limit: limit) }
    }

    func sessionMessages(
        id: String,
        beforeSeq: Int64? = nil,
        limit: Int? = nil
    ) async throws -> SessionMessagesPageResponse {
        try await executor.run { try await $0.api.sessionMessages(id: id, beforeSeq: beforeSeq, limit: limit) }
    }

    func sessionOverview(sessionId: String) async throws -> SessionOverviewResponse {
        try await executor.run { try await $0.api.sessionOverview(id: sessionId) }
    }

    func addSessionOverviewItem(sessionId: String, content: String) async throws -> SessionOverviewItemMutationResponse {
        try await executor.run { try await $0.api.addSessionOverviewItem(id: sessionId, content: content) }
    }

    func updateSessionOverviewItem(
        sessionId: String,
        itemId: String,
        content: String
    ) async throws -> SessionOverviewItemMutationResponse {
        try await executor.run {
            try await $0.api.updateSessionOverviewItem(id: sessionId, itemId: itemId, content: content)
        }
    }

    func deleteSessionOverviewItem(sessionId: String, itemId: String) async throws -> SessionOverviewDeleteResponse {
        try await executor.run { try await $0.api.deleteSessionOverviewItem(id: sessionId, itemId: itemId) }
    }

    func organizeSessionOverview(sessionId: String) async throws -> OrganizeSessionOverviewResponse {
        try await executor.run { try await $0.api.organizeSessionOverview(id: sessionId) }
    }

    func runEvents(runId: String, after: Int64? = nil) async throws -> [SSEFrame] {
        try await executor.run { try await $0.api.runEvents(id: runId, after: after).events }
    }

    func runEventsBatch(runIds: [String]) async throws -> [String: [SSEFrame]] {
        try await executor.run { try await $0.api.runEventsBatch(runIds: runIds).eventsByRunId }
    }

    /// `nil` means the probe itself failed (daemon unreachable): keep retrying.
    func isRunActive(runId: String) async -> Bool? {
        guard let client = try? executor.client() else { return nil }
        do {
            let response = try await client.api.runs()
            return response.runs.contains { $0.id == runId }
        } catch {
            return nil
        }
    }

    func runStream(runId: String, after: Int64?) -> AsyncThrowingStream<SSEFrame, Error> {
        do {
            return try executor.client().stream.runStream(runId: runId, after: after)
        } catch {
            return failedStream(error)
        }
    }

    func roomStream(sessionId: String, after: Int64?) -> AsyncThrowingStream<SSEFrame, Error> {
        do {
            return try executor.client().stream.roomStream(sessionId: sessionId, after: after)
        } catch {
            return failedStream(error)
        }
    }

    func createSession(_ request: CreateSessionRequest) async throws -> CreateSessionResponse {
        try await executor.run { try await $0.api.createSession(request) }
    }

    func createTurn(sessionId: String, request: CreateTurnRequest) async throws -> TurnDispatchDto {
        try await executor.run { try await $0.api.createTurn(sessionId: sessionId, body: request) }
    }

    func cancelSession(id: String) async throws {
        try await executor.run { _ = try await $0.api.cancelSession(id: id) }
    }

    func sessionEvents(sessionId: String) -> AsyncThrowingStream<SessionEventDto, Error> {
        do {
            return try executor.client().stream.sessionEvents(sessionId: sessionId)
        } catch {
            return AsyncThrowingStream { $0.finish(throwing: error) }
        }
    }

    func uploadAttachment(data: Data, contentType: String) async throws -> AttachmentDto {
        try await executor.run { try await $0.api.uploadAttachment(data, contentType: contentType) }
    }

    func attachmentData(id: String) async throws -> Data {
        try await executor.run { try await $0.api.attachment(id: id) }
    }

    func cancelRun(id: String) async throws {
        try await executor.run { _ = try await $0.api.cancelRun(id: id) }
    }

    func decidePermission(id: String, decision: String, response: JSONValue? = nil) async throws {
        try await executor.run { _ = try await $0.api.decidePermission(id: id, decision: decision, response: response) }
    }

    func updateModel(
        sessionId: String,
        model: String?,
        parameters: [String: String]?
    ) async throws -> SessionDto? {
        try await executor.run {
            try await $0.api.updateSessionModel(
                id: sessionId,
                body: UpdateSessionModelRequest(model: model, modelParameters: parameters)
            ).session
        }
    }

    func updatePermissionMode(sessionId: String, mode: String) async throws {
        try await executor.run { _ = try await $0.api.updateSessionPermissions(id: sessionId, mode: mode) }
    }

    func updateMemoryMode(sessionId: String, mode: String) async throws {
        try await executor.run {
            _ = try await $0.api.setMemorySessionMode(
                MemorySessionModeRequest(sessionId: sessionId, mode: mode)
            )
        }
    }

    func models(agentId: String) async throws -> [ModelOptionDto] {
        try await executor.run { try await $0.api.models(agentId: agentId).models }
    }

    /// 订阅额度：拉不到就当没有，不影响模型列表。
    func quota(agentId: String) async throws -> RuntimeQuotaDto {
        try await executor.run { try await $0.api.quota(agentId: agentId).quota }
    }

    private func failedStream(_ error: Error) -> AsyncThrowingStream<SSEFrame, Error> {
        AsyncThrowingStream { continuation in
            continuation.finish(throwing: error)
        }
    }
}
