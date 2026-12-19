import Foundation
import PabootProtocol

/// One row in the transcript.
struct ChatUiMessage: Equatable, Identifiable {
    enum Role: Equatable {
        case user
        case assistant
        case divider
    }

    let id: String
    let role: Role
    var text: String = ""
    /// Send time (epoch ms) for a user row; 0 when an old history has none.
    var sentAt: Int64 = 0
    /// Image attachment ids for a user row.
    var attachmentIds: [String] = []
    var blocks: [ContentBlock] = []
    var usage: UsageInfo?
    var error: String?
    var done: Bool = true
    var turnId: String?
    var runId: String?
    var commandId: String?
    var serverMessageId: Int64?
    /// 谁说的。nil = 未知（老 daemon 的历史，或单聊里唯一的那个）。
    ///
    /// 群聊里靠它区分发言人 —— 一条时间线，不分栏也不分标签页。
    var agentId: String?
    /// 显示名；由会话成员列表解析，避免每条消息各带一份。
    var agentName: String?
}

/// One image picked in the composer, before or after upload.
struct ChatAttachmentDraft: Identifiable, Equatable {
    let id: String
    var remoteId: String?
    var previewData: Data
    var uploading: Bool = false
    var error: String?
}

/// Ordered assistant content. Tool calls and questions keep their arrival order.
enum ContentBlock: Equatable {
    case text(String)
    case thinking(ThinkingBlock)
    case tool(ToolUseBlock)
    case question(QuestionBlock)
    /// System notice (auto-compaction); not model output.
    case notice(String)
}

/// A thinking card. The runtime's reasoning text is deliberately not sent, so the
/// card is an empty, collapsible marker that spins while the block is active.
struct ThinkingBlock: Equatable {
    var active: Bool = true
}

struct ToolUseBlock: Equatable {
    var id: String
    var name: String
    var input: JSONValue?
    var result: String?
    var isError: Bool = false
    /// The run ended before the tool returned (cancel / crash / idle timeout).
    var interrupted: Bool = false
    var running: Bool = true
}

struct QuestionBlock: Equatable {
    var toolUseId: String
    var questions: [QuestionDto]
    var answered: Bool = false
    /// Replay only: `allowed` | `denied` | `timed_out`; non-nil means settled.
    var answerStatus: String?
    /// Replay only: what the user picked, keyed by question id.
    var answers: [String: [String]]?
    /// Replay only: the free-text answer, when one was typed.
    var answerText: String?
    /// Non-nil for builtin's blocking questions: the answer is submitted through
    /// the permission-decision endpoint and the run continues.
    var permissionId: String?
}

struct UsageInfo: Equatable {
    var inputTokens: Int64?
    var outputTokens: Int64?
    var costUsd: Double?
}

/// `contextTokens` is how full the window is now; it can go down after compaction,
/// unlike `UsageInfo` which is the per-run total.
struct ContextUsage: Equatable {
    var tokens: Int64
    /// `nil` means the runtime does not report a window (Claude).
    var window: Int64?

    var percent: Int? {
        guard let window, window > 0 else { return nil }
        return min(max(Int((Double(tokens) * 100 / Double(window)).rounded()), 0), 100)
    }

    var display: String {
        if let window, window > 0 {
            return "\(Formatters.tokens(tokens)) / \(Formatters.tokens(window)) · \(percent ?? 0)%"
        }
        return "\(Formatters.tokens(tokens)) tokens"
    }
}

struct TodoItem: Equatable {
    var content: String
    var status: String
}

struct PendingPermission: Equatable {
    var permissionId: String
    var runId: String?
    var toolName: String
    var toolInput: JSONValue?
    var status: String
}

/// Parse `TodoWrite` input: `{ "todos": [{content, status}, ...] }`.
func parseTodos(_ input: JSONValue?) -> [TodoItem] {
    guard case .object(let object)? = input,
          case .array(let items)? = object["todos"] else {
        return []
    }

    return items.compactMap { item in
        guard case .object(let fields) = item,
              case .string(let content)? = fields["content"] else {
            return nil
        }
        let status: String
        if case .string(let value)? = fields["status"] {
            status = value
        } else {
            status = "pending"
        }
        return TodoItem(content: content, status: status)
    }
}

/// 快捷输入栏显隐状态本地持久化（按 `agent:<id>` 或 `session:<id>` 分别记录）。
enum QuickPromptPreferences {
    private static let keyPrefix = "quick_prompt_bar."

    static func isBarVisible(scopeKey: String, defaultVisible: Bool) -> Bool {
        let key = keyPrefix + scopeKey
        if UserDefaults.standard.object(forKey: key) == nil {
            return defaultVisible
        }
        return UserDefaults.standard.bool(forKey: key)
    }

    static func setBarVisible(_ visible: Bool, scopeKey: String) {
        UserDefaults.standard.set(visible, forKey: keyPrefix + scopeKey)
    }

    static func displayTitle(for prompt: QuickPromptDto) -> String {
        let trimmedLabel = prompt.label.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedLabel.isEmpty { return trimmedLabel }
        let firstLine = prompt.content
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: true)
            .first
            .map(String.init) ?? ""
        if firstLine.count > 18 {
            return String(firstLine.prefix(18)) + "…"
        }
        return firstLine
    }
}
