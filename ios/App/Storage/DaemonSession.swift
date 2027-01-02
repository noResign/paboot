import Foundation
import os
import PabootClient

/// The daemon connection active in this launch.
///
/// `ConnectionStore` owns persistence; this type turns the active saved connection into a
/// `PabootClient` that repositories share. It is set only after a successful connect, and
/// cleared when the user is sent back to the connect screen.
///
/// State transitions are isolated to `@MainActor`, while reads (`connection`, `client`) are
/// lock-protected so repositories running off the main thread can snapshot the active client.
final class DaemonSession: @unchecked Sendable {
    static let shared = DaemonSession()

    private struct State {
        var connection: SavedConnection?
        var client: PabootClient?
    }

    private let lock = OSAllocatedUnfairLock(initialState: State())

    var connection: SavedConnection? {
        lock.withLock { $0.connection }
    }

    var client: PabootClient? {
        lock.withLock { $0.client }
    }

    init() {}

    @MainActor
    @discardableResult
    func activate(_ connection: SavedConnection, store: ConnectionStore? = nil) -> PabootClient? {
        let resolvedStore = store ?? .shared
        guard let token = resolvedStore.token(for: connection),
              let url = URL(string: connection.baseUrl) else {
            deactivate()
            return nil
        }

        let client = PabootClient(location: DaemonLocation(baseURL: url, token: token))
        let previousClient: PabootClient? = lock.withLock { state in
            let previous = state.client
            state.connection = connection
            state.client = client
            return previous
        }
        previousClient?.invalidate()
        return client
    }

    /// Update display metadata without rebuilding the client (e.g. a rename).
    @MainActor
    func updateMetadata(_ connection: SavedConnection) {
        lock.withLock { state in
            state.connection = connection
        }
    }

    @MainActor
    func deactivate() {
        let previousClient: PabootClient? = lock.withLock { state in
            let previous = state.client
            state.connection = nil
            state.client = nil
            return previous
        }
        previousClient?.invalidate()
    }
}
