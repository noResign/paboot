import Foundation
import PabootMarkdownUI
import PabootProtocol
import UIKit

/// One flat, lightweight row in the chat `UITableView`.
///
/// Assistant messages are flattened into small block-level rows (trace header,
/// chunked rich-text paragraphs, code blocks, tables, questions, footer) so
/// UIKit never builds a 100-subview mega-cell in a single 8.3ms frame.
struct ChatTranscriptRow {
    enum Kind {
        case user(ChatUiMessage)
        case divider(String)
        case assistantHeader(
            traceKey: String,
            agentId: String?,
            agentName: String?,
            traceBlocks: [ContentBlock],
            allBlocks: [ContentBlock],
            todos: [TodoItem],
            live: Bool
        )
        case markdownText(NSAttributedString)
        case markdownCode(code: String, language: String?, highlighted: NSAttributedString)
        case markdownTable(headers: [String], rows: [[String]], columnWidths: [CGFloat], height: CGFloat)
        case markdownRule
        case assistantThinking(ThinkingBlock)
        case assistantTools([ToolUseBlock])
        case assistantQuestion(QuestionBlock, streaming: Bool)
        case assistantNotice(String)
        case assistantFooter(error: String?, canForward: Bool, forwardSpeaker: String?, forwardText: String)
    }

    let id: String
    let messageId: String
    let topPadding: CGFloat
    let bottomPadding: CGFloat
    let fingerprint: Int
    let kind: Kind
}

enum ChatTranscriptRowBuilder {
    /// Splits long prose runs into ~600-char chunks at top-level Markdown block
    /// boundaries so even a multi-thousand-word essay stays 120fps on scroll.
    private static let richTextChunkChars = 600

    static func build(
        messages: [ChatUiMessage],
        streaming: Bool,
        hasSession: Bool,
        directAgentName: String?,
        style: MarkdownUIStyle
    ) -> [ChatTranscriptRow] {
        var rows: [ChatTranscriptRow] = []
        rows.reserveCapacity(messages.count * 3)

        for message in messages {
            switch message.role {
            case .user:
                var hasher = Hasher()
                hasher.combine(message.text)
                hasher.combine(message.sentAt)
                hasher.combine(message.attachmentIds)
                rows.append(
                    ChatTranscriptRow(
                        id: message.id,
                        messageId: message.id,
                        topPadding: 0,
                        bottomPadding: 0,
                        fingerprint: hasher.finalize(),
                        kind: .user(message)
                    )
                )

            case .divider:
                let text = message.text.isEmpty ? "上下文已清空" : message.text
                var hasher = Hasher()
                hasher.combine(text)
                rows.append(
                    ChatTranscriptRow(
                        id: message.id,
                        messageId: message.id,
                        topPadding: 0,
                        bottomPadding: 0,
                        fingerprint: hasher.finalize(),
                        kind: .divider(text)
                    )
                )

            case .assistant:
                appendAssistantRows(
                    for: message,
                    streaming: streaming,
                    hasSession: hasSession,
                    directAgentName: directAgentName,
                    style: style,
                    into: &rows
                )
            }
        }

        return rows
    }

    private static func appendAssistantRows(
        for message: ChatUiMessage,
        streaming: Bool,
        hasSession: Bool,
        directAgentName: String?,
        style: MarkdownUIStyle,
        into output: inout [ChatTranscriptRow]
    ) {
        let live = streaming && !message.done
        let split = splitAssistantTrace(message.blocks)
        let hasAnyTrace = !split.traceBlocks.isEmpty || !message.todos.isEmpty
        let showsTrace = hasAnyTrace || live
        let showsHeader = message.agentName != nil || showsTrace

        var pending: [(id: String, fingerprint: Int, kind: ChatTranscriptRow.Kind)] = []

        if showsHeader {
            let traceKey = message.runId ?? message.id
            var hasher = Hasher()
            hasher.combine(traceKey)
            hasher.combine(message.agentId)
            hasher.combine(message.agentName)
            hasher.combine(split.traceBlocks.count)
            hasher.combine(describeTraceSummary(live: live, traceBlocks: split.traceBlocks, allBlocks: message.blocks))
            hasher.combine(message.todos.count)
            for todo in message.todos {
                hasher.combine(todo.content)
                hasher.combine(todo.status)
            }
            hasher.combine(live)
            pending.append((
                id: "\(message.id)#hdr",
                fingerprint: hasher.finalize(),
                kind: .assistantHeader(
                    traceKey: traceKey,
                    agentId: message.agentId,
                    agentName: message.agentName,
                    traceBlocks: split.traceBlocks,
                    allBlocks: message.blocks,
                    todos: message.todos,
                    live: live
                )
            ))
        }

        let renderItems = groupBubbleItems(split.bubbleItems)
        for (itemIndex, item) in renderItems.enumerated() {
            switch item {
            case .block(.text(let markdown)):
                let compiled = MarkdownBlockCompiler.compile(
                    markdown,
                    style: style,
                    maxRichTextChars: richTextChunkChars
                )
                for (chunkIndex, block) in compiled.enumerated() {
                    let rowId = "\(message.id)#b\(itemIndex)#m\(chunkIndex)"
                    switch block {
                    case .richText(let attributed):
                        var hasher = Hasher()
                        hasher.combine(attributed.string)
                        hasher.combine(attributed.length)
                        pending.append((
                            id: rowId,
                            fingerprint: hasher.finalize(),
                            kind: .markdownText(attributed)
                        ))
                    case .code(let code, let language, let highlighted):
                        var hasher = Hasher()
                        hasher.combine(code)
                        hasher.combine(language)
                        pending.append((
                            id: rowId,
                            fingerprint: hasher.finalize(),
                            kind: .markdownCode(code: code, language: language, highlighted: highlighted)
                        ))
                    case .table(let headers, let tableRows, let widths, let height):
                        var hasher = Hasher()
                        hasher.combine(headers)
                        hasher.combine(tableRows)
                        hasher.combine(Int(height))
                        pending.append((
                            id: rowId,
                            fingerprint: hasher.finalize(),
                            kind: .markdownTable(
                                headers: headers,
                                rows: tableRows,
                                columnWidths: widths,
                                height: height
                            )
                        ))
                    case .rule:
                        pending.append((
                            id: rowId,
                            fingerprint: 1,
                            kind: .markdownRule
                        ))
                    }
                }

            case .block(.thinking(let block)):
                var hasher = Hasher()
                hasher.combine(block.active)
                pending.append((
                    id: "\(message.id)#b\(itemIndex)#th",
                    fingerprint: hasher.finalize(),
                    kind: .assistantThinking(block)
                ))

            case .tools(let tools):
                var hasher = Hasher()
                hasher.combine(tools.count)
                for t in tools {
                    hasher.combine(t.id)
                    hasher.combine(t.running)
                    hasher.combine(t.isError)
                    hasher.combine(t.interrupted)
                    hasher.combine(t.result?.count ?? 0)
                }
                pending.append((
                    id: "\(message.id)#t\(tools.first?.id ?? "\(itemIndex)")",
                    fingerprint: hasher.finalize(),
                    kind: .assistantTools(tools)
                ))

            case .block(.question(let question)):
                var hasher = Hasher()
                hasher.combine(question.toolUseId)
                hasher.combine(question.answered)
                hasher.combine(question.answerStatus)
                hasher.combine(question.answerText)
                hasher.combine(streaming)
                pending.append((
                    id: "\(message.id)#q\(question.toolUseId)",
                    fingerprint: hasher.finalize(),
                    kind: .assistantQuestion(question, streaming: streaming)
                ))

            case .block(.notice(let text)):
                var hasher = Hasher()
                hasher.combine(text)
                pending.append((
                    id: "\(message.id)#b\(itemIndex)#nt",
                    fingerprint: hasher.finalize(),
                    kind: .assistantNotice(text)
                ))

            case .block(.tool):
                break
            }
        }

        let forwardText = message.blocks.compactMap { block -> String? in
            guard case .text(let t) = block else { return nil }
            let trimmed = t.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? nil : trimmed
        }.joined(separator: "\n\n")
        let hasError = message.error.map { !$0.isEmpty } ?? false
        let canForward = hasSession && message.done && !forwardText.isEmpty

        if hasError || canForward {
            let speaker = message.agentName ?? directAgentName
            var hasher = Hasher()
            hasher.combine(message.error)
            hasher.combine(canForward)
            hasher.combine(speaker)
            hasher.combine(forwardText.count)
            pending.append((
                id: "\(message.id)#ftr",
                fingerprint: hasher.finalize(),
                kind: .assistantFooter(
                    error: hasError ? message.error : nil,
                    canForward: canForward,
                    forwardSpeaker: speaker,
                    forwardText: forwardText
                )
            ))
        }

        let total = pending.count
        for (idx, item) in pending.enumerated() {
            let isFirst = idx == 0
            let isLast = idx == total - 1
            output.append(
                ChatTranscriptRow(
                    id: item.id,
                    messageId: message.id,
                    topPadding: isFirst ? Spacing.xs : 4,
                    bottomPadding: isLast ? Spacing.sm : 4,
                    fingerprint: item.fingerprint,
                    kind: item.kind
                )
            )
        }
    }

    private static func groupBubbleItems(_ blocks: [ContentBlock]) -> [AssistantRenderItem] {
        var items: [AssistantRenderItem] = []
        var tools: [ToolUseBlock] = []

        func flushTools() {
            guard !tools.isEmpty else { return }
            items.append(.tools(tools))
            tools.removeAll()
        }

        for block in blocks {
            if case .tool(let tool) = block {
                tools.append(tool)
            } else {
                flushTools()
                items.append(.block(block))
            }
        }
        flushTools()
        return items
    }
}
