import Combine
import Foundation
import PabootProtocol

/// 「key=value，每行一条」的文本格式：手机上比动态键值列表好输入。
func parsePairLines(_ text: String) -> [String: String] {
    var out: [String: String] = [:]
    for line in text.split(whereSeparator: \.isNewline) {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty, let index = trimmed.firstIndex(of: "=") else { continue }
        let key = String(trimmed[..<index]).trimmingCharacters(in: .whitespaces)
        let value = String(trimmed[trimmed.index(after: index)...])
            .trimmingCharacters(in: .whitespaces)
        if !key.isEmpty { out[key] = value }
    }
    return out
}

func renderPairLines(_ pairs: [String: String]) -> String {
    pairs.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: "\n")
}

struct McpServerDraft {
    var id: String?
    var name: String = ""
    var transport: String = "stdio"
    var command: String = ""
    var args: String = ""
    var envText: String = ""
    var url: String = ""
    var headersText: String = ""
    var enabled: Bool = true

    init() {}

    init(detail: McpServerDetailDto) {
        id = detail.id
        name = detail.name
        transport = detail.transport
        command = detail.command ?? ""
        args = detail.args.joined(separator: "\n")
        envText = renderPairLines(detail.env)
        url = detail.url ?? ""
        headersText = renderPairLines(detail.headers)
        enabled = detail.enabled
    }
}

struct SkillDraft {
    var id: String = ""
    var name: String = ""
    var description: String = ""
    var whenToUse: String = ""
    var allowedTools: String = ""
    var body: String = ""
    /// Bundle paths shown read-only in the editor.
    var bundlePaths: [String] = []

    init() {}

    init(detail: SkillDetailDto) {
        id = detail.id
        name = detail.name
        description = detail.description
        whenToUse = detail.whenToUse ?? ""
        allowedTools = detail.allowedTools.joined(separator: ", ")
        body = detail.body
        bundlePaths = detail.files.map { $0.path }.filter { $0 != "SKILL.md" }
    }
}

struct SkillImportConflict {
    var id: String?
    var data: Data
}

@MainActor
final class McpSkillViewModel {
    struct State {
        var isLoading = true
        var busy = false
        var mcpServers: [McpServerDto] = []
        var skills: [SkillDto] = []
        /// Skills already present in the runtimes' own directories.
        var runtimeSkills: [RuntimeSkillDto] = []
        /// `user` | `workspace`
        var scope = "user"
        var workspaceId: String?
        var error: String?
        var notice: String?
        var testResults: [String: String] = [:]
        var importConflict: SkillImportConflict?
    }

    @Published private(set) var state = State()

    private let mcpRepository: McpServerRepository
    private let skillRepository: SkillRepository

    init(
        mcpRepository: McpServerRepository = McpServerRepository(),
        skillRepository: SkillRepository = SkillRepository()
    ) {
        self.mcpRepository = mcpRepository
        self.skillRepository = skillRepository
    }

    private var scopedWorkspaceId: String? {
        state.scope == "workspace" ? state.workspaceId : nil
    }

    func load(workspaceId: String?) async {
        state.workspaceId = workspaceId?.isEmpty == false ? workspaceId : nil
        state.isLoading = true
        state.error = nil
        do {
            let servers = try await mcpRepository.list()
            let skills = try await skillRepository.list(workspaceId: scopedWorkspaceId)
            let runtimeSkills = (try? await skillRepository.runtimeSkills(workspaceId: scopedWorkspaceId)) ?? []
            state.mcpServers = servers
            state.skills = skills
            state.runtimeSkills = runtimeSkills
        } catch {
            state.error = message(error)
        }
        state.isLoading = false
    }

    func setScope(_ scope: String) async {
        guard state.scope != scope else { return }
        state.scope = scope
        state.error = nil
        await refreshSkills()
    }

    func refreshSkills() async {
        do {
            state.skills = try await skillRepository.list(workspaceId: scopedWorkspaceId)
            state.runtimeSkills =
                (try? await skillRepository.runtimeSkills(workspaceId: scopedWorkspaceId)) ?? []
        } catch {
            state.error = message(error)
        }
    }

    func refreshMcp() async {
        do {
            state.mcpServers = try await mcpRepository.list()
        } catch {
            state.error = message(error)
        }
    }

    func clearMessages() {
        state.error = nil
        state.notice = nil
    }

    func mcpDetail(id: String) async -> McpServerDetailDto? {
        do {
            return try await mcpRepository.detail(id: id)
        } catch {
            state.error = message(error)
            return nil
        }
    }

    func skillDetail(id: String) async -> SkillDetailDto? {
        do {
            return try await skillRepository.detail(workspaceId: scopedWorkspaceId, id: id)
        } catch {
            state.error = message(error)
            return nil
        }
    }

    /// Editor calls this; returns false so the sheet can stay open on error.
    func saveMcp(draft: McpServerDraft) async -> Bool {
        let name = draft.name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else {
            state.error = "名称不能为空"
            return false
        }
        let request: McpServerRequest
        if draft.transport == "stdio" {
            let command = draft.command.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !command.isEmpty else {
                state.error = "命令不能为空"
                return false
            }
            request = McpServerRequest(
                name: name,
                transport: draft.transport,
                command: command,
                args: draft.args
                    .split(whereSeparator: \.isNewline)
                    .map { $0.trimmingCharacters(in: .whitespaces) }
                    .filter { !$0.isEmpty },
                env: parsePairLines(draft.envText),
                enabled: draft.enabled
            )
        } else {
            let url = draft.url.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !url.isEmpty else {
                state.error = "URL 不能为空"
                return false
            }
            request = McpServerRequest(
                name: name,
                transport: draft.transport,
                url: url,
                headers: parsePairLines(draft.headersText),
                enabled: draft.enabled
            )
        }

        state.busy = true
        state.error = nil
        state.notice = nil
        do {
            let saved: McpServerDetailDto
            if let id = draft.id {
                saved = try await mcpRepository.update(id: id, body: request)
            } else {
                saved = try await mcpRepository.create(body: request)
            }
            state.busy = false
            state.notice = "已保存 MCP server「\(saved.name)」"
            await refreshMcp()
            return true
        } catch {
            state.busy = false
            state.error = message(error)
            return false
        }
    }

    func deleteMcp(_ server: McpServerDto) async {
        state.busy = true
        state.error = nil
        do {
            try await mcpRepository.delete(id: server.id)
            state.notice = "已删除「\(server.name)」"
            await refreshMcp()
        } catch {
            state.error = message(error)
        }
        state.busy = false
    }

    func toggleMcp(_ server: McpServerDto) async {
        state.busy = true
        state.error = nil
        do {
            let current = try await mcpRepository.detail(id: server.id)
            let request = McpServerRequest(
                name: current.name,
                transport: current.transport,
                command: current.command,
                args: current.args,
                env: current.env,
                url: current.url,
                headers: current.headers,
                enabled: !current.enabled
            )
            _ = try await mcpRepository.update(id: server.id, body: request)
            await refreshMcp()
        } catch {
            state.error = message(error)
        }
        state.busy = false
    }

    func testMcp(_ server: McpServerDto) async {
        state.testResults[server.id] = "测试中…"
        do {
            let result = try await mcpRepository.test(id: server.id)
            if result.ok {
                let names = result.tools.map(\.name).joined(separator: ", ")
                state.testResults[server.id] = names.isEmpty
                    ? "连接成功 · \(result.tools.count) 个工具"
                    : "连接成功 · \(result.tools.count) 个工具：\(names)"
            } else {
                state.testResults[server.id] = "连接失败：\(result.error ?? "未知错误")"
            }
        } catch {
            state.testResults[server.id] = message(error)
        }
    }

    func saveSkill(draft: SkillDraft) async -> Bool {
        let id = draft.id.trimmingCharacters(in: .whitespacesAndNewlines)
        let description = draft.description.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !id.isEmpty, !description.isEmpty, !draft.body.isEmpty else {
            state.error = "ID、描述和正文不能为空"
            return false
        }
        let name = draft.name.trimmingCharacters(in: .whitespacesAndNewlines)
        let whenToUse = draft.whenToUse.trimmingCharacters(in: .whitespacesAndNewlines)
        let tools = draft.allowedTools
            .split(separator: ",")
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
        let request = UpsertSkillRequest(
            name: name.isEmpty ? nil : name,
            description: description,
            whenToUse: whenToUse,
            allowedTools: tools,
            body: draft.body
        )

        state.busy = true
        state.error = nil
        state.notice = nil
        do {
            let saved = try await skillRepository.upsert(
                workspaceId: scopedWorkspaceId,
                id: id,
                body: request
            )
            state.busy = false
            state.notice = "已保存技能「\(saved.name)」"
            await refreshSkills()
            return true
        } catch {
            state.busy = false
            state.error = message(error)
            return false
        }
    }

    func deleteSkill(_ skill: SkillDto) async {
        state.busy = true
        state.error = nil
        do {
            try await skillRepository.delete(workspaceId: scopedWorkspaceId, id: skill.id)
            state.notice = "已删除「\(skill.name)」"
            await refreshSkills()
        } catch {
            state.error = message(error)
        }
        state.busy = false
    }

    func toggleSkillRuntime(_ skill: SkillDto, runtime: String) async {
        state.busy = true
        state.error = nil
        do {
            var next = Set(skill.runtimes)
            if next.contains(runtime) {
                next.remove(runtime)
            } else {
                next.insert(runtime)
            }
            let ordered = ["claude", "codex", "dsh", "antigravity"].filter { next.contains($0) }
            _ = try await skillRepository.setRuntimes(
                workspaceId: scopedWorkspaceId,
                id: skill.id,
                runtimes: ordered
            )
            await refreshSkills()
        } catch {
            state.error = message(error)
        }
        state.busy = false
    }

    func deleteRuntimeSkill(_ skill: RuntimeSkillDto) async {
        state.busy = true
        state.error = nil
        do {
            try await skillRepository.deleteRuntimeSkill(
                workspaceId: scopedWorkspaceId,
                runtime: skill.runtime,
                id: skill.id
            )
            state.notice = "已从 \(runtimeLabel(skill.runtime)) 删除「\(skill.name)」"
            await refreshSkills()
        } catch {
            state.error = message(error)
        }
        state.busy = false
    }

    func importSkill(data: Data, id: String?, overwrite: Bool = false) async {
        state.busy = true
        state.error = nil
        state.notice = nil
        state.importConflict = nil
        do {
            let saved = try await skillRepository.importSkill(
                workspaceId: scopedWorkspaceId,
                data: data,
                id: id,
                overwrite: overwrite
            )
            state.busy = false
            state.notice = "已导入技能「\(saved.name)」"
            await refreshSkills()
        } catch {
            state.busy = false
            if !overwrite, isSkillExists(error) {
                state.importConflict = SkillImportConflict(id: id, data: data)
            } else {
                state.error = message(error)
            }
        }
    }

    func dismissImportConflict() {
        state.importConflict = nil
    }

    /// The daemon returns 409 `skill_exists`; PabootError keeps the raw body.
    private func isSkillExists(_ error: Error) -> Bool {
        let text = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
        return text.contains("skill_exists") || text.contains("already exists")
    }

    private func runtimeLabel(_ runtime: String) -> String {
        switch runtime {
        case "claude": return "Claude Code"
        case "codex": return "Codex"
        case "dsh": return "DSH"
        case "antigravity": return "Antigravity"
        default: return runtime
        }
    }

    private func message(_ error: Error) -> String {
        (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
    }
}
