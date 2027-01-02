import Foundation
import PabootProtocol

struct RebuiltChatHistory {
    let messages: [ChatUiMessage]
    let todos: [TodoItem]
    let contextUsage: ContextUsage?
    let roomCursor: Int64?
}

/// Pure history reconstruction & pagination-merge helpers extracted from `ChatViewModel`.
enum ChatHistoryReconstructor {
    static let contextResetMarker = "context_reset"

    /// Rebuild the transcript from committed messages + per-run event replays,
    /// preserving freshly committed user messages, non-turn `/api/chat` runs,
    /// failed/empty room runs in turn order, and legacy run-less rows.
    static func reconstruct(
        runs inputRuns: [RunDto],
        rawMessages: [MessageDto],
        eventsByRunId: [String: [SSEFrame]],
        suppressSyntheticTurnUsers: Bool = false,
        agentName: (String?) -> String?
    ) -> RebuiltChatHistory {
        let runs = inputRuns.sorted { a, b in
            let ac = a.answerCommittedSeq ?? Int64.max
            let bc = b.answerCommittedSeq ?? Int64.max
            return ac != bc ? ac < bc : a.startedAt < b.startedAt
        }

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
                agentName: agentName(run.agentId)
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
                    ($0.role == "system" && $0.content == contextResetMarker)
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
                        agentName: agentName(extra.agentId)
                    )
                )
            }
        }

        for (idx, row) in committedRows.enumerated() {
            if row.role == "system", row.content == contextResetMarker {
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
                            agentName: agentName(row.agentId ?? run.agentId)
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
                            agentName: agentName(row.agentId)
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
                        agentName: agentName(run.agentId)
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
                    guard message.content == contextResetMarker else { return nil }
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
                    agentName: agentName(message.agentId)
                )
            }
        }
        return RebuiltChatHistory(messages: messages, todos: todos, contextUsage: context, roomCursor: cursor)
    }

    /// Merges the freshly synced latest page onto the tail of an already-paginated
    /// transcript; returns `nil` when there is no overlap (>1 page arrived offline)
    /// so the caller resets to the fresh window instead of creating a silent gap.
    static func mergeTailPageMessages(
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

    /// Prepends an older page of history onto `current`, dropping duplicates and
    /// synthetic user placeholders superseded by real committed rows.
    static func prependOlderPage(
        current existing: [ChatUiMessage],
        prepended: [ChatUiMessage]
    ) -> (messages: [ChatUiMessage], didChange: Bool, prependedCount: Int) {
        let prependedRealUserTurns = Set(
            prepended.compactMap { msg in
                (msg.role == .user && msg.serverMessageId != nil) ? msg.turnId : nil
            }
        )
        let current = prependedRealUserTurns.isEmpty
            ? existing
            : existing.filter { msg in
                !(msg.role == .user
                    && msg.serverMessageId == nil
                    && msg.turnId.map { prependedRealUserTurns.contains($0) } == true)
            }
        let existingIDs = Set(current.map(\.id))
        let existingServerIDs = Set(current.compactMap { $0.role == .user ? $0.serverMessageId : nil })
        let existingRunIDs = Set(current.compactMap { $0.role == .assistant ? $0.runId : nil })
        let deduped = prepended.filter { msg in
            if existingIDs.contains(msg.id) { return false }
            if msg.role == .user, let mid = msg.serverMessageId, existingServerIDs.contains(mid) {
                return false
            }
            if msg.role == .assistant, let rid = msg.runId, existingRunIDs.contains(rid) {
                return false
            }
            return true
        }
        let didChange = !deduped.isEmpty || current.count != existing.count
        return (didChange ? deduped + current : existing, didChange, deduped.count)
    }
}
