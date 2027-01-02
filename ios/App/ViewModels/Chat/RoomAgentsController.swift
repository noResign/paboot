import Combine
import Foundation
import PabootClient
import PabootProtocol

/// Owns room bot membership, workspace bot candidates, 1:1 direct-bot identity, and session deletion flag.
@MainActor
final class RoomAgentsController {
    struct State: Equatable {
        /// 会话成员（Bot）。空 + `agentsSupported == false` 表示老 daemon：
        /// UI 不显示任何 agent 入口，而不是显示一个空面板。
        var sessionAgents: [SessionAgentDto] = []
        var agentsSupported = false
        /// 房间容量（含 leader）；老 daemon 不发，nil 时不做上限提示。
        var roomCapacity: RoomCapacityDto?
        /// 工作区里可被拉进会话的 Bot（添加成员时用）。
        var workspaceAgents: [AgentProfileDto] = []
        /// 非空表示 1:1 直连某个 Bot 的会话，界面不提供拉人 / @ 加 Bot 入口。
        var directAgentId: String?
        var directAgentName: String?
        var deletingSession = false
    }

    @Published private(set) var state = State()

    private let repository: any ChatRepositoryProtocol
    private let agentRepository: any AgentRepositoryProtocol

    init(
        repository: any ChatRepositoryProtocol,
        agentRepository: any AgentRepositoryProtocol
    ) {
        self.repository = repository
        self.agentRepository = agentRepository
    }

    func applyDirectAgent(id: String?, name: String?) {
        state.directAgentId = id
        state.directAgentName = name
    }

    func setDeletingSession(_ deleting: Bool) {
        state.deletingSession = deleting
    }

    /// agentId → 显示名。群聊里用来标注发言人；单聊 / 老数据返回 nil（不显示）。
    func nameFor(_ agentId: String?) -> String? {
        guard let agentId else { return nil }
        guard state.sessionAgents.count > 1 else { return nil }
        return state.sessionAgents.first { $0.id == agentId }?.name
    }

    func resolveMentions(for prompt: String, explicitMentions: [String]) -> [String] {
        if state.directAgentId != nil {
            // 1:1 Bot 会话禁止 @ 拉其他人，避免正文里的 @ 触发 daemon 409。
            return []
        }
        guard explicitMentions.isEmpty else { return explicitMentions }
        var seen = Set<String>()
        var allAgents: [(id: String, name: String)] = []
        for agent in state.sessionAgents where seen.insert(agent.id).inserted {
            allAgents.append((agent.id, agent.name))
        }
        for agent in state.workspaceAgents where agent.enabled && seen.insert(agent.id).inserted {
            allAgents.append((agent.id, agent.name))
        }
        return ChatMessageOperations.extractMentionedAgentIds(in: prompt, agents: allAgents)
    }

    /// Read the roster. Callers that build the transcript await this first so
    /// `nameFor` has an answer; the menu path can fire and forget.
    func refreshSessionAgents(sessionId: String?, onError: @escaping (String) -> Void) async {
        guard let id = sessionId else { return }
        do {
            let roster = try await agentRepository.sessionAgents(sessionId: id)
            state.agentsSupported = true
            state.sessionAgents = roster.agents
            state.roomCapacity = roster.capacity
        } catch let error as PabootError {
            if case .http(let status, _) = error, status == 404 {
                state.agentsSupported = false
                state.sessionAgents = []
                state.roomCapacity = nil
            } else {
                onError(error.localizedDescription)
            }
        } catch {
            onError(error.localizedDescription)
        }
    }

    /// 用当前会话所属工作区刷新候选 Bot。
    func refreshWorkspaceAgents(workspaceId: String?, sessionId: String?) {
        Task { [weak self] in
            guard let self else { return }
            var resolvedWorkspaceId = workspaceId
            if resolvedWorkspaceId == nil, let id = sessionId,
               let detail = try? await self.repository.sessionDetail(id: id, limit: 1) {
                resolvedWorkspaceId = detail.session.workspaceId
            }
            if resolvedWorkspaceId == nil {
                resolvedWorkspaceId = (try? await self.repository.config())?.defaultWorkspaceId
            }
            guard let resolvedWorkspaceId else { return }
            self.state.workspaceAgents = (try? await self.agentRepository.listByWorkspace(
                workspaceId: resolvedWorkspaceId
            )) ?? []
        }
    }

    func loadWorkspaceAgents(workspaceId: String?, sessionId: String?) {
        guard let workspaceId else {
            refreshWorkspaceAgents(workspaceId: nil, sessionId: sessionId)
            return
        }
        Task { [weak self] in
            guard let self else { return }
            self.state.workspaceAgents = (try? await self.agentRepository.listByWorkspace(
                workspaceId: workspaceId
            )) ?? []
        }
    }

    func addSessionAgent(_ agentId: String, sessionId: String?, onError: @escaping (String) -> Void) {
        guard let id = sessionId else { return }
        Task { [weak self] in
            guard let self else { return }
            do {
                try await self.agentRepository.addToSession(sessionId: id, agentId: agentId)
                await self.refreshSessionAgents(sessionId: id, onError: onError)
            } catch let error as PabootError {
                if case .http(_, let apiError) = error, apiError?.code == "room_full" {
                    onError("房间已满，先移出一个 Bot 再加")
                } else {
                    onError(error.localizedDescription)
                }
            } catch {
                onError(error.localizedDescription)
            }
        }
    }

    func removeSessionAgent(_ agentId: String, sessionId: String?, onError: @escaping (String) -> Void) {
        guard let id = sessionId else { return }
        Task { [weak self] in
            guard let self else { return }
            do {
                try await self.agentRepository.removeFromSession(sessionId: id, agentId: agentId)
                await self.refreshSessionAgents(sessionId: id, onError: onError)
            } catch {
                onError(error.localizedDescription)
            }
        }
    }

    /// 重置某个 agent 在本会话的对话。
    func resetAgentContext(
        _ agentId: String,
        sessionId: String?,
        onDirectReset: @escaping () -> Void,
        onError: @escaping (String) -> Void
    ) {
        guard let id = sessionId else { return }
        Task { [weak self] in
            guard let self else { return }
            do {
                try await self.agentRepository.resetContext(sessionId: id, agentId: agentId)
                if self.state.directAgentId == agentId {
                    onDirectReset()
                }
                await self.refreshSessionAgents(sessionId: id, onError: onError)
            } catch {
                onError(error.localizedDescription)
            }
        }
    }
}
