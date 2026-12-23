import Foundation
import PabootProtocol

/// A subdirectory inside the selected workspace.
struct SessionGroup: Equatable {
    let cwd: String
    /// Path relative to the selected workspace (falls back to the absolute path).
    let title: String
    let sessions: [SessionDto]
}

/// 会话页可选的独立分组开关（按工作区持久化）；未勾选的并回「会话」列表。
struct SessionSectionPrefs: Equatable {
    var cabinet: Bool = true
    var tasks: Bool = true

    private static let keyPrefix = "session_sections."

    static func load(workspaceId: String?) -> SessionSectionPrefs {
        let key = keyPrefix + (workspaceId ?? "default")
        guard let dict = UserDefaults.standard.dictionary(forKey: key) as? [String: Bool] else {
            return SessionSectionPrefs()
        }
        return SessionSectionPrefs(
            cabinet: dict["cabinet"] ?? true,
            tasks: dict["tasks"] ?? true
        )
    }

    func save(workspaceId: String?) {
        let key = Self.keyPrefix + (workspaceId ?? "default")
        UserDefaults.standard.set(
            ["cabinet": cabinet, "tasks": tasks],
            forKey: key
        )
    }
}

/// The session screen shows one selected workspace:
/// - root-cwd sessions flat (paginated 7 at a time via inline "更多"), plus optional collapsible "内阁会议" / "定时任务" segments;
/// - subdirectory cwds grouped below, collapsed by default.
struct SessionListModel: Equatable {
    var rootSessions: [SessionDto] = []
    var delegatedSessions: [SessionDto] = []
    var cabinetSessions: [SessionDto] = []
    var subGroups: [SessionGroup] = []
    /// Sessions with attached tasks, plus the per-workspace authoring chat.
    var taskSessions: [SessionDto] = []

    var isEmpty: Bool {
        rootSessions.isEmpty && delegatedSessions.isEmpty &&
            cabinetSessions.isEmpty && subGroups.isEmpty && taskSessions.isEmpty
    }

    /// Every session the screen is showing, flattened — used by the workspace
    /// overview to count sessions per directory.
    var allSessions: [SessionDto] {
        rootSessions + delegatedSessions + cabinetSessions +
            subGroups.flatMap { $0.sessions } + taskSessions
    }
}

extension WorkspaceDto {
    /// User-facing name: life is always「个人空间」; dev workspaces use their name,
    /// then the directory.
    var displayName: String {
        if family == "life" { return name.isEmpty ? "个人空间" : name }
        return name.isEmpty ? path : name
    }

    /// Path for screens that show one. The personal-space directory is an
    /// implementation detail (`<dataDir>/life`), so it is never surfaced.
    var displayPath: String? {
        family == "life" ? nil : path
    }
}

enum SessionGrouping {
    /// Default number of visible sessions per section.
    static let pageSize: Int = 7
    /// Number of additional sessions revealed on each "更多" tap.
    static let loadMoreStep: Int = 3
    /// Inactive sessions older than 30 days are omitted beyond the guaranteed first page.
    static let historyWindowMs: Int64 = 30 * 24 * 60 * 60 * 1000

    /// Always keep the first `pageSize` items (so older workspaces never look empty),
    /// and omit inactive sessions older than 30 days from "更多".
    static func filterVisibleGroup(
        _ sessions: [SessionDto],
        now: Int64 = Int64(Date().timeIntervalSince1970 * 1000)
    ) -> [SessionDto] {
        let cutoff = now - historyWindowMs
        return sessions.enumerated().compactMap { index, session in
            if index < pageSize || session.lastActiveAt >= cutoff || session.running || session.waitingPermissionCount > 0 {
                return session
            }
            return nil
        }
    }

    static func model(
        sessions: [SessionDto],
        workspace: WorkspaceDto?,
        sections: SessionSectionPrefs = SessionSectionPrefs()
    ) -> SessionListModel {
        let sorted = sessions.sorted { $0.lastActiveAt > $1.lastActiveAt }
        let taskSessions = sections.tasks ? sorted.filter(isTaskRelated) : []
        let afterTasks = sections.tasks ? sorted.filter { !isTaskRelated($0) } : sorted
        let cabinetSessions = sections.cabinet ? afterTasks.filter { $0.purpose == "cabinet" } : []
        let afterCabinet = sections.cabinet ? afterTasks.filter { $0.purpose != "cabinet" } : afterTasks
        let delegatedSessions = afterCabinet.filter {
            !($0.parentSessionId?.isEmpty ?? true) && $0.waitingPermissionCount <= 0
        }
        let normalSessions = afterCabinet.filter {
            ($0.parentSessionId?.isEmpty ?? true) || $0.waitingPermissionCount > 0
        }

        guard let workspace else {
            // No workspace: fall back to grouping everything by cwd.
            let groups = cwdGroups(for: normalSessions, workspacePath: nil)
            return SessionListModel(
                rootSessions: [],
                delegatedSessions: delegatedSessions,
                cabinetSessions: cabinetSessions,
                subGroups: groups,
                taskSessions: taskSessions
            )
        }

        let rootPath = normalize(workspace.path)
        let root = normalSessions.filter { normalize($0.cwd) == rootPath }
        let subGroups = cwdGroups(
            for: normalSessions.filter { normalize($0.cwd) != rootPath },
            workspacePath: workspace.path
        )

        return SessionListModel(
            rootSessions: root,
            delegatedSessions: delegatedSessions,
            cabinetSessions: cabinetSessions,
            subGroups: subGroups,
            taskSessions: taskSessions
        )
    }

    private static func isTaskRelated(_ session: SessionDto) -> Bool {
        session.scheduledTaskCount > 0 || session.purpose == "task_config"
    }

    private static func cwdGroups(
        for sessions: [SessionDto],
        workspacePath: String?
    ) -> [SessionGroup] {
        Dictionary(grouping: sessions) { session in
            session.cwd.isEmpty ? "默认工作目录" : normalize(session.cwd)
        }
        .map { cwd, values in
            SessionGroup(
                cwd: cwd,
                title: workspacePath.map { relativePath(cwd, to: $0) } ?? cwd,
                sessions: values
            )
        }
        .sorted {
            ($0.sessions.first?.lastActiveAt ?? 0) > ($1.sessions.first?.lastActiveAt ?? 0)
        }
    }

    /// Primary dir first, extra dirs de-duplicated (same semantics as `workspace_dirs`).
    static func directories(for workspace: WorkspaceDto) -> [String] {
        [workspace.path] + workspace.dirs.filter { $0 != workspace.path }
    }

    /// A session belongs to a directory when its cwd is that directory or below it.
    /// A sibling sharing the prefix (`/repo2` vs `/repo`) must not match.
    static func matchesDirectory(_ cwd: String, _ dir: String) -> Bool {
        let target = normalize(dir)
        guard !target.isEmpty else { return false }
        let current = normalize(cwd)
        if current == target { return true }
        return current.hasPrefix(target == "/" ? "/" : target + "/")
    }

    /// Trim trailing separators and use `/` so both platforms compare alike.
    private static func normalize(_ path: String) -> String {
        var value = path.replacingOccurrences(of: "\\", with: "/")
        while value.count > 1 && value.hasSuffix("/") {
            value.removeLast()
        }
        return value
    }

    private static func relativePath(_ path: String, to workspacePath: String) -> String {
        let base = normalize(workspacePath)
        let prefix = base.hasSuffix("/") ? base : base + "/"
        let normalized = normalize(path)
        guard normalized.hasPrefix(prefix) else { return path }
        return String(normalized.dropFirst(prefix.count))
    }
}
