import Combine
import Foundation
import PabootClient
import PabootProtocol

/// Drives one chat transcript: history reconstruction, live SSE, reconnect, permissions.
@MainActor
final class ChatViewModel {
    struct State {
        var title = "新会话"
        var runtime = ""
        var messages: [ChatUiMessage] = []
        var streaming = false
        var reconnecting = false
        var loadingHistory = false
        var hasMoreHistory = false
        var loadingMoreHistory = false
        var loadMoreError: String?
        var historyPrependNonce = 0
        var permission: PendingPermission?
        var submittingPermissionId: String?
        var permissionError: String?
        var todos: [TodoItem] = []
        var contextUsage: ContextUsage?
        var error: String?
        var requiresReconnect = false
        var permissionMode = "auto"
        var memoryMode = "normal"
        /// Daemon-wide policy: when false, the UI must not offer bypass.
        var bypassAllowed = true
        var model: String?
        var modelParameters: [String: String] = [:]
        var models: [ModelOptionDto] = []
        /// 订阅额度；只有订阅套餐登录才有数值，API key 登录不占位。
        var quota: RuntimeQuotaDto?
        var sessionId: String?
        var runId: String?
        var attachments: [ChatAttachmentDraft] = []
        /// Voice transcription in flight: composer disables the mic meanwhile.
        var transcribing = false
        /// 会话成员（助手）。空 + `agentsSupported == false` 表示老 daemon：
        /// UI 不显示任何 agent 入口，而不是显示一个空面板。
        var sessionAgents: [SessionAgentDto] = []
        var agentsSupported = false
        /// 房间容量（含 leader）；老 daemon 不发，nil 时不做上限提示。
        var roomCapacity: RoomCapacityDto?
        /// 工作区里可被拉进会话的助手（添加成员时用）。
        var workspaceAgents: [AgentProfileDto] = []
        /// 非空表示 1:1 直连某个 Bot 的会话，界面不提供拉人 / @ 加 Bot 入口。
        var directAgentId: String?
        var directAgentName: String?
        /// 快捷输入（1:1 绑定 Bot，普通会话绑定当前会话）。
        var quickPrompts: [QuickPromptDto] = []
        var quickPromptsSupported = true
        var quickPromptSaving = false
        var quickPromptError: String?
        /// 转发结论目标会话。
        var forwardTargets: [SessionDto] = []
        var forwardTargetsLoading = false
        var forwardSubmitting = false
        var forwardError: String?
        var deletingSession = false
        /// 右上角会话概览面板条目与状态。
        var overviewItems: [SessionOverviewItemDto] = []
        var overviewLoading = false
        var overviewSaving = false
        var overviewOrganizing = false
        var overviewError: String?
    }

    @Published private(set) var state = State()

    private let repository: any ChatRepositoryProtocol
    private let asrRepository: any AsrRepositoryProtocol
    private let quickPromptRepository: QuickPromptRepository
    private let sessionRepository: SessionRepository
    private var sessionId: String?
    private var workspaceId: String?
    private var runtime: String?
    private let agentRepository: any AgentRepositoryProtocol

    private var roomStreamTask: Task<Void, Never>?
    private var roomStreamGeneration = 0
    private var roomCursor: Int64?
    private var turnSending = false
    private var sessionPurpose: String?
    private var historyTask: Task<Void, Never>?
    private var loadMoreTask: Task<Void, Never>?
    private var nextBeforeSeq: Int64?
    private var loadedOlderPages = false
    /// Session watch (`/api/sessions/:id/events`); independent of the room stream.
    private var sessionWatchTask: Task<Void, Never>?
    /// Server recency, to notice runs finished while disconnected.
    private var lastActiveAt: Int64?
    /// Runs already rendered (dedupe for work started on another device).
    private var knownRunIds: Set<String> = []
    private var permissionQueue: [PendingPermission] = []
    private var seenPermissionIds: Set<String> = []
    private var didStart = false
    private var quotaGeneration = 0

    init(
        sessionId: String?,
        workspaceId: String? = nil,
        runtime: String? = nil,
        permissionMode: String? = nil,
        title: String? = nil,
        repository: any ChatRepositoryProtocol = ChatRepository(),
        asrRepository: any AsrRepositoryProtocol = AsrRepository(),
        agentRepository: any AgentRepositoryProtocol = AgentRepository(),
        quickPromptRepository: QuickPromptRepository = QuickPromptRepository(),
        sessionRepository: SessionRepository = SessionRepository()
    ) {
        self.repository = repository
        self.asrRepository = asrRepository
        self.agentRepository = agentRepository
        self.quickPromptRepository = quickPromptRepository
        self.sessionRepository = sessionRepository
        self.sessionId = sessionId
        self.workspaceId = workspaceId
        self.runtime = runtime

        state.sessionId = sessionId
        state.runtime = runtime ?? ""
        state.permissionMode = permissionMode ?? "auto"
        state.title = title ?? (sessionId == nil ? "新会话" : "会话")
    }

    deinit {
        historyTask?.cancel()
        loadMoreTask?.cancel()
        sessionWatchTask?.cancel()
        roomStreamTask?.cancel()
    }

    var modelLabel: String {
        let activeOption: ModelOptionDto?
        if let model = state.model, !model.isEmpty {
            activeOption = state.models.first(where: { $0.id == model })
        } else {
            activeOption = state.models.first(where: { $0.isDefault }) ?? state.models.first
        }
        let name = activeOption?.label.isEmpty == false
            ? activeOption!.label
            : (activeOption?.id ?? state.model ?? "模型")
        let distinctProviders = Set(state.models.compactMap(Self.providerLabel(for:)))
        let providerPrefix = (distinctProviders.count >= 2 ? activeOption.flatMap(Self.providerLabel(for:)) : nil)
            .map { "\($0) · " } ?? ""
        if let param = activeOption?.parameters.first {
            let valueId = state.modelParameters[param.id] ?? param.defaultId
            if let valueId, !valueId.isEmpty {
                let valueLabel = param.values.first(where: { $0.id == valueId })?.label ?? valueId
                return "\(providerPrefix)\(name) \(valueLabel)"
            }
        }
        return "\(providerPrefix)\(name)"
    }

    static func providerLabel(for option: ModelOptionDto) -> String? {
        if let explicit = option.providerLabel?.trimmingCharacters(in: .whitespacesAndNewlines), !explicit.isEmpty {
            return explicit
        }
        guard let colon = option.id.firstIndex(of: ":"), colon > option.id.startIndex else {
            return nil
        }
        return String(option.id[..<colon])
    }

    /// 模型菜单里那行订阅额度（对齐桌面端 `quotaBadge` / Android `runtimeQuotaBadge`）。
    ///
    /// 只有订阅套餐（`billing == "subscription"` 且 `supported`）才给内容：自己填 API key
    /// 的 runtime 按 token 计费、没有滚动窗口，返回 nil，菜单里就不占位。
    static func quotaSummary(for quota: RuntimeQuotaDto?) -> String? {
        guard let quota, quota.billing == "subscription", quota.supported else { return nil }
        let windows = quota.windows.filter {
            $0.utilization.isFinite && (!$0.label.isEmpty || !$0.id.isEmpty)
        }
        guard !windows.isEmpty else { return nil }
        return windows
            .map { "\(windowLabel($0)) 剩 \(remainingPercent($0))%" }
            .joined(separator: " · ")
    }

    /// 额度的细节（套餐名 + 每个窗口的已用/剩余/重置时间），用于辅助说明文案。
    static func quotaDetail(for quota: RuntimeQuotaDto?, now: Date = Date()) -> String? {
        guard let quota, quota.billing == "subscription", quota.supported else { return nil }
        let windows = quota.windows.filter {
            $0.utilization.isFinite && (!$0.label.isEmpty || !$0.id.isEmpty)
        }
        guard !windows.isEmpty else { return nil }
        var lines: [String] = []
        if let plan = quota.planType, !plan.isEmpty { lines.append("套餐 \(plan)") }
        for window in windows {
            var line = "\(windowLabel(window))：已用 \(formatPercent(window.utilization))% · 剩 \(remainingPercent(window))%"
            let reset = resetCountdown(window.resetsAt, now: now)
            if !reset.isEmpty { line += " · \(reset)" }
            lines.append(line)
        }
        return lines.joined(separator: "\n")
    }

    /// 适合放进 `UIAction.subtitle` 的单行精简副标题（避免多行 `\n` 在 UIMenu 里被截断）。
    static func quotaMenuSubtitle(for quota: RuntimeQuotaDto?, now: Date = Date()) -> String? {
        guard let quota, quota.billing == "subscription", quota.supported else { return nil }
        let windows = quota.windows.filter {
            $0.utilization.isFinite && (!$0.label.isEmpty || !$0.id.isEmpty)
        }
        guard !windows.isEmpty else { return nil }
        var parts: [String] = []
        if let plan = quota.planType, !plan.isEmpty { parts.append("套餐 \(plan)") }
        for window in windows {
            let reset = resetCountdown(window.resetsAt, now: now)
            if !reset.isEmpty { parts.append("\(windowLabel(window)) \(reset)") }
        }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    private static func windowLabel(_ window: QuotaWindowDto) -> String {
        if !window.label.isEmpty { return window.label }
        if !window.id.isEmpty { return window.id }
        return "额度"
    }

    private static func remainingPercent(_ window: QuotaWindowDto) -> Int {
        max(0, min(100, Int((100.0 - window.utilization).rounded())))
    }

    private static func formatPercent(_ value: Double) -> String {
        value == value.rounded()
            ? String(Int(value.rounded()))
            : String(format: "%.1f", value)
    }

    /// `2 小时后重置` / `3 天后重置`；runtime 没给重置时间时为空串。
    static func resetCountdown(_ resetsAt: Int64?, now: Date = Date()) -> String {
        guard let resetsAt else { return "" }
        let delta = Double(resetsAt) / 1000.0 - now.timeIntervalSince1970
        if delta <= 0 { return "即将重置" }
        let minutes = Int((delta / 60.0).rounded())
        if minutes < 1 { return "即将重置" }
        if minutes < 60 { return "\(minutes) 分钟后重置" }
        let hours = Int((Double(minutes) / 60.0).rounded())
        if hours < 48 { return "\(hours) 小时后重置" }
        return "\(Int((Double(hours) / 24.0).rounded())) 天后重置"
    }

    func start() {
        guard !didStart else { return }
        didStart = true

        Task { await loadSecurityPolicy() }
        if let sessionId {
            historyTask = Task { await loadHistory(sessionId: sessionId) }
        } else {
            loadModels()
            refreshWorkspaceAgents()
        }
    }

    private func loadSecurityPolicy() async {
        do {
            let config = try await repository.config()
            state.bypassAllowed = config.bypassAllowed
            if !config.bypassAllowed && state.permissionMode == "bypass" {
                state.permissionMode = "auto"
            }
        } catch {
            // Older daemons may not expose the field; keep the local default.
        }
    }

    // MARK: - History

    private func loadHistory(
        sessionId: String,
        startWatch: Bool = true,
        preserveOlderPages: Bool = false
    ) async {
        let keepOlder = preserveOlderPages && loadedOlderPages
        if !keepOlder {
            loadMoreTask?.cancel()
            loadMoreTask = nil
            state.loadingHistory = true
            state.hasMoreHistory = false
            state.loadingMoreHistory = false
            state.loadMoreError = nil
            nextBeforeSeq = nil
            loadedOlderPages = false
        }
        defer {
            if !keepOlder {
                state.loadingHistory = false
            }
        }

        do {
            let detail = try await repository.sessionDetail(id: sessionId, limit: Self.chatHistoryPageSize)
            guard !Task.isCancelled else { return }
            let session = detail.session

            self.sessionId = session.id
            self.workspaceId = session.workspaceId ?? self.workspaceId
            self.runtime = session.runtime
            state.sessionId = session.id
            state.directAgentId = session.directAgentId
            state.directAgentName = session.directAgentName
            if session.directAgentId != nil, let directName = session.directAgentName, !directName.isEmpty {
                state.title = directName
            } else {
                state.title = session.title.flatMap { $0.isEmpty ? nil : $0 } ?? "会话"
            }
            state.runtime = session.runtime
            state.permissionMode = PermissionModeOptions.clamp(
                session.permissionMode,
                bypassAllowed: state.bypassAllowed
            )
            state.memoryMode = session.memoryMode ?? "normal"
            state.model = session.model
            state.modelParameters = session.modelParameters ?? [:]
            sessionPurpose = session.purpose
            lastActiveAt = session.lastActiveAt
            if keepOlder {
                knownRunIds.formUnion(detail.runs.map(\.id))
            } else {
                knownRunIds = Set(detail.runs.map(\.id))
            }
            loadModels()
            // Await the roster: speaker labels are resolved while messages are
            // built, so a fire-and-forget fetch would leave them all unnamed.
            await refreshSessionAgents()
            loadWorkspaceAgents(workspaceId: session.workspaceId)
            loadQuickPrompts()
            loadSessionOverview(silent: true)

            let hasMoreFlag = detail.hasMore == true
            let rebuilt = await reconstructHistory(
                runs: detail.runs,
                rawMessages: detail.messages,
                suppressSyntheticTurnUsers: hasMoreFlag
            )
            guard !Task.isCancelled else { return }

            // Both `rebuilt.roomCursor` and `detail.roomSeq` are room event sequence numbers
            // (`events.room_seq` / `sessions.room_seq_floor`); taking max prevents replay after pruning.
            let mergedCursor = max(rebuilt.roomCursor ?? 0, detail.roomSeq ?? 0)
            roomCursor = mergedCursor > 0 ? mergedCursor : nil
            let mergedMessages = keepOlder
                ? mergeTailPageMessages(existing: state.messages, tail: rebuilt.messages)
                : nil
            if let mergedMessages {
                state.messages = mergedMessages
            } else {
                state.hasMoreHistory = hasMoreFlag
                nextBeforeSeq = detail.nextBeforeSeq
                loadedOlderPages = false
                state.messages = rebuilt.messages
            }
            state.todos = rebuilt.todos
            state.contextUsage = rebuilt.contextUsage
            state.streaming = state.messages.contains { $0.role == .assistant && !$0.done }

            openRoomStream(sessionId: session.id, after: roomCursor)
            if startWatch {
                startSessionWatch(sessionId: session.id)
            }
        } catch {
            guard !Task.isCancelled else { return }
            handleLoadError(error)
        }
    }

    /// Merges the freshly synced latest page onto the tail of an already-paginated
    /// transcript; returns `nil` when there is no overlap (>1 page arrived offline)
    /// so the caller resets to the fresh window instead of creating a silent gap.
    private func mergeTailPageMessages(
        existing: [ChatUiMessage],
        tail: [ChatUiMessage]
    ) -> [ChatUiMessage]? {
        guard !tail.isEmpty else { return existing }
        let tailIDs = Set(tail.map(\.id))
        let tailUserServerIDs = Set(tail.compactMap { $0.role == .user ? $0.serverMessageId : nil })
        let tailRunIDs = Set(tail.compactMap { $0.role == .assistant ? $0.runId : nil })
        guard let overlapIdx = existing.firstIndex(where: { msg in
            if tailIDs.contains(msg.id) { return true }
            if msg.role == .user, let mid = msg.serverMessageId, tailUserServerIDs.contains(mid) {
                return true
            }
            if msg.role == .assistant, let rid = msg.runId, tailRunIDs.contains(rid) {
                return true
            }
            return false
        }) else {
            return nil
        }
        let prefix = Array(existing[..<overlapIdx])
        return prefix.filter { !tailIDs.contains($0.id) } + tail
    }

    /// 向上翻页加载更早一页历史消息，保持顶部锚点与现有会话实时状态不变。
    func loadMoreHistory() {
        guard let sid = sessionId,
              let cursor = nextBeforeSeq,
              state.hasMoreHistory,
              !state.loadingMoreHistory,
              !state.loadingHistory else {
            return
        }
        state.loadingMoreHistory = true
        state.loadMoreError = nil
        loadMoreTask = Task { [weak self] in
            guard let self else { return }
            defer {
                if self.sessionId == sid {
                    self.state.loadingMoreHistory = false
                }
            }
            do {
                let page = try await self.repository.sessionMessages(
                    id: sid,
                    beforeSeq: cursor,
                    limit: Self.chatHistoryPageSize
                )
                guard !Task.isCancelled, self.sessionId == sid, self.nextBeforeSeq == cursor else { return }
                let rebuilt = await self.reconstructHistory(
                    runs: page.runs,
                    rawMessages: page.messages,
                    suppressSyntheticTurnUsers: page.hasMore
                )
                guard !Task.isCancelled, self.sessionId == sid, self.nextBeforeSeq == cursor else { return }

                let prependedRealUserTurns = Set(
                    rebuilt.messages.compactMap { msg in
                        (msg.role == .user && msg.serverMessageId != nil) ? msg.turnId : nil
                    }
                )
                let current = prependedRealUserTurns.isEmpty
                    ? self.state.messages
                    : self.state.messages.filter { msg in
                        !(msg.role == .user
                            && msg.serverMessageId == nil
                            && msg.turnId.map { prependedRealUserTurns.contains($0) } == true)
                    }
                let existingIDs = Set(current.map(\.id))
                let existingServerIDs = Set(current.compactMap { $0.role == .user ? $0.serverMessageId : nil })
                let existingRunIDs = Set(current.compactMap { $0.role == .assistant ? $0.runId : nil })
                let deduped = rebuilt.messages.filter { msg in
                    if existingIDs.contains(msg.id) { return false }
                    if msg.role == .user, let mid = msg.serverMessageId, existingServerIDs.contains(mid) {
                        return false
                    }
                    if msg.role == .assistant, let rid = msg.runId, existingRunIDs.contains(rid) {
                        return false
                    }
                    return true
                }
                self.knownRunIds.formUnion(page.runs.map(\.id))
                self.state.hasMoreHistory = page.hasMore
                self.nextBeforeSeq = page.nextBeforeSeq
                self.loadedOlderPages = true
                if !deduped.isEmpty || current.count != self.state.messages.count {
                    self.state.messages = deduped + current
                    if !deduped.isEmpty {
                        self.state.historyPrependNonce += 1
                    }
                }
            } catch {
                guard !Task.isCancelled, self.sessionId == sid, self.nextBeforeSeq == cursor else { return }
                self.state.loadMoreError = (error as? LocalizedError)?.errorDescription ?? "加载更早消息失败"
            }
        }
    }

    private func fetchRunEventsMap(targetRuns: [RunDto]) async -> [String: [SSEFrame]] {
        guard !targetRuns.isEmpty else { return [:] }
        var uniqueIds: [String] = []
        var seen = Set<String>()
        for run in targetRuns where seen.insert(run.id).inserted {
            uniqueIds.append(run.id)
        }

        var batchResult: [String: [SSEFrame]] = [:]
        var start = 0
        while start < uniqueIds.count {
            let end = min(start + Self.batchRunEventsChunk, uniqueIds.count)
            let chunk = Array(uniqueIds[start..<end])
            start = end
            if let byRun = try? await repository.runEventsBatch(runIds: chunk) {
                for id in chunk {
                    batchResult[id] = byRun[id] ?? []
                }
            }
        }
        return batchResult
    }

    private struct RebuiltHistory {
        let messages: [ChatUiMessage]
        let todos: [TodoItem]
        let contextUsage: ContextUsage?
        let roomCursor: Int64?
    }

    /// Rebuild the transcript from committed messages + per-run event replays,
    /// preserving freshly committed user messages, non-turn `/api/chat` runs,
    /// failed/empty room runs in turn order, and legacy run-less rows.
    private func reconstructHistory(
        runs inputRuns: [RunDto],
        rawMessages: [MessageDto],
        suppressSyntheticTurnUsers: Bool = false
    ) async -> RebuiltHistory {
        let runs = inputRuns.sorted { a, b in
            let ac = a.answerCommittedSeq ?? Int64.max
            let bc = b.answerCommittedSeq ?? Int64.max
            return ac != bc ? ac < bc : a.startedAt < b.startedAt
        }

        let eventsByRunId = await fetchRunEventsMap(targetRuns: runs)
        if Task.isCancelled { return RebuiltHistory(messages: [], todos: [], contextUsage: nil, roomCursor: nil) }

        var todos: [TodoItem] = []
        var context: ContextUsage?
        var cursor: Int64?
        var derivedByRunId: [String: ChatUiMessage] = [:]

        for run in runs {
            let active = run.status == "running"
            let frames = eventsByRunId[run.id]
            if frames == nil && !active { continue }
            var assistant = ChatUiMessage(
                id: "a-\(run.id)",
                role: .assistant,
                done: !active,
                runId: run.id,
                agentId: run.agentId,
                agentName: nameFor(run.agentId)
            )
            if let frames {
                for frame in frames {
                    if let rs = frame.roomSeq {
                        cursor = max(cursor ?? 0, rs)
                    }
                }
                for event in ChatEventReducer.coalesced(frames.map(\.event)) {
                    if case .permissionRequest = event { continue }
                    if case .userMessage = event { continue }
                    if case .toolUse(let tool) = event, tool.name == "TodoWrite" {
                        let parsed = parseTodos(tool.input)
                        if !parsed.isEmpty { todos = parsed }
                    }
                    if case .usage(let usage) = event, let tokens = usage.contextTokens {
                        context = ContextUsage(tokens: tokens, window: usage.contextWindow)
                    }
                    ChatEventReducer.apply(event, to: &assistant)
                }
            }
            if !active {
                ChatEventReducer.finalize(&assistant)
            }
            derivedByRunId[run.id] = assistant
        }

        let committedRows = rawMessages
            .filter {
                $0.committedSeq != nil && (
                    $0.role == "user" ||
                    $0.role == "assistant" ||
                    ($0.role == "system" && $0.content == Self.contextResetMarker)
                )
            }
            .sorted { ($0.committedSeq ?? 0) < ($1.committedSeq ?? 0) }

        var runByTurn: [String: RunDto] = [:]
        var runByTask: [String: RunDto] = [:]
        var runByAnswerSeq: [Int64: RunDto] = [:]
        for run in runs {
            if let tid = run.turnId, runByTurn[tid] == nil { runByTurn[tid] = run }
            if let taskId = run.taskId { runByTask[taskId] = run }
            if let seq = run.answerCommittedSeq { runByAnswerSeq[seq] = run }
        }

        var committedRunIds = Set<String>()
        var matchedRunByRowIndex: [Int: RunDto] = [:]
        var lastCommittedAssistantIndexByTurn: [String: Int] = [:]
        for (idx, row) in committedRows.enumerated() where row.role == "assistant" {
            let run = row.taskId.flatMap { runByTask[$0] }
                ?? row.committedSeq.flatMap { runByAnswerSeq[$0] }
                ?? row.turnId.flatMap { tid in
                    runs
                        .filter { candidate in
                            !committedRunIds.contains(candidate.id)
                                && candidate.turnId == tid
                                && (row.agentId == nil || candidate.agentId == row.agentId)
                        }
                        .min {
                            abs(($0.endedAt ?? $0.startedAt) - row.createdAt)
                                < abs(($1.endedAt ?? $1.startedAt) - row.createdAt)
                        }
                }
            if let run {
                committedRunIds.insert(run.id)
                matchedRunByRowIndex[idx] = run
                if let tid = run.turnId { lastCommittedAssistantIndexByTurn[tid] = idx }
            } else if let tid = row.turnId {
                lastCommittedAssistantIndexByTurn[tid] = idx
            }
        }

        var uncommittedRunsByTurn: [String: [RunDto]] = [:]
        for run in runs {
            guard let tid = run.turnId, !committedRunIds.contains(run.id) else { continue }
            uncommittedRunsByTurn[tid, default: []].append(run)
        }

        var claimedRuns = Set<String>()
        var renderedTurns = Set<String>()
        var renderedRuns = Set<String>()
        var timeline: [(at: Int64, items: [ChatUiMessage])] = []

        func flushTurnRuns(_ turnId: String, into target: inout [ChatUiMessage]) {
            guard let extras = uncommittedRunsByTurn[turnId] else { return }
            for extra in extras where renderedRuns.insert(extra.id).inserted {
                target.append(
                    derivedByRunId[extra.id] ?? ChatUiMessage(
                        id: "a-\(extra.id)",
                        role: .assistant,
                        done: extra.status != "running",
                        runId: extra.id,
                        agentId: extra.agentId,
                        agentName: nameFor(extra.agentId)
                    )
                )
            }
        }

        for (idx, row) in committedRows.enumerated() {
            if row.role == "system", row.content == Self.contextResetMarker {
                timeline.append((
                    row.createdAt,
                    [
                        ChatUiMessage(
                            id: row.id > 0 ? "sys-\(row.id)" : "sys-\(idx)",
                            role: .divider,
                            text: "上下文已清空",
                            serverMessageId: row.id > 0 ? row.id : nil
                        )
                    ]
                ))
            } else if row.role == "user" {
                let candidate: RunDto? = row.turnId.flatMap { runByTurn[$0] } ?? runs
                    .filter { r in
                        !claimedRuns.contains(r.id)
                            && r.turnId != nil
                            && !renderedTurns.contains(r.turnId!)
                            && r.prompt == row.content
                    }
                    .min { abs($0.startedAt - row.createdAt) < abs($1.startedAt - row.createdAt) }
                let turnId = row.turnId ?? candidate?.turnId
                if let candidate { claimedRuns.insert(candidate.id) }
                if let turnId { renderedTurns.insert(turnId) }
                var items: [ChatUiMessage] = [
                    ChatUiMessage(
                        id: row.id > 0 ? "server-u-\(row.id)" : "u-\(UUID().uuidString)",
                        role: .user,
                        text: row.content,
                        sentAt: row.createdAt,
                        attachmentIds: candidate?.attachmentIds ?? [],
                        turnId: turnId,
                        serverMessageId: row.id > 0 ? row.id : nil
                    )
                ]
                if let turnId, lastCommittedAssistantIndexByTurn[turnId] == nil {
                    flushTurnRuns(turnId, into: &items)
                }
                timeline.append((row.createdAt, items))
            } else {
                let run = matchedRunByRowIndex[idx]
                var items: [ChatUiMessage] = []
                if let run {
                    renderedRuns.insert(run.id)
                    if let tid = run.turnId { renderedTurns.insert(tid) }
                    items.append(
                        derivedByRunId[run.id] ?? ChatUiMessage(
                            id: "a-\(run.id)",
                            role: .assistant,
                            blocks: row.content.isEmpty ? [] : [.text(row.content)],
                            done: true,
                            runId: run.id,
                            agentId: row.agentId ?? run.agentId,
                            agentName: nameFor(row.agentId ?? run.agentId)
                        )
                    )
                } else {
                    items.append(
                        ChatUiMessage(
                            id: "m-\(row.id > 0 ? String(row.id) : UUID().uuidString)",
                            role: .assistant,
                            blocks: row.content.isEmpty ? [] : [.text(row.content)],
                            done: true,
                            agentId: row.agentId,
                            agentName: nameFor(row.agentId)
                        )
                    )
                }
                if let tid = run?.turnId ?? row.turnId, lastCommittedAssistantIndexByTurn[tid] == idx {
                    flushTurnRuns(tid, into: &items)
                }
                timeline.append((row.createdAt, items))
            }
        }

        // When older pages exist (`suppressSyntheticTurnUsers`), never fabricate
        // a synthetic user bubble for a `turnId` whose real user row sits in an older page.
        for run in runs {
            var items: [ChatUiMessage] = []
            if let tid = run.turnId {
                if !suppressSyntheticTurnUsers, renderedTurns.insert(tid).inserted {
                    items.append(
                        ChatUiMessage(
                            id: "u-\(run.id)",
                            role: .user,
                            text: run.prompt,
                            sentAt: run.startedAt,
                            attachmentIds: run.attachmentIds,
                            turnId: tid,
                            runId: run.id
                        )
                    )
                }
            } else if !renderedRuns.contains(run.id) {
                items.append(
                    ChatUiMessage(
                        id: "u-\(run.id)",
                        role: .user,
                        text: run.prompt,
                        sentAt: run.startedAt,
                        attachmentIds: run.attachmentIds,
                        runId: run.id
                    )
                )
            }
            if renderedRuns.insert(run.id).inserted {
                items.append(
                    derivedByRunId[run.id] ?? ChatUiMessage(
                        id: "a-\(run.id)",
                        role: .assistant,
                        done: run.status != "running",
                        runId: run.id,
                        agentId: run.agentId,
                        agentName: nameFor(run.agentId)
                    )
                )
            }
            if !items.isEmpty {
                if let insertAt = timeline.firstIndex(where: { $0.at > run.startedAt }) {
                    timeline.insert((run.startedAt, items), at: insertAt)
                } else {
                    timeline.append((run.startedAt, items))
                }
            }
        }

        var messages = timeline.flatMap(\.items)
        if messages.isEmpty && !rawMessages.isEmpty {
            messages = rawMessages.enumerated().compactMap { index, message in
                if message.role == "system" {
                    guard message.content == Self.contextResetMarker else { return nil }
                    return ChatUiMessage(
                        id: message.id > 0 ? "sys-\(message.id)" : "m-\(index)",
                        role: .divider,
                        text: "上下文已清空",
                        serverMessageId: message.id > 0 ? message.id : nil
                    )
                }
                if message.role == "user" {
                    return ChatUiMessage(
                        id: message.id > 0 ? "server-u-\(message.id)" : "m-\(index)",
                        role: .user,
                        text: message.content,
                        sentAt: message.createdAt,
                        serverMessageId: message.id > 0 ? message.id : nil
                    )
                }
                return ChatUiMessage(
                    id: "m-\(index)",
                    role: .assistant,
                    blocks: message.content.isEmpty ? [] : [.text(message.content)],
                    done: true,
                    agentId: message.agentId,
                    agentName: nameFor(message.agentId)
                )
            }
        }
        return RebuiltHistory(messages: messages, todos: todos, contextUsage: context, roomCursor: cursor)
    }

    private func handleLoadError(_ error: Error) {
        if let error = error as? DaemonRepositoryError {
            switch error {
            case .unauthorized, .notConnected:
                state.requiresReconnect = true
                state.error = error.errorDescription
            case .unsupported:
                state.error = error.errorDescription
            case .failed(let message):
                state.error = message
            }
        } else {
            state.error = error.localizedDescription
        }
    }

    // MARK: - Sending

    func attachImage(_ imageData: Data, contentType: String, previewData: Data) {
        guard state.attachments.count < 8 else { return }
        let localId = UUID().uuidString
        state.attachments.append(
            ChatAttachmentDraft(
                id: localId,
                previewData: previewData,
                uploading: true
            )
        )
        Task { [weak self, repository] in
            do {
                let dto = try await repository.uploadAttachment(
                    data: imageData,
                    contentType: contentType
                )
                guard let self, let index = self.state.attachments.firstIndex(where: { $0.id == localId }) else {
                    return
                }
                self.state.attachments[index].remoteId = dto.id
                self.state.attachments[index].uploading = false
            } catch {
                guard let self, let index = self.state.attachments.firstIndex(where: { $0.id == localId }) else {
                    return
                }
                self.state.attachments[index].uploading = false
                self.state.attachments[index].error = error.localizedDescription
            }
        }
    }

    func removeAttachment(id: String) {
        state.attachments.removeAll { $0.id == id }
    }

    func attachmentData(id: String) async -> Data? {
        try? await repository.attachmentData(id: id)
    }

    /// Voice → text only. The caller appends the result to the composer; this
    /// never sends a message on the user's behalf.
    func transcribeAudio(_ data: Data) async throws -> String {
        state.transcribing = true
        defer { state.transcribing = false }
        return try await asrRepository.transcribeAudio(data)
    }

    func send(_ text: String, mentions: [String] = []) {
        let uploaded = state.attachments.compactMap(\.remoteId)
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let prompt = trimmed.isEmpty
            ? (uploaded.isEmpty ? "" : "请查看这些图片。")
            : trimmed
        guard
            !prompt.isEmpty,
            !turnSending,
            !state.loadingHistory,
            !state.attachments.contains(where: { $0.uploading })
        else { return }
        let resolvedMentions: [String]
        if state.directAgentId != nil {
            // 1:1 Bot 会话禁止 @ 拉其他人，避免正文里的 @ 触发 daemon 409。
            resolvedMentions = []
        } else if mentions.isEmpty {
            var seen = Set<String>()
            var allAgents: [(id: String, name: String)] = []
            for agent in state.sessionAgents where seen.insert(agent.id).inserted {
                allAgents.append((agent.id, agent.name))
            }
            for agent in state.workspaceAgents where agent.enabled && seen.insert(agent.id).inserted {
                allAgents.append((agent.id, agent.name))
            }
            resolvedMentions = extractMentionedAgentIds(in: prompt, agents: allAgents)
        } else {
            resolvedMentions = mentions
        }

        if state.sessionId == nil, state.title == "新会话" {
            state.title = String(prompt.prefix(60))
        }

        let commandId = UUID().uuidString
        state.messages.append(
            ChatUiMessage(
                id: "u-\(UUID().uuidString)",
                role: .user,
                text: prompt,
                sentAt: Int64(Date().timeIntervalSince1970 * 1000),
                attachmentIds: uploaded,
                commandId: commandId
            )
        )
        state.error = nil
        state.streaming = true
        state.attachments = []
        turnSending = true

        let existingSessionId = state.sessionId
        let model = existingSessionId == nil ? state.model : nil
        let modelParameters = existingSessionId == nil && !state.modelParameters.isEmpty ? state.modelParameters : nil
        let selectedRuntime = existingSessionId == nil ? runtime : nil
        let selectedPermissionMode = existingSessionId == nil ? state.permissionMode : nil
        let selectedWorkspaceId = existingSessionId == nil ? workspaceId : nil

        Task { [weak self] in
            guard let self else { return }
            defer { self.turnSending = false }
            do {
                var targetSessionId = existingSessionId
                if targetSessionId == nil {
                    let created = try await self.repository.createSession(
                        CreateSessionRequest(
                            workspaceId: selectedWorkspaceId,
                            runtime: selectedRuntime,
                            permissionMode: selectedPermissionMode,
                            model: model,
                            modelParameters: modelParameters,
                            title: prompt,
                            prompt: prompt,
                            mentions: resolvedMentions.isEmpty ? nil : resolvedMentions,
                            commandId: commandId,
                            attachmentIds: uploaded.isEmpty ? nil : uploaded
                        )
                    )
                    let session = created.session
                    targetSessionId = session.id
                    self.sessionId = session.id
                    self.runtime = session.runtime
                    self.sessionPurpose = session.purpose
                    self.state.sessionId = session.id
                    if let title = session.title, !title.isEmpty { self.state.title = title }
                    if !session.runtime.isEmpty { self.state.runtime = session.runtime }
                    self.state.permissionMode = PermissionModeOptions.clamp(
                        session.permissionMode,
                        bypassAllowed: self.state.bypassAllowed
                    )
                    self.state.memoryMode = session.memoryMode ?? "normal"
                    self.state.model = session.model
                    self.state.modelParameters = session.modelParameters ?? [:]
                    self.startSessionWatch(sessionId: session.id)
                    Task { await self.refreshSessionAgents() }
                    self.loadSessionOverview(silent: true)

                    if let firstTurn = created.turn {
                        self.stampTurnOnUserBubble(commandId: commandId, turnId: firstTurn.turnId)
                        if let notice = self.describeDropped(firstTurn.dropped) {
                            self.state.error = notice
                        }
                        self.roomCursor = 0
                        self.openRoomStream(sessionId: session.id, after: 0)
                        return
                    }
                }

                guard let sid = targetSessionId else { return }
                self.openRoomStream(sessionId: sid, after: self.roomCursor)
                let dispatched = try await self.repository.createTurn(
                    sessionId: sid,
                    request: CreateTurnRequest(
                        prompt: prompt,
                        mentions: resolvedMentions.isEmpty ? nil : resolvedMentions,
                        commandId: commandId,
                        attachmentIds: uploaded.isEmpty ? nil : uploaded
                    )
                )
                self.stampTurnOnUserBubble(commandId: commandId, turnId: dispatched.turnId)
                if let notice = self.describeDropped(dispatched.dropped) {
                    self.state.error = notice
                }
            } catch {
                self.handleLoadError(error)
                self.state.streaming = self.hasActiveAssistant()
            }
        }
    }

    private func stampTurnOnUserBubble(commandId: String, turnId: String) {
        guard !turnId.isEmpty else { return }
        let hasOptimistic = state.messages.contains { $0.role == .user && $0.commandId == commandId }
        state.messages = state.messages.compactMap { message in
            if message.role == .user, message.commandId == commandId {
                var copy = message
                copy.turnId = turnId
                return copy
            }
            if hasOptimistic,
               message.role == .user,
               message.turnId == turnId,
               message.serverMessageId == nil,
               message.commandId != commandId {
                return nil
            }
            return message
        }
    }

    private func hasActiveAssistant() -> Bool {
        state.messages.contains { $0.role == .assistant && !$0.done }
    }

    private func extractMentionedAgentIds(in text: String, agents: [(id: String, name: String)]) -> [String] {
        guard !agents.isEmpty, text.contains("@") else { return [] }
        var ids: [String] = []
        var seen = Set<String>()
        for agent in agents {
            let needle = "@\(agent.name)"
            var searchStart = text.startIndex
            while let range = text.range(of: needle, range: searchStart..<text.endIndex) {
                let prevOk: Bool = {
                    guard range.lowerBound > text.startIndex else { return true }
                    let prev = text[text.index(before: range.lowerBound)]
                    return !prev.isLetter && !prev.isNumber && prev != "_"
                }()
                let nextOk: Bool = {
                    guard range.upperBound < text.endIndex else { return true }
                    let next = text[range.upperBound]
                    return !next.isLetter && !next.isNumber && next != "_"
                }()
                if prevOk && nextOk {
                    if seen.insert(agent.id).inserted { ids.append(agent.id) }
                    break
                }
                searchStart = range.upperBound
            }
        }
        return ids
    }

    private func describeDropped(_ dropped: [TurnDroppedAgentDto]) -> String? {
        guard !dropped.isEmpty else { return nil }
        let details = dropped.map { item -> String in
            let reason: String
            switch item.reason {
            case "room_full": reason = "房间已满"
            case "disabled": reason = "已停用"
            case "offline": reason = "不在线"
            case "writable_limit": reason = "已有可写 Bot"
            default: reason = item.reason
            }
            return reason.isEmpty ? item.name : "\(item.name)（\(reason)）"
        }.joined(separator: "、")
        return "未发给 \(details)"
    }

    private func openRoomStream(sessionId: String, after: Int64? = nil) {
        if roomStreamTask != nil && self.sessionId == sessionId { return }
        roomStreamTask?.cancel()
        roomStreamGeneration += 1
        let generation = roomStreamGeneration
        let repository = self.repository

        roomStreamTask = Task { [weak self] in
            var attempt = 0
            var cursor = after
            while !Task.isCancelled {
                guard self?.sessionId == sessionId, self?.roomStreamGeneration == generation else { return }
                var reached = false
                var fatal = false
                do {
                    for try await frame in repository.roomStream(sessionId: sessionId, after: cursor) {
                        if Task.isCancelled { return }
                        guard let self, self.roomStreamGeneration == generation else { return }
                        reached = true
                        if self.state.reconnecting { self.state.reconnecting = false }
                        if let rs = frame.roomSeq {
                            cursor = max(cursor ?? 0, rs)
                            self.roomCursor = max(self.roomCursor ?? 0, rs)
                        }
                        self.handleRoomFrame(sessionId: sessionId, frame: frame)
                    }
                } catch {
                    if Task.isCancelled || self?.roomStreamGeneration != generation { return }
                    if let pabootError = error as? PabootError,
                       case .http(let status, _) = pabootError,
                       status == 401 || status == 403 || status == 404 {
                        fatal = true
                    }
                }
                guard !Task.isCancelled, !fatal,
                      self?.sessionId == sessionId, self?.roomStreamGeneration == generation else {
                    break
                }
                attempt = reached ? 0 : attempt + 1
                if self?.state.streaming == true { self?.state.reconnecting = true }
                let seconds = min(10, 1 << min(attempt, 4))
                try? await Task.sleep(nanoseconds: UInt64(seconds) * 1_000_000_000)
                guard self != nil else { return }
                cursor = self?.roomCursor ?? cursor
            }
            if let self, self.roomStreamGeneration == generation {
                self.roomStreamTask = nil
                self.state.reconnecting = false
            }
        }
    }

    private func closeRoomStream() {
        roomStreamGeneration += 1
        roomStreamTask?.cancel()
        roomStreamTask = nil
        state.reconnecting = false
    }

    private func handleRoomFrame(sessionId: String, frame: SSEFrame) {
        let event = frame.event
        if case .userMessage(let user) = event {
            reconcileUserMessage(user)
            return
        }
        if case .permissionRequest(let request) = event {
            if let idx = state.messages.lastIndex(where: { $0.role == .assistant && $0.runId == frame.runId }) {
                var assistant = state.messages[idx]
                ChatEventReducer.endThinking(&assistant)
                state.messages[idx] = assistant
            }
            handlePermissionRequest(request, runId: frame.runId)
            return
        }
        if case .status(let status) = event {
            if let id = status.sessionId, !id.isEmpty, self.sessionId == nil {
                self.sessionId = id
                state.sessionId = id
            }
        }
        guard !frame.runId.isEmpty else { return }
        knownRunIds.insert(frame.runId)

        let terminal = ChatEventReducer.isTerminal(event)
        if !terminal {
            state.runId = frame.runId
            state.streaming = true
            RunNotifications.shared.watch(runId: frame.runId, sessionId: sessionId, title: state.title)
            if AppRouter.shared.isViewingSession(sessionId) { RunNotifications.shared.clearSession(sessionId) }
        }
        if case .usage(let usage) = event, let tokens = usage.contextTokens {
            state.contextUsage = ContextUsage(tokens: tokens, window: usage.contextWindow)
        }
        if case .toolUse(let tool) = event, tool.name == "TodoWrite" {
            let parsed = parseTodos(tool.input)
            if !parsed.isEmpty { state.todos = parsed }
        }

        let index: Int
        if let existing = state.messages.lastIndex(where: { $0.role == .assistant && $0.runId == frame.runId }) {
            index = existing
        } else {
            state.messages.append(
                ChatUiMessage(
                    id: "a-\(frame.runId)",
                    role: .assistant,
                    done: false,
                    runId: frame.runId,
                    agentId: frame.agentId,
                    agentName: nameFor(frame.agentId)
                )
            )
            index = state.messages.count - 1
        }
        var assistant = state.messages[index]
        if let agentId = frame.agentId, assistant.agentId == nil {
            assistant.agentId = agentId
            assistant.agentName = nameFor(agentId)
        }
        ChatEventReducer.apply(event, to: &assistant)
        if terminal {
            if case .status(let status) = event, status.label == "succeeded" {
                assistant.error = nil
            }
            ChatEventReducer.finalize(&assistant)
        }
        state.messages[index] = assistant

        if terminal {
            let stillRunning = hasActiveAssistant()
            state.streaming = stillRunning
            if !stillRunning { state.runId = nil }
        }
    }

    private func reconcileUserMessage(_ event: NormalizedEvent.UserMessage) {
        func matches(_ message: ChatUiMessage) -> Bool {
            guard message.role == .user else { return false }
            if event.messageId > 0 && message.serverMessageId == event.messageId { return true }
            if let tid = event.turnId, message.turnId == tid { return true }
            if let rid = event.runId, message.runId == rid { return true }
            if let cid = event.commandId, message.commandId == cid { return true }
            return false
        }

        if let idx = state.messages.firstIndex(where: matches) {
            let existing = state.messages[idx]
            let reconciled = ChatUiMessage(
                id: existing.id,
                role: .user,
                text: event.text,
                sentAt: event.createdAt > 0 ? event.createdAt : existing.sentAt,
                attachmentIds: event.attachmentIds.isEmpty ? existing.attachmentIds : event.attachmentIds,
                turnId: event.turnId ?? existing.turnId,
                runId: event.runId ?? existing.runId,
                commandId: event.commandId ?? existing.commandId,
                serverMessageId: event.messageId > 0 ? event.messageId : existing.serverMessageId
            )
            state.messages = state.messages.enumerated().compactMap { at, msg in
                if at == idx { return reconciled }
                return matches(msg) ? nil : msg
            }
        } else {
            state.messages.append(
                ChatUiMessage(
                    id: event.messageId > 0 ? "server-u-\(event.messageId)" : "u-\(UUID().uuidString)",
                    role: .user,
                    text: event.text,
                    sentAt: event.createdAt,
                    attachmentIds: event.attachmentIds,
                    turnId: event.turnId,
                    runId: event.runId,
                    commandId: event.commandId,
                    serverMessageId: event.messageId > 0 ? event.messageId : nil
                )
            )
        }
    }

    func stop() {
        let sid = sessionId
        let runId = state.runId

        state.messages = state.messages.map { message in
            guard message.role == .assistant, !message.done else { return message }
            var copy = message
            ChatEventReducer.finalize(&copy)
            return copy
        }
        state.streaming = false
        state.reconnecting = false
        state.runId = nil
        state.permission = nil
        state.permissionError = nil
        permissionQueue.removeAll()
        seenPermissionIds.removeAll()

        Task {
            if let sid {
                try? await repository.cancelSession(id: sid)
            } else if let runId {
                try? await repository.cancelRun(id: runId)
            }
        }
    }

    /// Close the local stream but leave the run alone (the daemon keeps it running).
    func detach() {
        historyTask?.cancel()
        historyTask = nil
        loadMoreTask?.cancel()
        loadMoreTask = nil
        sessionWatchTask?.cancel()
        sessionWatchTask = nil
        closeRoomStream()
        state.streaming = false
        state.reconnecting = false
    }

    // MARK: - Session watch

    /// Watch for runs started on another device and for title changes. The
    /// daemon answers every connection with a `state` snapshot, so a reconnect
    /// never needs a cursor.
    private func startSessionWatch(sessionId: String) {
        sessionWatchTask?.cancel()
        let repository = self.repository
        sessionWatchTask = Task { [weak self] in
            var attempt = 0
            while !Task.isCancelled {
                guard self?.sessionId == sessionId else { return }
                var reached = false
                var fatal = false
                do {
                    for try await event in repository.sessionEvents(sessionId: sessionId) {
                        if Task.isCancelled { return }
                        guard let self, self.sessionId == sessionId else { return }
                        reached = true
                        self.applySessionEvent(event)
                    }
                } catch {
                    if Task.isCancelled { return }
                    if let pabootError = error as? PabootError,
                       case .http(let status, _) = pabootError,
                       status == 401 || status == 403 || status == 404 {
                        fatal = true
                    }
                }
                guard !Task.isCancelled, !fatal, self?.sessionId == sessionId else { return }
                attempt = reached ? 0 : attempt + 1
                let seconds = min(10, 1 << min(attempt, 4))
                try? await Task.sleep(nanoseconds: UInt64(seconds) * 1_000_000_000)
            }
        }
    }

    private func applySessionEvent(_ event: SessionEventDto) {
        guard let sid = sessionId else { return }
        switch event {
        case .state(let session):
            guard session.id == sid else { return }
            if let title = session.title, !title.isEmpty { state.title = title }
            // The room stream already owns the live transcript.
            guard roomStreamTask == nil, !state.streaming else { return }
            let stale = lastActiveAt == nil || session.lastActiveAt > (lastActiveAt ?? 0)
            if session.runningRunId != nil || stale {
                Task { [weak self] in
                    await self?.loadHistory(sessionId: sid, startWatch: false, preserveOlderPages: true)
                }
            }
        case .sessionUpdated(let eventSessionId, let title):
            if eventSessionId == sid, let title, !title.isEmpty {
                state.title = title
            }
        case .runStarted(let eventSessionId, let run):
            guard eventSessionId == sid, !state.loadingHistory else { return }
            if sessionPurpose != "cabinet", run.taskSource != "panel", run.taskSource != "summon" {
                reconcileRunStartedUser(run)
            }
            if roomStreamTask == nil {
                openRoomStream(sessionId: sid, after: roomCursor)
            }
        case .runFinished(let eventSessionId, _):
            guard eventSessionId == sid, !state.loadingHistory else { return }
            if roomStreamTask == nil {
                Task { [weak self] in
                    await self?.loadHistory(sessionId: sid, startWatch: false, preserveOlderPages: true)
                }
            }
        case .panelUpdated:
            break
        case .membersChanged(let eventSessionId):
            if eventSessionId == sid {
                Task { [weak self] in
                    await self?.refreshSessionAgents()
                }
            }
        case .overviewUpdated(let eventSessionId, let items):
            if eventSessionId == sid {
                state.overviewItems = items
            }
        case .unknown:
            break
        }
    }

    private func reconcileRunStartedUser(_ run: SessionEventDto.RunBrief) {
        let turnId = run.turnId
        let exists = state.messages.contains { message in
            message.role == .user
                && ((turnId != nil && message.turnId == turnId) || message.runId == run.id)
        }
        if exists { return }

        if let localIdx = state.messages.lastIndex(where: { message in
            message.role == .user
                && message.turnId == nil
                && message.serverMessageId == nil
                && message.runId == nil
                && message.text == run.prompt
        }) {
            var copy = state.messages[localIdx]
            if let turnId {
                copy.turnId = turnId
            } else {
                copy.runId = run.id
            }
            state.messages[localIdx] = copy
            return
        }

        state.messages.append(
            ChatUiMessage(
                id: turnId.map { "turn-u-\($0)" } ?? "run-u-\(run.id)",
                role: .user,
                text: run.prompt,
                sentAt: run.startedAt,
                attachmentIds: run.attachmentIds,
                turnId: turnId,
                runId: turnId == nil ? run.id : nil
            )
        )
    }

    private func handlePermissionRequest(
        _ request: NormalizedEvent.PermissionRequest,
        runId: String
    ) {
        let status = request.status ?? "pending"

        if status == "pending" {
            guard !seenPermissionIds.contains(request.permissionId) else { return }
            seenPermissionIds.insert(request.permissionId)

            let pending = PendingPermission(
                permissionId: request.permissionId,
                runId: runId,
                toolName: request.toolName,
                toolInput: request.toolInput,
                status: status
            )
            if state.permission == nil {
                state.permission = pending
            } else {
                permissionQueue.append(pending)
            }
        } else {
            dismissPermission(id: request.permissionId)
        }
    }

    private func dismissPermission(id: String) {
        // Both the decision response and SSE resolution may arrive, in either order.
        // Remember resolved IDs so a stale pending replay cannot resurrect them.
        seenPermissionIds.insert(id)
        permissionQueue.removeAll { $0.permissionId == id }
        guard state.permission?.permissionId == id else { return }
        state.permissionError = nil
        state.permission = permissionQueue.isEmpty ? nil : permissionQueue.removeFirst()
    }

    private func friendlyMessage(_ error: Error?, hasRun: Bool) -> String {
        if let error = error as? DaemonRepositoryError {
            return error.errorDescription ?? error.localizedDescription
        }
        if let error = error as? PabootError {
            return error.errorDescription ?? error.localizedDescription
        }
        if let error {
            return error.localizedDescription
        }
        return hasRun ? "连接已断开" : "请求未送达，请重新发送"
    }

    // MARK: - Permissions / questions

    func decidePermission(_ decision: String, permissionId: String, response: JSONValue? = nil) {
        guard let permission = state.permission,
              permission.permissionId == permissionId,
              state.submittingPermissionId != permissionId else { return }
        state.submittingPermissionId = permissionId
        state.permissionError = nil

        Task {
            defer {
                if state.submittingPermissionId == permissionId {
                    state.submittingPermissionId = nil
                }
            }
            do {
                try await repository.decidePermission(
                    id: permission.permissionId,
                    decision: decision,
                    response: response
                )
                dismissPermission(id: permissionId)
            } catch {
                guard state.permission?.permissionId == permissionId else { return }
                let message = (error as? LocalizedError)?.errorDescription
                    ?? error.localizedDescription
                if permission.toolName == "UserInput" {
                    state.permissionError = message
                } else {
                    state.error = message
                }
            }
        }
    }

    func answerQuestion(
        toolUseId: String,
        answerText: String,
        answers: [String: [String]]
    ) {
        let answer = answerText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !answer.isEmpty else { return }
        guard let question = findQuestion(toolUseId) else { return }

        // Blocking questions (builtin / Codex): structured answers go through the
        // permission endpoint and the same run continues with the tool result.
        if let permissionId = question.permissionId {
            guard !question.answered else { return }
            // Store the picks locally too: a live block comes from an event that
            // carries no answer, so without this the card stays blank until the
            // session is reloaded from persisted events.
            markQuestionAnswered(toolUseId, answered: true, answers: answers)
            let payload = answers.mapValues { labels in
                JSONValue.object(["answers": .array(labels.map(JSONValue.string))])
            }
            Task {
                do {
                    try await repository.decidePermission(
                        id: permissionId,
                        decision: "allow",
                        response: .object(["answers": .object(payload)])
                    )
                } catch {
                    markQuestionAnswered(toolUseId, answered: false)
                    state.error = friendlyMessage(error, hasRun: false)
                }
            }
            return
        }

        // Claude and other headless runtimes cannot block: the answer only
        // reaches the model as the next message, after the turn ends.
        guard !state.streaming else { return }
        markQuestionAnswered(toolUseId, answered: true)
        send(answer)
    }

    private func findQuestion(_ toolUseId: String) -> QuestionBlock? {
        for message in state.messages where message.role == .assistant {
            for block in message.blocks {
                if case .question(let question) = block, question.toolUseId == toolUseId {
                    return question
                }
            }
        }
        return nil
    }

    private func markQuestionAnswered(
        _ toolUseId: String,
        answered: Bool,
        answers: [String: [String]]? = nil
    ) {
        for messageIndex in state.messages.indices
        where state.messages[messageIndex].role == .assistant {
            for blockIndex in state.messages[messageIndex].blocks.indices {
                guard case .question(var question) = state.messages[messageIndex].blocks[blockIndex],
                      question.toolUseId == toolUseId else {
                    continue
                }
                question.answered = answered
                if let answers { question.answers = answers }
                state.messages[messageIndex].blocks[blockIndex] = .question(question)
            }
        }
    }

    // MARK: - Session settings

    func setPermissionMode(_ mode: String) {
        let mode = PermissionModeOptions.clamp(mode, bypassAllowed: state.bypassAllowed)
        guard mode != state.permissionMode else { return }
        state.permissionMode = mode

        guard let sessionId else { return }
        Task {
            do {
                try await repository.updatePermissionMode(sessionId: sessionId, mode: mode)
            } catch {
                state.error = (error as? LocalizedError)?.errorDescription
                    ?? error.localizedDescription
            }
        }
    }

    func setMemoryMode(_ mode: String) {
        guard ["normal", "no_injection", "off"].contains(mode) else { return }
        guard mode != state.memoryMode else { return }
        state.memoryMode = mode
        guard let sessionId else { return }
        Task {
            do {
                try await repository.updateMemoryMode(sessionId: sessionId, mode: mode)
            } catch {
                state.error = (error as? LocalizedError)?.errorDescription
                    ?? error.localizedDescription
            }
        }
    }

    /// Applied after the permission sheet PATCHes the mode, so the header menu stays in sync
    /// without sending a second request.
    func applyPermissionMode(_ mode: String) {
        state.permissionMode = PermissionModeOptions.clamp(
            mode,
            bypassAllowed: state.bypassAllowed
        )
    }

    private func filterCompatibleParameters(
        for model: String?,
        current: [String: String]
    ) -> [String: String] {
        guard let supported = state.models.first(where: { $0.id == model })?.parameters else {
            return [:]
        }
        return current.filter { key, value in
            supported.first(where: { $0.id == key })?.values.contains(where: { $0.id == value }) == true
        }
    }

    func setModel(_ model: String?) {
        let previousModel = state.model
        let previousParameters = state.modelParameters
        state.model = model
        // Drop knobs or knob values the newly selected model does not support.
        state.modelParameters = filterCompatibleParameters(for: model, current: state.modelParameters)

        guard let sessionId else { return }
        let parameters = state.modelParameters.isEmpty ? nil : state.modelParameters

        Task { [weak self] in
            guard let self else { return }
            do {
                if let session = try await repository.updateModel(
                    sessionId: sessionId,
                    model: model,
                    parameters: parameters
                ) {
                    state.model = session.model
                    state.modelParameters = session.modelParameters ?? [:]
                }
            } catch {
                state.model = previousModel
                state.modelParameters = previousParameters
                state.error = (error as? LocalizedError)?.errorDescription
                    ?? error.localizedDescription
            }
        }
    }

    func setModelParameter(_ parameterId: String, valueId: String?) {
        let defaultModel = state.models.first(where: { $0.isDefault == true }) ?? state.models.first
        let targetModel = state.model ?? defaultModel?.id
        setModel(targetModel, parameterId: parameterId, valueId: valueId)
    }

    func setModel(_ model: String?, parameterId: String, valueId: String?) {
        let previousModel = state.model
        let previousParameters = state.modelParameters
        state.model = model
        state.modelParameters = filterCompatibleParameters(for: model, current: state.modelParameters)
        if let valueId {
            state.modelParameters[parameterId] = valueId
        } else {
            state.modelParameters.removeValue(forKey: parameterId)
        }

        guard let sessionId else { return }
        let parameters = state.modelParameters.isEmpty ? nil : state.modelParameters

        Task { [weak self] in
            guard let self else { return }
            do {
                if let session = try await repository.updateModel(
                    sessionId: sessionId,
                    model: model,
                    parameters: parameters
                ) {
                    state.model = session.model
                    state.modelParameters = session.modelParameters ?? [:]
                }
            } catch {
                state.model = previousModel
                state.modelParameters = previousParameters
                state.error = (error as? LocalizedError)?.errorDescription
                    ?? error.localizedDescription
            }
        }
    }

    func consumeError() {
        state.error = nil
        state.requiresReconnect = false
    }

    private func loadModels() {
        let runtime = state.runtime
        guard !runtime.isEmpty else { return }

        Task { [weak self] in
            guard let self else { return }
            do {
                state.models = try await repository.models(agentId: runtime)
            } catch {
                // A model catalogue is optional; leave the menu empty.
            }
        }
        // 订阅额度是附带的展示：老 daemon 没有这个端点（404），静默当作没有。
        if state.quota?.runtime != runtime { state.quota = nil }
        quotaGeneration += 1
        let gen = quotaGeneration
        Task { [weak self] in
            guard let self else { return }
            let next = try? await repository.quota(agentId: runtime)
            guard quotaGeneration == gen, state.runtime == runtime else { return }
            state.quota = next
        }
    }
    // MARK: - 会话里的助手（agent）
    //
    // 404 一律当成「这台 daemon 还没有这个功能」：静默关掉入口，不弹错误。

    /// agentId → 显示名。群聊里用来标注发言人；单聊 / 老数据返回 nil（不显示）。
    ///
    /// 在消息构建时解析一次而不是每个 cell 查一次：名册很小，但 cell 是复用且
    /// 频繁重配的，放进去会让滚动时反复做同一件事。
    private func nameFor(_ agentId: String?) -> String? {
        guard let agentId else { return nil }
        // 只有一个成员时不需要标签：那是单聊，标签只是噪音。
        guard state.sessionAgents.count > 1 else { return nil }
        return state.sessionAgents.first { $0.id == agentId }?.name
    }

    func loadSessionAgents() {
        Task { await refreshSessionAgents() }
    }

    /// Read the roster. Callers that build the transcript await this first so
    /// `nameFor` has an answer; the menu path can fire and forget.
    private func refreshSessionAgents() async {
        guard let id = state.sessionId else { return }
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
                state.error = error.localizedDescription
            }
        } catch {
            state.error = error.localizedDescription
        }
    }

    /// 用当前会话所属工作区刷新候选助手。
    func refreshWorkspaceAgents() {
        Task {
            var workspaceId = self.workspaceId
            if workspaceId == nil, let id = state.sessionId,
               let detail = try? await repository.sessionDetail(id: id, limit: 1) {
                workspaceId = detail.session.workspaceId
            }
            if workspaceId == nil {
                workspaceId = (try? await repository.config())?.defaultWorkspaceId
            }
            guard let workspaceId else { return }
            state.workspaceAgents = (try? await agentRepository.listByWorkspace(workspaceId: workspaceId)) ?? []
        }
    }

    private func loadWorkspaceAgents(workspaceId: String?) {
        guard let workspaceId else {
            refreshWorkspaceAgents()
            return
        }
        Task {
            state.workspaceAgents = (try? await agentRepository.listByWorkspace(workspaceId: workspaceId)) ?? []
        }
    }

    func addSessionAgent(_ agentId: String) {
        guard let id = state.sessionId else { return }
        Task {
            do {
                try await agentRepository.addToSession(sessionId: id, agentId: agentId)
                loadSessionAgents()
            } catch let error as PabootError {
                if case .http(_, let apiError) = error, apiError?.code == "room_full" {
                    state.error = "房间已满，先移出一个 Bot 再加"
                } else {
                    state.error = error.localizedDescription
                }
            } catch {
                state.error = error.localizedDescription
            }
        }
    }

    func removeSessionAgent(_ agentId: String) {
        guard let id = state.sessionId else { return }
        Task {
            do {
                try await agentRepository.removeFromSession(sessionId: id, agentId: agentId)
                loadSessionAgents()
            } catch {
                state.error = error.localizedDescription
            }
        }
    }

    /// 重置某个 agent 在本会话的对话。
    ///
    /// 清 paboot 侧的 thread 绑定，daemon 随后不可恢复地删除 runtime 侧的会话记录；
    /// runtime 自己存的记忆清不掉 —— 两点文案都要说清。
    func resetAgentContext(_ agentId: String) {
        guard let id = state.sessionId else { return }
        Task {
            do {
                try await agentRepository.resetContext(sessionId: id, agentId: agentId)
                if state.directAgentId == agentId {
                    state.contextUsage = nil
                    if state.messages.last?.role != .divider {
                        state.messages.append(
                            ChatUiMessage(
                                id: "divider-\(UUID().uuidString)",
                                role: .divider,
                                text: "上下文已清空"
                            )
                        )
                    }
                }
                loadSessionAgents()
            } catch {
                state.error = error.localizedDescription
            }
        }
    }

    enum ClearSessionOutcome {
        case failed
        case clearedInPlace
        case deletedSession
    }

    /// 1:1 会话清空聊天记录：优先原地清空并留在当前会话，旧版 daemon 回退删除会话。
    func deleteCurrentSession() async -> ClearSessionOutcome {
        guard let id = state.sessionId, !state.deletingSession else { return .failed }
        state.deletingSession = true
        defer { state.deletingSession = false }
        do {
            if let directId = state.directAgentId, !directId.isEmpty {
                let clearedInPlace = try await sessionRepository.clearHistory(id: id)
                stopStreamingLocally()
                if clearedInPlace {
                    state.contextUsage = nil
                    state.messages = []
                    await loadHistory(sessionId: id)
                    return .clearedInPlace
                }
                return .deletedSession
            } else {
                try await sessionRepository.delete(id: id)
                stopStreamingLocally()
                return .deletedSession
            }
        } catch {
            state.error = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            return .failed
        }
    }

    // MARK: - Quick Prompts

    var quickPromptScopeKey: String? {
        if let directId = state.directAgentId, !directId.isEmpty {
            return "agent:\(directId)"
        }
        if let sid = state.sessionId, !sid.isEmpty {
            return "session:\(sid)"
        }
        return nil
    }

    private func currentQuickPromptScope() -> (type: String, id: String)? {
        if let directId = state.directAgentId, !directId.isEmpty {
            return ("agent", directId)
        }
        if let sid = state.sessionId, !sid.isEmpty {
            return ("session", sid)
        }
        return nil
    }

    func loadQuickPrompts() {
        guard let scope = currentQuickPromptScope() else { return }
        Task {
            do {
                let prompts = try await quickPromptRepository.list(scopeType: scope.type, scopeId: scope.id)
                state.quickPromptsSupported = true
                state.quickPrompts = prompts
                state.quickPromptError = nil
            } catch let error as PabootError {
                if case .http(let status, _) = error, status == 404 {
                    state.quickPromptsSupported = false
                    state.quickPrompts = []
                } else {
                    state.quickPromptError = error.localizedDescription
                }
            } catch {
                state.quickPromptError = error.localizedDescription
            }
        }
    }

    func createQuickPrompt(label: String, content: String) async -> Bool {
        guard let scope = currentQuickPromptScope() else { return false }
        let trimmed = content.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !state.quickPromptSaving else { return false }
        state.quickPromptSaving = true
        state.quickPromptError = nil
        defer { state.quickPromptSaving = false }
        do {
            let created = try await quickPromptRepository.create(
                scopeType: scope.type,
                scopeId: scope.id,
                label: label.trimmingCharacters(in: .whitespacesAndNewlines),
                content: trimmed
            )
            state.quickPrompts.append(created)
            return true
        } catch {
            state.quickPromptError = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            return false
        }
    }

    func updateQuickPrompt(id: String, label: String, content: String) async -> Bool {
        let trimmed = content.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !state.quickPromptSaving else { return false }
        state.quickPromptSaving = true
        state.quickPromptError = nil
        defer { state.quickPromptSaving = false }
        do {
            let updated = try await quickPromptRepository.update(
                id: id,
                label: label.trimmingCharacters(in: .whitespacesAndNewlines),
                content: trimmed
            )
            state.quickPrompts = state.quickPrompts.map { $0.id == id ? updated : $0 }
            return true
        } catch {
            state.quickPromptError = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            return false
        }
    }

    func deleteQuickPrompt(id: String) async {
        guard !state.quickPromptSaving else { return }
        state.quickPromptSaving = true
        state.quickPromptError = nil
        defer { state.quickPromptSaving = false }
        do {
            try await quickPromptRepository.delete(id: id)
            state.quickPrompts.removeAll { $0.id == id }
        } catch {
            state.quickPromptError = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
        }
    }

    func clearQuickPromptError() {
        state.quickPromptError = nil
    }

    // MARK: - Forward Conclusion

    static func buildForwardedPrompt(note: String, conclusion: String) -> String {
        let trimmedNote = note.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedBody = conclusion.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmedNote.isEmpty { return trimmedBody }
        if trimmedBody.isEmpty { return trimmedNote }
        return "\(trimmedNote)\n\n\(trimmedBody)"
    }

    func loadForwardTargets() {
        state.forwardError = nil
        state.forwardTargetsLoading = true
        Task {
            defer { state.forwardTargetsLoading = false }
            do {
                let sessions = try await sessionRepository.loadSessions(workspaceId: self.workspaceId)
                let currentId = self.state.sessionId
                state.forwardTargets = sessions
                    .filter { $0.id != currentId && $0.purpose != "task_config" }
                    .sorted { $0.lastActiveAt > $1.lastActiveAt }
            } catch {
                state.forwardError = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            }
        }
    }

    func forwardToSession(target: SessionDto, note: String, conclusion: String) async -> Bool {
        let prompt = Self.buildForwardedPrompt(note: note, conclusion: conclusion)
        guard !prompt.isEmpty, !state.forwardSubmitting else { return false }
        state.forwardSubmitting = true
        state.forwardError = nil
        defer { state.forwardSubmitting = false }
        do {
            _ = try await repository.createTurn(
                sessionId: target.id,
                request: CreateTurnRequest(
                    prompt: prompt,
                    mentions: [],
                    parseMentions: false
                )
            )
            return true
        } catch {
            state.forwardError = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            return false
        }
    }

    func clearForwardError() {
        state.forwardError = nil
    }

    // MARK: - Session Overview

    func loadSessionOverview(silent: Bool = false) {
        guard let sid = sessionId else { return }
        if !silent { state.overviewLoading = true }
        Task { [weak self] in
            guard let self else { return }
            defer {
                if !silent { self.state.overviewLoading = false }
            }
            do {
                let response = try await self.repository.sessionOverview(sessionId: sid)
                if self.sessionId == sid {
                    self.state.overviewItems = response.items
                    self.state.overviewError = nil
                }
            } catch {
                if self.sessionId == sid && !silent {
                    self.state.overviewError = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
                }
            }
        }
    }

    func addOverviewItem(_ content: String) {
        guard let sid = sessionId else { return }
        let trimmed = content.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !state.overviewSaving else { return }
        state.overviewSaving = true
        state.overviewError = nil
        Task { [weak self] in
            guard let self else { return }
            defer { self.state.overviewSaving = false }
            do {
                let response = try await self.repository.addSessionOverviewItem(sessionId: sid, content: trimmed)
                if self.sessionId == sid {
                    self.state.overviewItems = response.items
                }
            } catch {
                self.state.overviewError = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            }
        }
    }

    func updateOverviewItem(id itemId: String, content: String) {
        guard let sid = sessionId else { return }
        let trimmed = content.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !state.overviewSaving else { return }
        state.overviewSaving = true
        state.overviewError = nil
        Task { [weak self] in
            guard let self else { return }
            defer { self.state.overviewSaving = false }
            do {
                let response = try await self.repository.updateSessionOverviewItem(
                    sessionId: sid,
                    itemId: itemId,
                    content: trimmed
                )
                if self.sessionId == sid {
                    self.state.overviewItems = response.items
                }
            } catch {
                self.state.overviewError = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            }
        }
    }

    func deleteOverviewItem(id itemId: String) {
        guard let sid = sessionId, !state.overviewSaving else { return }
        state.overviewSaving = true
        state.overviewError = nil
        Task { [weak self] in
            guard let self else { return }
            defer { self.state.overviewSaving = false }
            do {
                let response = try await self.repository.deleteSessionOverviewItem(sessionId: sid, itemId: itemId)
                if self.sessionId == sid {
                    self.state.overviewItems = response.items
                }
            } catch {
                self.state.overviewError = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            }
        }
    }

    func organizeOverview(onDispatched: (() -> Void)? = nil) {
        guard let sid = sessionId, !state.overviewOrganizing, !state.streaming else { return }
        state.overviewOrganizing = true
        state.overviewError = nil
        Task { [weak self] in
            guard let self else { return }
            defer { self.state.overviewOrganizing = false }
            do {
                _ = try await self.repository.organizeSessionOverview(sessionId: sid)
                if self.roomStreamTask == nil {
                    self.openRoomStream(sessionId: sid, after: self.roomCursor)
                }
                onDispatched?()
            } catch {
                self.state.overviewError = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            }
        }
    }

    func clearOverviewError() {
        state.overviewError = nil
    }

    private func stopStreamingLocally() {
        roomStreamGeneration += 1
        roomStreamTask?.cancel()
        roomStreamTask = nil
        sessionWatchTask?.cancel()
        sessionWatchTask = nil
    }

    private static let contextResetMarker = "context_reset"
    private static let chatHistoryPageSize = 20
    private static let batchRunEventsChunk = 50

    // MARK: - Streaming
}
