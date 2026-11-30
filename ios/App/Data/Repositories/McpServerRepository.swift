import Foundation
import PabootClient
import PabootProtocol

/// 用户自定义 MCP server（stdio / 远程 HTTP / SSE）。
protocol McpServerRepositoryProtocol {
    func list() async throws -> [McpServerDto]
    func detail(id: String) async throws -> McpServerDetailDto
    func create(body: McpServerRequest) async throws -> McpServerDetailDto
    func update(id: String, body: McpServerRequest) async throws -> McpServerDetailDto
    func delete(id: String) async throws
    func test(id: String) async throws -> McpServerTestResponse
}

final class McpServerRepository: McpServerRepositoryProtocol {
    private let session: DaemonSession

    init(session: DaemonSession = .shared) {
        self.session = session
    }

    private func clientOrThrow() throws -> PabootClient {
        guard let client = session.client else {
            throw ChatRepositoryError.notConnected
        }
        return client
    }

    private func api() throws -> PabootAPI {
        try clientOrThrow().api
    }

    func list() async throws -> [McpServerDto] {
        try await api().mcpServers().servers
    }

    func detail(id: String) async throws -> McpServerDetailDto {
        try await api().mcpServer(id: id).server
    }

    func create(body: McpServerRequest) async throws -> McpServerDetailDto {
        try await api().createMcpServer(body: body).server
    }

    func update(id: String, body: McpServerRequest) async throws -> McpServerDetailDto {
        try await api().updateMcpServer(id: id, body: body).server
    }

    func delete(id: String) async throws {
        try await api().deleteMcpServer(id: id)
    }

    func test(id: String) async throws -> McpServerTestResponse {
        try await api().testMcpServer(id: id)
    }
}
