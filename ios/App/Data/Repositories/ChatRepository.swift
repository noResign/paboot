import Foundation
import PabootClient
import PabootProtocol

enum ChatRepositoryError: Error, Equatable {
    case notConnected
    case unauthorized
    case failed(String)
}

extension ChatRepositoryError: LocalizedError {
    var errorDescription: String? {
        switch self {
        case .notConnected:
            return "当前没有连接，请先连接 daemon"
        case .unauthorized:
            return "token 已失效，请重新连接 daemon"
        case .failed(let message):
            return message
        }
    }
}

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
    private let session: DaemonSession

    init(session: DaemonSession = .shared) {
        self.session = session
    }

    func config() async throws -> ConfigResponse {
        let client = try clientOrThrow()
        do {
            return try await client.api.config()
        } catch {
            throw map(error)
        }
    }

    func sessionDetail(id: String, limit: Int? = nil) async throws -> SessionDetailResponse {
        let client = try clientOrThrow()
        do {
            return try await client.api.session(id: id, limit: limit)
        } catch {
            throw map(error)
        }
    }

    func sessionMessages(
        id: String,
        beforeSeq: Int64? = nil,
        limit: Int? = nil
    ) async throws -> SessionMessagesPageResponse {
        let client = try clientOrThrow()
        do {
            return try await client.api.sessionMessages(id: id, beforeSeq: beforeSeq, limit: limit)
        } catch {
            throw map(error)
        }
    }

    func sessionOverview(sessionId: String) async throws -> SessionOverviewResponse {
        let client = try clientOrThrow()
        do {
            return try await client.api.sessionOverview(id: sessionId)
        } catch {
            throw map(error)
        }
    }

    func addSessionOverviewItem(sessionId: String, content: String) async throws -> SessionOverviewItemMutationResponse {
        let client = try clientOrThrow()
        do {
            return try await client.api.addSessionOverviewItem(id: sessionId, content: content)
        } catch {
            throw map(error)
        }
    }

    func updateSessionOverviewItem(
        sessionId: String,
        itemId: String,
        content: String
    ) async throws -> SessionOverviewItemMutationResponse {
        let client = try clientOrThrow()
        do {
            return try await client.api.updateSessionOverviewItem(id: sessionId, itemId: itemId, content: content)
        } catch {
            throw map(error)
        }
    }

    func deleteSessionOverviewItem(sessionId: String, itemId: String) async throws -> SessionOverviewDeleteResponse {
        let client = try clientOrThrow()
        do {
            return try await client.api.deleteSessionOverviewItem(id: sessionId, itemId: itemId)
        } catch {
            throw map(error)
        }
    }

    func organizeSessionOverview(sessionId: String) async throws -> OrganizeSessionOverviewResponse {
        let client = try clientOrThrow()
        do {
            return try await client.api.organizeSessionOverview(id: sessionId)
        } catch {
            throw map(error)
        }
    }

    func runEvents(runId: String, after: Int64? = nil) async throws -> [SSEFrame] {
        let client = try clientOrThrow()
        do {
            return try await client.api.runEvents(id: runId, after: after).events
        } catch {
            throw map(error)
        }
    }

    func runEventsBatch(runIds: [String]) async throws -> [String: [SSEFrame]] {
        let client = try clientOrThrow()
        do {
            return try await client.api.runEventsBatch(runIds: runIds).eventsByRunId
        } catch {
            throw map(error)
        }
    }

    /// `nil` means the probe itself failed (daemon unreachable): keep retrying.
    func isRunActive(runId: String) async -> Bool? {
        guard let client = session.client else { return nil }
        do {
            let response = try await client.api.runs()
            return response.runs.contains { $0.id == runId }
        } catch {
            return nil
        }
    }

    func runStream(runId: String, after: Int64?) -> AsyncThrowingStream<SSEFrame, Error> {
        guard let client = session.client else {
            return failedStream(ChatRepositoryError.notConnected)
        }
        return client.stream.runStream(runId: runId, after: after)
    }

    func roomStream(sessionId: String, after: Int64?) -> AsyncThrowingStream<SSEFrame, Error> {
        guard let client = session.client else {
            return failedStream(ChatRepositoryError.notConnected)
        }
        return client.stream.roomStream(sessionId: sessionId, after: after)
    }

    func createSession(_ request: CreateSessionRequest) async throws -> CreateSessionResponse {
        let client = try clientOrThrow()
        do {
            return try await client.api.createSession(request)
        } catch {
            throw map(error)
        }
    }

    func createTurn(sessionId: String, request: CreateTurnRequest) async throws -> TurnDispatchDto {
        let client = try clientOrThrow()
        do {
            return try await client.api.createTurn(sessionId: sessionId, body: request)
        } catch {
            throw map(error)
        }
    }

    func cancelSession(id: String) async throws {
        let client = try clientOrThrow()
        do {
            _ = try await client.api.cancelSession(id: id)
        } catch {
            throw map(error)
        }
    }

    func sessionEvents(sessionId: String) -> AsyncThrowingStream<SessionEventDto, Error> {
        guard let client = session.client else {
            return AsyncThrowingStream { $0.finish(throwing: ChatRepositoryError.notConnected) }
        }
        return client.stream.sessionEvents(sessionId: sessionId)
    }

    func uploadAttachment(data: Data, contentType: String) async throws -> AttachmentDto {
        let client = try clientOrThrow()
        do {
            return try await client.api.uploadAttachment(data, contentType: contentType)
        } catch {
            throw map(error)
        }
    }

    func attachmentData(id: String) async throws -> Data {
        let client = try clientOrThrow()
        do {
            return try await client.api.attachment(id: id)
        } catch {
            throw map(error)
        }
    }

    func cancelRun(id: String) async throws {
        let client = try clientOrThrow()
        do {
            _ = try await client.api.cancelRun(id: id)
        } catch {
            throw map(error)
        }
    }

    func decidePermission(id: String, decision: String, response: JSONValue? = nil) async throws {
        let client = try clientOrThrow()
        do {
            _ = try await client.api.decidePermission(id: id, decision: decision, response: response)
        } catch {
            throw map(error)
        }
    }

    func updateModel(
        sessionId: String,
        model: String?,
        parameters: [String: String]?
    ) async throws -> SessionDto? {
        let client = try clientOrThrow()
        do {
            let response = try await client.api.updateSessionModel(
                id: sessionId,
                body: UpdateSessionModelRequest(model: model, modelParameters: parameters)
            )
            return response.session
        } catch {
            throw map(error)
        }
    }

    func updatePermissionMode(sessionId: String, mode: String) async throws {
        let client = try clientOrThrow()
        do {
            _ = try await client.api.updateSessionPermissions(id: sessionId, mode: mode)
        } catch {
            throw map(error)
        }
    }

    func updateMemoryMode(sessionId: String, mode: String) async throws {
        let client = try clientOrThrow()
        do {
            _ = try await client.api.setMemorySessionMode(
                MemorySessionModeRequest(sessionId: sessionId, mode: mode)
            )
        } catch {
            throw map(error)
        }
    }

    func models(agentId: String) async throws -> [ModelOptionDto] {
        let client = try clientOrThrow()
        do {
            return try await client.api.models(agentId: agentId).models
        } catch {
            throw map(error)
        }
    }

    /// 订阅额度：拉不到就当没有，不影响模型列表。
    func quota(agentId: String) async throws -> RuntimeQuotaDto {
        let client = try clientOrThrow()
        do {
            return try await client.api.quota(agentId: agentId).quota
        } catch {
            throw map(error)
        }
    }

    private func clientOrThrow() throws -> PabootClient {
        guard let client = session.client else {
            throw ChatRepositoryError.notConnected
        }
        return client
    }

    private func failedStream(_ error: Error) -> AsyncThrowingStream<SSEFrame, Error> {
        AsyncThrowingStream { continuation in
            continuation.finish(throwing: error)
        }
    }

    private func map(_ error: Error) -> ChatRepositoryError {
        guard let error = error as? PabootError else {
            return .failed(error.localizedDescription)
        }

        switch error {
        case .http(let status, _) where status == 401 || status == 403:
            return .unauthorized
        case .http(let status, let apiError):
            return .failed(apiError?.message ?? apiError?.error ?? "HTTP \(status)")
        case .transport, .invalidResponse, .invalidURL, .decoding, .cancelled:
            return .failed(error.localizedDescription)
        }
    }
}
