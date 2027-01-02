import Foundation
import os

/// Unified structured logging facade backed by `os.Logger`.
///
/// Always mark user content, URLs, and identifiers as `.private` (default in `os.Logger`),
/// and never log bearer tokens or API keys.
enum AppLog {
    private static let subsystem = Bundle.main.bundleIdentifier ?? "com.noresign.paboot"

    static let app = Logger(subsystem: subsystem, category: "app")
    static let network = Logger(subsystem: subsystem, category: "network")
    static let chat = Logger(subsystem: subsystem, category: "chat")
    static let storage = Logger(subsystem: subsystem, category: "storage")
    static let notifications = Logger(subsystem: subsystem, category: "notifications")
    static let ui = Logger(subsystem: subsystem, category: "ui")
}
