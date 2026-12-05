import Foundation
import PabootClient
import PabootProtocol

/// 技能（SKILL.md）。`workspaceId` 为 nil = 全局用户技能。
protocol SkillRepositoryProtocol {
    func list(workspaceId: String?) async throws -> [SkillDto]
    func detail(workspaceId: String?, id: String) async throws -> SkillDetailDto
    func upsert(workspaceId: String?, id: String, body: UpsertSkillRequest) async throws -> SkillDetailDto
    func delete(workspaceId: String?, id: String) async throws
    func setRuntimes(workspaceId: String?, id: String, runtimes: [String]) async throws -> [String]
    func runtimeSkills(workspaceId: String?) async throws -> [RuntimeSkillDto]
    func deleteRuntimeSkill(workspaceId: String?, runtime: String, id: String) async throws
    func importSkill(
        workspaceId: String?,
        data: Data,
        id: String?,
        overwrite: Bool
    ) async throws -> SkillDetailDto
}

final class SkillRepository: SkillRepositoryProtocol {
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

    func list(workspaceId: String?) async throws -> [SkillDto] {
        let api = try api()
        if let workspaceId, !workspaceId.isEmpty {
            return try await api.workspaceSkills(workspaceId: workspaceId).skills
        }
        return try await api.skills().skills
    }

    func detail(workspaceId: String?, id: String) async throws -> SkillDetailDto {
        let api = try api()
        if let workspaceId, !workspaceId.isEmpty {
            return try await api.workspaceSkill(workspaceId: workspaceId, id: id).skill
        }
        return try await api.skill(id: id).skill
    }

    func upsert(
        workspaceId: String?,
        id: String,
        body: UpsertSkillRequest
    ) async throws -> SkillDetailDto {
        let api = try api()
        if let workspaceId, !workspaceId.isEmpty {
            return try await api.upsertWorkspaceSkill(workspaceId: workspaceId, id: id, body: body).skill
        }
        return try await api.upsertSkill(id: id, body: body).skill
    }

    func delete(workspaceId: String?, id: String) async throws {
        let api = try api()
        if let workspaceId, !workspaceId.isEmpty {
            try await api.deleteWorkspaceSkill(workspaceId: workspaceId, id: id)
        } else {
            try await api.deleteSkill(id: id)
        }
    }

    func setRuntimes(workspaceId: String?, id: String, runtimes: [String]) async throws -> [String] {
        let api = try api()
        let body = SkillRuntimesRequest(runtimes: runtimes)
        if let workspaceId, !workspaceId.isEmpty {
            return try await api.setWorkspaceSkillRuntimes(
                workspaceId: workspaceId,
                id: id,
                body: body
            ).runtimes
        }
        return try await api.setSkillRuntimes(id: id, body: body).runtimes
    }

    func runtimeSkills(workspaceId: String?) async throws -> [RuntimeSkillDto] {
        let api = try api()
        if let workspaceId, !workspaceId.isEmpty {
            return try await api.workspaceRuntimeSkills(workspaceId: workspaceId).skills
        }
        return try await api.runtimeSkills().skills
    }

    func deleteRuntimeSkill(workspaceId: String?, runtime: String, id: String) async throws {
        let api = try api()
        if let workspaceId, !workspaceId.isEmpty {
            _ = try await api.deleteWorkspaceRuntimeSkill(
                workspaceId: workspaceId,
                runtime: runtime,
                id: id
            )
        } else {
            _ = try await api.deleteRuntimeSkill(runtime: runtime, id: id)
        }
    }

    func importSkill(
        workspaceId: String?,
        data: Data,
        id: String?,
        overwrite: Bool
    ) async throws -> SkillDetailDto {
        try await api().importSkill(
            workspaceId: workspaceId,
            data: data,
            id: id,
            overwrite: overwrite
        ).skill
    }
}
