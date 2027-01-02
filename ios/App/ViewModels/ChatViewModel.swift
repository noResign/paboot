import Combine
import Foundation
import PabootClient
import PabootProtocol

/// Drives one chat transcript: history reconstruction, live SSE, reconnect, and turn dispatch.
///
/// Domain-specific state and actions live in dedicated sub-controllers (`media`, `permissions`,
/// `config`, `roomAgents`, `quickPrompts`, `forward`, `overview`), each publishing its own
/// focused `@Published state` so streaming token updates never trigger unrelated UI rebuilds.
@MainActor
final class ChatViewModel {
    struct State {
        var title = "新会话"
        var sessionId: String?
        var runId: String?
        var messages: [ChatUiMessage] = []
        var streaming = false
        var reconnecting = false
        var loadingHistory = false
        var hasMoreHistory = false
        var loadingMoreHistory = false
        var loadMoreError: String?
        var historyPrependNonce = 0
        var todos: [TodoItem] = []
        var contextUsage: ContextUsage?
        var error: String?
        var requiresReconnect = false
    }

    @Published private(set) var state = State()

    let media: ChatMediaController
    let permissions: PermissionQueueController
    let config: SessionConfigController
    let roomAgents: RoomAgentsController
    let quickPrompts: QuickPromptController
    let forward: ForwardSessionController
    let overview: SessionOverviewController

    private let repository: any ChatRepositoryProtocol
    private let sessionRepository: SessionRepository
    private var sessionId: String?
    private var workspaceId: String?
    private var runtime: String?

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
    private var didStart = false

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
        self.sessionRepository = sessionRepository
        self.sessionId = sessionId
        self.workspaceId = workspaceId
        self.runtime = runtime

        self.media = ChatMediaController(repository: repository, asrRepository: asrRepository)
        self.permissions = PermissionQueueController(repository: repository)
        self.config = SessionConfigController(
            runtime: runtime,
            permissionMode: permissionMode,
            repository: repository
        )
        self.roomAgents = RoomAgentsController(repository: repository, agentRepository: agentRepository)
        self.quickPrompts = QuickPromptController(repository: quickPromptRepository)
        self.forward = ForwardSessionController(
            repository: repository,
            sessionRepository: sessionRepository
        )
        self.overview = SessionOverviewController(repository: repository)

        state.sessionId = sessionId
        state.title = title ?? (sessionId == nil ? "新会话" : "会话")
    }

    deinit {
        historyTask?.cancel()
        loadMoreTask?.cancel()
        sessionWatchTask?.cancel()
        roomStreamTask?.cancel()
    }

    // MARK: - Formatting forwarders

    var modelLabel: String { config.modelLabel }

    var quickPromptScopeKey: String? {
        QuickPromptController.scopeKey(
            sessionId: state.sessionId,
            directAgentId: roomAgents.state.directAgentId
        )
    }

    static func providerLabel(for option: ModelOptionDto) -> String? {
        SessionConfigController.providerLabel(for: option)
    }

    static func quotaSummary(for quota: RuntimeQuotaDto?) -> String? {
        SessionConfigController.quotaSummary(for: quota)
    }

    static func quotaDetail(for quota: RuntimeQuotaDto?, now: Date = Date()) -> String? {
        SessionConfigController.quotaDetail(for: quota, now: now)
    }

    static func quotaMenuSubtitle(for quota: RuntimeQuotaDto?, now: Date = Date()) -> String? {
        SessionConfigController.quotaMenuSubtitle(for: quota, now: now)
    }

    static func resetCountdown(_ resetsAt: Int64?, now: Date = Date()) -> String {
        SessionConfigController.resetCountdown(resetsAt, now: now)
    }

    static func buildForwardedPrompt(note: String, conclusion: String) -> String {
        ForwardSessionController.buildForwardedPrompt(note: note, conclusion: conclusion)
    }

    // MARK: - Lifecycle

    func start() {
        guard !didStart else { return }
        didStart = true

        Task { await config.loadSecurityPolicy() }
        if let sessionId {
            historyTask = Task { await loadHistory(sessionId: sessionId) }
        } else {
            config.loadModels()
            refreshWorkspaceAgents()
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

    func consumeError() {
        state.error = nil
        state.requiresReconnect = false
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
            roomAgents.applyDirectAgent(id: session.directAgentId, name: session.directAgentName)
            if session.directAgentId != nil, let directName = session.directAgentName, !directName.isEmpty {
                state.title = directName
            } else {
                state.title = session.title.flatMap { $0.isEmpty ? nil : $0 } ?? "会话"
            }
            config.applySession(session, loadCatalogue: true)
            sessionPurpose = session.purpose
            lastActiveAt = session.lastActiveAt
            if keepOlder {
                knownRunIds.formUnion(detail.runs.map(\.id))
            } else {
                knownRunIds = Set(detail.runs.map(\.id))
            }

            // Await the roster: speaker labels are resolved while messages are
            // built, so a fire-and-forget fetch would leave them all unnamed.
            await refreshSessionAgents()
            roomAgents.loadWorkspaceAgents(workspaceId: session.workspaceId, sessionId: session.id)
            loadQuickPrompts()
            loadSessionOverview(silent: true)

            let hasMoreFlag = detail.hasMore == true
            let eventsByRunId = await fetchRunEventsMap(targetRuns: detail.runs)
            guard !Task.isCancelled else { return }
            let rebuilt = ChatHistoryReconstructor.reconstruct(
                runs: detail.runs,
                rawMessages: detail.messages,
                eventsByRunId: eventsByRunId,
                suppressSyntheticTurnUsers: hasMoreFlag,
                agentName: { [weak self] in self?.roomAgents.nameFor($0) }
            )

            // Both `rebuilt.roomCursor` and `detail.roomSeq` are room event sequence numbers
            // (`events.room_seq` / `sessions.room_seq_floor`); taking max prevents replay after pruning.
            let mergedCursor = max(rebuilt.roomCursor ?? 0, detail.roomSeq ?? 0)
            roomCursor = mergedCursor > 0 ? mergedCursor : nil
            let mergedMessages = keepOlder
                ? ChatHistoryReconstructor.mergeTailPageMessages(existing: state.messages, tail: rebuilt.messages)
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
            state.streaming = hasActiveAssistant()

            openRoomStream(sessionId: session.id, after: roomCursor)
            if startWatch {
                startSessionWatch(sessionId: session.id)
            }
        } catch {
            guard !Task.isCancelled else { return }
            handleLoadError(error)
        }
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
                let eventsByRunId = await self.fetchRunEventsMap(targetRuns: page.runs)
                guard !Task.isCancelled, self.sessionId == sid, self.nextBeforeSeq == cursor else { return }
                let rebuilt = ChatHistoryReconstructor.reconstruct(
                    runs: page.runs,
                    rawMessages: page.messages,
                    eventsByRunId: eventsByRunId,
                    suppressSyntheticTurnUsers: page.hasMore,
                    agentName: { [weak self] in self?.roomAgents.nameFor($0) }
                )

                let prepended = ChatHistoryReconstructor.prependOlderPage(
                    current: self.state.messages,
                    prepended: rebuilt.messages
                )
                self.knownRunIds.formUnion(page.runs.map(\.id))
                self.state.hasMoreHistory = page.hasMore
                self.nextBeforeSeq = page.nextBeforeSeq
                self.loadedOlderPages = true
                if prepended.didChange {
                    self.state.messages = prepended.messages
                    if prepended.prependedCount > 0 {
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

    // MARK: - Sending & Media

    func attachImage(_ imageData: Data, contentType: String, previewData: Data) {
        media.attachImage(imageData, contentType: contentType, previewData: previewData)
    }

    func removeAttachment(id: String) {
        media.removeAttachment(id: id)
    }

    func attachmentData(id: String) async -> Data? {
        await media.attachmentData(id: id)
    }

    func transcribeAudio(_ data: Data) async throws -> String {
        try await media.transcribeAudio(data)
    }

    func send(_ text: String, mentions: [String] = []) {
        let uploaded = media.uploadedAttachmentIds
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let prompt = trimmed.isEmpty
            ? (uploaded.isEmpty ? "" : "请查看这些图片。")
            : trimmed
        guard
            !prompt.isEmpty,
            !turnSending,
            !state.loadingHistory,
            !media.isUploading
        else { return }
        let resolvedMentions = roomAgents.resolveMentions(for: prompt, explicitMentions: mentions)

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
        media.clearAttachments()
        turnSending = true

        let existingSessionId = state.sessionId
        let model = existingSessionId == nil ? config.state.model : nil
        let modelParameters = existingSessionId == nil && !config.state.modelParameters.isEmpty
            ? config.state.modelParameters
            : nil
        let selectedRuntime = existingSessionId == nil ? runtime : nil
        let selectedPermissionMode = existingSessionId == nil ? config.state.permissionMode : nil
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
                    self.config.applySession(session, loadCatalogue: false)
                    self.startSessionWatch(sessionId: session.id)
                    Task { await self.refreshSessionAgents() }
                    self.loadSessionOverview(silent: true)

                    if let firstTurn = created.turn {
                        ChatMessageOperations.stampTurnOnUserBubble(
                            in: &self.state.messages,
                            commandId: commandId,
                            turnId: firstTurn.turnId
                        )
                        if let notice = ChatMessageOperations.describeDropped(firstTurn.dropped) {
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
                ChatMessageOperations.stampTurnOnUserBubble(
                    in: &self.state.messages,
                    commandId: commandId,
                    turnId: dispatched.turnId
                )
                if let notice = ChatMessageOperations.describeDropped(dispatched.dropped) {
                    self.state.error = notice
                }
            } catch {
                self.handleLoadError(error)
                self.state.streaming = self.hasActiveAssistant()
            }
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
        permissions.clearAll()

        Task {
            if let sid {
                try? await repository.cancelSession(id: sid)
            } else if let runId {
                try? await repository.cancelRun(id: runId)
            }
        }
    }

    private func hasActiveAssistant() -> Bool {
        state.messages.contains { $0.role == .assistant && !$0.done }
    }

    // MARK: - Room stream & Session watch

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
            ChatMessageOperations.reconcileUserMessage(user, in: &state.messages)
            return
        }
        if case .permissionRequest(let request) = event {
            if let idx = state.messages.lastIndex(where: { $0.role == .assistant && $0.runId == frame.runId }) {
                var assistant = state.messages[idx]
                ChatEventReducer.endThinking(&assistant)
                state.messages[idx] = assistant
            }
            permissions.handleRequest(request, runId: frame.runId)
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
                    agentName: roomAgents.nameFor(frame.agentId)
                )
            )
            index = state.messages.count - 1
        }
        var assistant = state.messages[index]
        if let agentId = frame.agentId, assistant.agentId == nil {
            assistant.agentId = agentId
            assistant.agentName = roomAgents.nameFor(agentId)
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
                ChatMessageOperations.reconcileRunStartedUser(run, in: &state.messages)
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
                overview.applyRemoteItems(items)
            }
        case .unknown:
            break
        }
    }

    // MARK: - Permissions & Questions

    func decidePermission(_ decision: String, permissionId: String, response: JSONValue? = nil) {
        permissions.decide(decision, permissionId: permissionId, response: response) { [weak self] message in
            self?.state.error = message
        }
    }

    func answerQuestion(
        toolUseId: String,
        answerText: String,
        answers: [String: [String]]
    ) {
        let answer = answerText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !answer.isEmpty else { return }
        guard let question = ChatMessageOperations.findQuestion(toolUseId, in: state.messages) else { return }

        // Blocking questions (builtin / Codex): structured answers go through the
        // permission endpoint and the same run continues with the tool result.
        if let permissionId = question.permissionId {
            guard !question.answered else { return }
            ChatMessageOperations.markQuestionAnswered(
                toolUseId,
                answered: true,
                answers: answers,
                in: &state.messages
            )
            let payload = answers.mapValues { labels in
                JSONValue.object(["answers": .array(labels.map(JSONValue.string))])
            }
            Task { [weak self] in
                guard let self else { return }
                do {
                    try await self.repository.decidePermission(
                        id: permissionId,
                        decision: "allow",
                        response: .object(["answers": .object(payload)])
                    )
                } catch {
                    ChatMessageOperations.markQuestionAnswered(
                        toolUseId,
                        answered: false,
                        in: &self.state.messages
                    )
                    self.state.error = self.friendlyMessage(error, hasRun: false)
                }
            }
            return
        }

        // Claude and other headless runtimes cannot block: the answer only
        // reaches the model as the next message, after the turn ends.
        guard !state.streaming else { return }
        ChatMessageOperations.markQuestionAnswered(toolUseId, answered: true, in: &state.messages)
        send(answer)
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

    // MARK: - Session settings

    func setPermissionMode(_ mode: String) {
        config.setPermissionMode(mode, sessionId: sessionId) { [weak self] message in
            self?.state.error = message
        }
    }

    func setMemoryMode(_ mode: String) {
        config.setMemoryMode(mode, sessionId: sessionId) { [weak self] message in
            self?.state.error = message
        }
    }

    func applyPermissionMode(_ mode: String) {
        config.applyPermissionMode(mode)
    }

    func setModel(_ model: String?) {
        config.setModel(model, sessionId: sessionId) { [weak self] message in
            self?.state.error = message
        }
    }

    func setModelParameter(_ parameterId: String, valueId: String?) {
        config.setModelParameter(parameterId, valueId: valueId, sessionId: sessionId) { [weak self] message in
            self?.state.error = message
        }
    }

    func setModel(_ model: String?, parameterId: String, valueId: String?) {
        config.setModel(model, parameterId: parameterId, valueId: valueId, sessionId: sessionId) { [weak self] message in
            self?.state.error = message
        }
    }

    // MARK: - Room bots & session clear

    func loadSessionAgents() {
        Task { await refreshSessionAgents() }
    }

    private func refreshSessionAgents() async {
        await roomAgents.refreshSessionAgents(sessionId: state.sessionId) { [weak self] message in
            self?.state.error = message
        }
    }

    func refreshWorkspaceAgents() {
        roomAgents.refreshWorkspaceAgents(workspaceId: workspaceId, sessionId: state.sessionId)
    }

    func addSessionAgent(_ agentId: String) {
        roomAgents.addSessionAgent(agentId, sessionId: state.sessionId) { [weak self] message in
            self?.state.error = message
        }
    }

    func removeSessionAgent(_ agentId: String) {
        roomAgents.removeSessionAgent(agentId, sessionId: state.sessionId) { [weak self] message in
            self?.state.error = message
        }
    }

    func resetAgentContext(_ agentId: String) {
        roomAgents.resetAgentContext(
            agentId,
            sessionId: state.sessionId,
            onDirectReset: { [weak self] in
                guard let self else { return }
                self.state.contextUsage = nil
                if self.state.messages.last?.role != .divider {
                    self.state.messages.append(
                        ChatUiMessage(
                            id: "divider-\(UUID().uuidString)",
                            role: .divider,
                            text: "上下文已清空"
                        )
                    )
                }
            },
            onError: { [weak self] message in
                self?.state.error = message
            }
        )
    }

    enum ClearSessionOutcome {
        case failed
        case clearedInPlace
        case deletedSession
    }

    /// 1:1 会话清空聊天记录：优先原地清空并留在当前会话，旧版 daemon 回退删除会话。
    func deleteCurrentSession() async -> ClearSessionOutcome {
        guard let id = state.sessionId, !roomAgents.state.deletingSession else { return .failed }
        roomAgents.setDeletingSession(true)
        defer { roomAgents.setDeletingSession(false) }
        do {
            if let directId = roomAgents.state.directAgentId, !directId.isEmpty {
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

    func loadQuickPrompts() {
        quickPrompts.load(sessionId: state.sessionId, directAgentId: roomAgents.state.directAgentId)
    }

    func createQuickPrompt(label: String, content: String) async -> Bool {
        await quickPrompts.create(
            label: label,
            content: content,
            sessionId: state.sessionId,
            directAgentId: roomAgents.state.directAgentId
        )
    }

    func updateQuickPrompt(id: String, label: String, content: String) async -> Bool {
        await quickPrompts.update(id: id, label: label, content: content)
    }

    func deleteQuickPrompt(id: String) async {
        await quickPrompts.delete(id: id)
    }

    func clearQuickPromptError() {
        quickPrompts.clearError()
    }

    // MARK: - Forward Conclusion

    func loadForwardTargets() {
        forward.loadTargets(workspaceId: workspaceId, currentSessionId: state.sessionId)
    }

    func forwardToSession(target: SessionDto, note: String, conclusion: String) async -> Bool {
        await forward.forwardToSession(target: target, note: note, conclusion: conclusion)
    }

    func clearForwardError() {
        forward.clearError()
    }

    // MARK: - Session Overview

    func loadSessionOverview(silent: Bool = false) {
        overview.load(
            sessionId: sessionId,
            currentSessionId: { [weak self] in self?.sessionId },
            silent: silent
        )
    }

    func addOverviewItem(_ content: String) {
        overview.add(
            sessionId: sessionId,
            currentSessionId: { [weak self] in self?.sessionId },
            content: content
        )
    }

    func updateOverviewItem(id itemId: String, content: String) {
        overview.update(
            sessionId: sessionId,
            currentSessionId: { [weak self] in self?.sessionId },
            id: itemId,
            content: content
        )
    }

    func deleteOverviewItem(id itemId: String) {
        overview.delete(
            sessionId: sessionId,
            currentSessionId: { [weak self] in self?.sessionId },
            id: itemId
        )
    }

    func organizeOverview(onDispatched: (() -> Void)? = nil) {
        overview.organize(
            sessionId: sessionId,
            isStreaming: state.streaming,
            onEnsureStream: { [weak self] sid in
                guard let self, self.roomStreamTask == nil else { return }
                self.openRoomStream(sessionId: sid, after: self.roomCursor)
            },
            onDispatched: onDispatched
        )
    }

    func clearOverviewError() {
        overview.clearError()
    }

    private func stopStreamingLocally() {
        roomStreamGeneration += 1
        roomStreamTask?.cancel()
        roomStreamTask = nil
        sessionWatchTask?.cancel()
        sessionWatchTask = nil
    }

    private static let chatHistoryPageSize = 20
    private static let batchRunEventsChunk = 50
}
