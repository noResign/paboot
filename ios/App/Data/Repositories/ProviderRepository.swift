import Foundation
import PabootClient
import PabootProtocol

/// Shared LLM provider catalog management. API keys remain write-only.
final class ProviderRepository {
    private let executor: DaemonRequestExecutor

    init(session: DaemonSession = .shared) {
        self.executor = DaemonRequestExecutor(session: session, apiErrorMessage: Self.friendlyMessage)
    }

    func agents() async throws -> [AgentDto] {
        try await executor.run { try await $0.api.agents().agents }
    }

    func quota(agentId: String, refresh: Bool = false) async throws -> RuntimeQuotaDto {
        try await executor.run { client in
            do {
                return try await client.api.quota(agentId: agentId, refresh: refresh).quota
            } catch PabootError.http(let status, _) where status == 404 {
                throw DaemonRepositoryError.unsupported
            }
        }
    }

    func list() async throws -> [ProviderDto] {
        try await executor.run { try await $0.api.providers().providers }
    }

    func create(_ body: ProviderCreateRequest) async throws -> ProviderDto {
        try await executor.run {
            guard let provider = try await $0.api.createProvider(body).provider else {
                throw DaemonRepositoryError.failed("daemon 未返回 provider")
            }
            return provider
        }
    }

    func update(id: String, body: ProviderUpdateRequest) async throws -> ProviderDto {
        try await executor.run {
            guard let provider = try await $0.api.updateProvider(id: id, body: body).provider else {
                throw DaemonRepositoryError.failed("daemon 未返回 provider")
            }
            return provider
        }
    }

    func delete(id: String) async throws {
        try await executor.run { _ = try await $0.api.deleteProvider(id: id) }
    }

    func test(id: String) async throws -> ProviderTestResponse {
        try await executor.run { try await $0.api.testProvider(id: id) }
    }

    func refreshModels(id: String) async throws -> ProviderDto {
        try await executor.run {
            guard let provider = try await $0.api.refreshProviderModels(id: id).provider else {
                throw DaemonRepositoryError.failed("daemon 未返回 provider")
            }
            return provider
        }
    }

    private static func friendlyMessage(apiError: ApiError?, status: Int) -> String? {
        switch apiError?.code {
        case "provider_exists":
            return "该 Provider id 已存在"
        case "provider_is_builtin":
            return "内置 Provider 不能删除；可以清空 Key 或停用模型"
        case "provider_not_found":
            return "Provider 不存在，可能已经被删除"
        case "provider_api_key_missing":
            return "请先配置 API Key"
        case "provider_test_timeout":
            return "连接测试超时"
        case "provider_test_failed":
            return apiError?.message ?? apiError?.error ?? "Provider 连接测试失败"
        case "provider_models_empty":
            return "Provider 没有返回任何模型"
        case "bad_request":
            return apiError?.message ?? apiError?.error ?? "请求参数不正确"
        default:
            return nil
        }
    }
}
