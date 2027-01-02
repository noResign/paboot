import Foundation
import PabootClient
import PabootProtocol

/// Changes, diffs, directory listing and file bytes for the file tab.
protocol FileListingRepository {
    func changes(workspaceId: String?, root: String?) async throws -> ChangesResponse
    func files(workspaceId: String?, root: String?, path: String?, cursor: String?, showHidden: Bool) async throws -> FilesResponse
}

final class FilesRepository: FileListingRepository {
    private let executor: DaemonRequestExecutor

    init(session: DaemonSession = .shared) {
        self.executor = DaemonRequestExecutor(session: session, apiErrorMessage: Self.friendlyMessage)
    }

    func changes(workspaceId: String?, root: String?) async throws -> ChangesResponse {
        try await executor.run { try await $0.api.changes(workspaceId: workspaceId, root: root) }
    }

    func diff(workspaceId: String?, root: String?, path: String) async throws -> DiffResponse {
        try await executor.run { try await $0.api.changeDiff(workspaceId: workspaceId, root: root, path: path) }
    }

    func files(
        workspaceId: String?,
        root: String?,
        path: String?,
        cursor: String?,
        showHidden: Bool
    ) async throws -> FilesResponse {
        try await executor.run {
            try await $0.api.files(
                workspaceId: workspaceId,
                root: root,
                path: path,
                cursor: cursor,
                limit: 200,
                showHidden: showHidden
            )
        }
    }

    func content(workspaceId: String?, root: String?, path: String) async throws -> FileContentDto {
        try await executor.run { try await $0.api.fileContent(workspaceId: workspaceId, root: root, path: path) }
    }

    func raw(workspaceId: String?, root: String?, path: String) async throws -> Data {
        try await executor.run { try await $0.api.fileRaw(workspaceId: workspaceId, root: root, path: path) }
    }

    /// Raw media URL plus the token used by the streaming media loader. The token
    /// travels in a request header, never in the URL.
    func mediaSource(
        workspaceId: String?,
        root: String?,
        path: String
    ) throws -> (url: URL, token: String) {
        let client = try executor.client()
        var query: [URLQueryItem] = [URLQueryItem(name: "path", value: path)]
        if let workspaceId, !workspaceId.isEmpty {
            query.append(URLQueryItem(name: "workspaceId", value: workspaceId))
        }
        if let root, !root.isEmpty {
            query.append(URLQueryItem(name: "root", value: root))
        }
        guard var components = URLComponents(
            url: client.location.baseURL.appendingPathComponent("api/files/raw"),
            resolvingAgainstBaseURL: false
        ) else {
            throw DaemonRepositoryError.failed("无法构造文件地址")
        }
        components.queryItems = query
        guard let url = components.url else {
            throw DaemonRepositoryError.failed("无法构造文件地址")
        }
        return (url, client.location.token)
    }

    private static func friendlyMessage(apiError: ApiError?, status: Int) -> String? {
        switch apiError?.code {
        case "workspace_not_found":
            return "工作区不存在，可能已经被删除"
        case "directory_not_found":
            return "目录不存在"
        case "file_not_found":
            return "文件不存在"
        case "not_a_directory":
            return "该路径不是目录"
        case "not_a_file":
            return "该路径不是文件"
        case "path_outside_workspace":
            return "路径必须位于当前根目录内"
        case "directory_not_readable":
            return "目录不可读"
        case "git_unavailable":
            return "daemon 所在电脑上没有可用的 git"
        default:
            return nil
        }
    }
}
