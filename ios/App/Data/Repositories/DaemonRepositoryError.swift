import Foundation

/// Shared failure surface for repositories talking to the active daemon.
enum DaemonRepositoryError: Error, Equatable {
    case notConnected
    case unauthorized
    case unsupported
    case failed(String)
}

extension DaemonRepositoryError: LocalizedError {
    var errorDescription: String? {
        switch self {
        case .notConnected:
            return "当前没有连接，请先连接 daemon"
        case .unauthorized:
            return "token 已失效，请重新连接 daemon"
        case .unsupported:
            return "当前 daemon 暂不支持此能力"
        case .failed(let message):
            return message
        }
    }
}
