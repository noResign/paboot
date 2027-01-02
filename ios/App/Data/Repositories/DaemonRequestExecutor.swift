import Foundation
import PabootClient
import PabootProtocol

/// Shared request runner for daemon repositories: resolves the active `PabootClient`
/// and normalizes `PabootError` into `DaemonRepositoryError`.
struct DaemonRequestExecutor {
    typealias ApiErrorMessageMapper = (ApiError?, Int) -> String?

    private let session: DaemonSession
    private let apiErrorMessage: ApiErrorMessageMapper?

    init(
        session: DaemonSession = .shared,
        apiErrorMessage: ApiErrorMessageMapper? = nil
    ) {
        self.session = session
        self.apiErrorMessage = apiErrorMessage
    }

    func client() throws -> PabootClient {
        guard let client = session.client else {
            throw DaemonRepositoryError.notConnected
        }
        return client
    }

    func api() throws -> PabootAPI {
        try client().api
    }

    func run<T>(_ operation: (PabootClient) async throws -> T) async throws -> T {
        let client = try client()
        do {
            return try await operation(client)
        } catch let error as DaemonRepositoryError {
            throw error
        } catch {
            throw map(error)
        }
    }

    func map(_ error: Error) -> DaemonRepositoryError {
        if let repoError = error as? DaemonRepositoryError {
            return repoError
        }
        guard let error = error as? PabootError else {
            return .failed(error.localizedDescription)
        }
        switch error {
        case .http(let status, _) where status == 401 || status == 403:
            return .unauthorized
        case .http(let status, let apiError):
            if let mapped = apiErrorMessage?(apiError, status) {
                return .failed(mapped)
            }
            return .failed(apiError?.message ?? apiError?.error ?? "HTTP \(status)")
        case .transport, .invalidResponse, .invalidURL, .decoding, .cancelled:
            return .failed(error.localizedDescription)
        }
    }
}
