import Foundation
import PabootProtocol

/// Pure transcript mutation, reconciliation, mention-parsing, and question-state helpers.
enum ChatMessageOperations {
    static func stampTurnOnUserBubble(
        in messages: inout [ChatUiMessage],
        commandId: String,
        turnId: String
    ) {
        guard !turnId.isEmpty else { return }
        let hasOptimistic = messages.contains { $0.role == .user && $0.commandId == commandId }
        messages = messages.compactMap { message in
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

    static func reconcileUserMessage(
        _ event: NormalizedEvent.UserMessage,
        in messages: inout [ChatUiMessage]
    ) {
        func matches(_ message: ChatUiMessage) -> Bool {
            guard message.role == .user else { return false }
            if event.messageId > 0 && message.serverMessageId == event.messageId { return true }
            if let tid = event.turnId, message.turnId == tid { return true }
            if let rid = event.runId, message.runId == rid { return true }
            if let cid = event.commandId, message.commandId == cid { return true }
            return false
        }

        if let idx = messages.firstIndex(where: matches) {
            let existing = messages[idx]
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
            messages = messages.enumerated().compactMap { at, msg in
                if at == idx { return reconciled }
                return matches(msg) ? nil : msg
            }
        } else {
            messages.append(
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

    static func reconcileRunStartedUser(
        _ run: SessionEventDto.RunBrief,
        in messages: inout [ChatUiMessage]
    ) {
        let turnId = run.turnId
        let exists = messages.contains { message in
            message.role == .user
                && ((turnId != nil && message.turnId == turnId) || message.runId == run.id)
        }
        if exists { return }

        if let localIdx = messages.lastIndex(where: { message in
            message.role == .user
                && message.turnId == nil
                && message.serverMessageId == nil
                && message.runId == nil
                && message.text == run.prompt
        }) {
            var copy = messages[localIdx]
            if let turnId {
                copy.turnId = turnId
            } else {
                copy.runId = run.id
            }
            messages[localIdx] = copy
            return
        }

        messages.append(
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

    static func extractMentionedAgentIds(
        in text: String,
        agents: [(id: String, name: String)]
    ) -> [String] {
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

    static func describeDropped(_ dropped: [TurnDroppedAgentDto]) -> String? {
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

    static func findQuestion(_ toolUseId: String, in messages: [ChatUiMessage]) -> QuestionBlock? {
        for message in messages where message.role == .assistant {
            for block in message.blocks {
                if case .question(let question) = block, question.toolUseId == toolUseId {
                    return question
                }
            }
        }
        return nil
    }

    static func markQuestionAnswered(
        _ toolUseId: String,
        answered: Bool,
        answers: [String: [String]]? = nil,
        in messages: inout [ChatUiMessage]
    ) {
        for messageIndex in messages.indices where messages[messageIndex].role == .assistant {
            for blockIndex in messages[messageIndex].blocks.indices {
                guard case .question(var question) = messages[messageIndex].blocks[blockIndex],
                      question.toolUseId == toolUseId else {
                    continue
                }
                question.answered = answered
                if let answers { question.answers = answers }
                messages[messageIndex].blocks[blockIndex] = .question(question)
            }
        }
    }
}
