import Foundation

/// The canonical, runtime-agnostic event stream.
///
/// Wire shape: `{"type": "...", ...}`. `type` is the discriminator; an unknown tag decodes to
/// `.unknown` so a newer daemon cannot crash an older client.
public enum NormalizedEvent: Decodable, Equatable, Sendable {
    public struct Status: Decodable, Equatable, Sendable {
        public let label: String
        public let model: String?
        public let sessionId: String?
        public let runtime: String?
        public let ttftMs: Int64?
        public let terminal: Bool?
    }

    public struct TextDelta: Decodable, Equatable, Sendable {
        public let delta: String

        public init(delta: String) {
            self.delta = delta
        }
    }

    public struct ThinkingDelta: Decodable, Equatable, Sendable {
        public let delta: String

        public init(delta: String) {
            self.delta = delta
        }
    }

    public struct ThinkingStart: Decodable, Equatable, Sendable {
        public init() {}
    }

    public struct ToolUse: Decodable, Equatable, Sendable {
        public let id: String
        public let name: String
        public let input: JSONValue?
    }

    public struct ToolResult: Decodable, Equatable, Sendable {
        public let toolUseId: String?
        public let content: String
        public let isError: Bool?
        /// The daemon synthesized this result because the run ended with the tool in flight.
        public let interrupted: Bool?

        public init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            toolUseId = try container.decodeIfPresent(String.self, forKey: .toolUseId)
            content = try container.decodeIfPresent(String.self, forKey: .content) ?? ""
            isError = try container.decodeIfPresent(Bool.self, forKey: .isError)
            interrupted = try container.decodeIfPresent(Bool.self, forKey: .interrupted)
        }

        private enum CodingKeys: String, CodingKey {
            case toolUseId, content, isError, interrupted
        }
    }

    public struct Usage: Decodable, Equatable, Sendable {
        public let usage: JSONValue?
        public let costUsd: Double?
        public let durationMs: Double?
        public let stopReason: String?
        public let isError: Bool?
        /// Input side of this session's most recent request. Absent = this frame carries no
        /// such information (keep the last known value; never treat absent as 0).
        public let contextTokens: Int64?
        /// Window capacity. `nil` means "occupied is known, capacity is unknown".
        public let contextWindow: Int64?
    }

    public struct TurnEnd: Decodable, Equatable, Sendable {
        public let stopReason: String
    }

    public struct ErrorEvent: Decodable, Equatable, Sendable {
        public let code: String?
        public let message: String
        public let terminal: Bool?
    }

    public struct PermissionRequest: Decodable, Equatable, Sendable {
        public let permissionId: String
        public let toolName: String
        public let toolInput: JSONValue?
        public let status: String?
    }

    /// Builtin auto-compaction summarized older turns; informational only.
    public struct ContextCompacted: Decodable, Equatable, Sendable {
        public let beforeTokens: Int64
        public let afterTokens: Int64

        public init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            beforeTokens = try container.decodeIfPresent(Int64.self, forKey: .beforeTokens) ?? 0
            afterTokens = try container.decodeIfPresent(Int64.self, forKey: .afterTokens) ?? 0
        }

        private enum CodingKeys: String, CodingKey {
            case beforeTokens, afterTokens
        }
    }

    public struct Question: Decodable, Equatable, Sendable {
        public let toolUseId: String
        public let questions: [QuestionDto]
        /// Builtin only: the run blocks on this pending permission; the answer
        /// goes back through the permission-decision endpoint.
        public let permissionId: String?
        /// Replay only: `allowed` | `denied` | `timed_out`. Non-nil means the
        /// question is settled and must not invite another answer.
        public let answerStatus: String?
        /// Replay only: the labels the user picked, keyed by `QuestionDto.id`.
        /// A settled card uses it to show the choice instead of a blank form.
        public let answers: [String: [String]]?
        /// Replay only: the free-text answer, when the user typed one.
        public let answerText: String?

        public init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            toolUseId = try container.decode(String.self, forKey: .toolUseId)
            questions = try container.decodeIfPresent([QuestionDto].self, forKey: .questions) ?? []
            permissionId = try container.decodeIfPresent(String.self, forKey: .permissionId)
            answerStatus = try container.decodeIfPresent(String.self, forKey: .answerStatus)
            answers = try container.decodeIfPresent([String: [String]].self, forKey: .answers)
            answerText = try container.decodeIfPresent(String.self, forKey: .answerText)
        }

        private enum CodingKeys: String, CodingKey {
            case toolUseId, questions, permissionId, answerStatus, answers, answerText
        }
    }

    public struct UserMessage: Decodable, Equatable, Sendable {
        public let messageId: Int64
        public let turnId: String?
        public let runId: String?
        public let commandId: String?
        public let text: String
        public let attachmentIds: [String]
        public let createdAt: Int64

        public init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            messageId = try container.decodeIfPresent(Int64.self, forKey: .messageId) ?? 0
            turnId = try container.decodeIfPresent(String.self, forKey: .turnId)
            runId = try container.decodeIfPresent(String.self, forKey: .runId)
            commandId = try container.decodeIfPresent(String.self, forKey: .commandId)
            text = try container.decodeIfPresent(String.self, forKey: .text) ?? ""
            attachmentIds = try container.decodeIfPresent([String].self, forKey: .attachmentIds) ?? []
            createdAt = try container.decodeIfPresent(Int64.self, forKey: .createdAt) ?? 0
        }

        private enum CodingKeys: String, CodingKey {
            case messageId, turnId, runId, commandId, text, attachmentIds, createdAt
        }
    }

    case status(Status)
    case textDelta(TextDelta)
    case thinkingDelta(ThinkingDelta)
    case thinkingStart(ThinkingStart)
    case toolUse(ToolUse)
    case toolResult(ToolResult)
    case usage(Usage)
    case turnEnd(TurnEnd)
    case contextCompacted(ContextCompacted)
    case error(ErrorEvent)
    case permissionRequest(PermissionRequest)
    case question(Question)
    case userMessage(UserMessage)
    case unknown(type: String)

    private enum CodingKeys: String, CodingKey {
        case type
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let type = try container.decode(String.self, forKey: .type)

        switch type {
        case "status":
            self = .status(try Status(from: decoder))
        case "text_delta":
            self = .textDelta(try TextDelta(from: decoder))
        case "thinking_delta":
            self = .thinkingDelta(try ThinkingDelta(from: decoder))
        case "thinking_start":
            self = .thinkingStart(try ThinkingStart(from: decoder))
        case "tool_use":
            self = .toolUse(try ToolUse(from: decoder))
        case "tool_result":
            self = .toolResult(try ToolResult(from: decoder))
        case "usage":
            self = .usage(try Usage(from: decoder))
        case "turn_end":
            self = .turnEnd(try TurnEnd(from: decoder))
        case "context_compacted":
            self = .contextCompacted(try ContextCompacted(from: decoder))
        case "error":
            self = .error(try ErrorEvent(from: decoder))
        case "permission_request":
            self = .permissionRequest(try PermissionRequest(from: decoder))
        case "question":
            self = .question(try Question(from: decoder))
        case "user_message":
            self = .userMessage(try UserMessage(from: decoder))
        default:
            self = .unknown(type: type)
        }
    }
}

/// `AskUserQuestion` 的一个选项。
public struct QuestionOptionDto: Decodable, Equatable, Sendable {
    public let label: String
    public let description: String?
}

/// `AskUserQuestion` 里的单个问题。
public struct QuestionDto: Decodable, Equatable, Sendable {
    /// Blocking answers are keyed by this id (Codex supplies it; builtin adds one).
    public let id: String?
    public let question: String
    public let header: String?
    public let multiSelect: Bool?
    public let options: [QuestionOptionDto]

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decodeIfPresent(String.self, forKey: .id)
        question = try container.decode(String.self, forKey: .question)
        header = try container.decodeIfPresent(String.self, forKey: .header)
        multiSelect = try container.decodeIfPresent(Bool.self, forKey: .multiSelect)
        options = try container.decodeIfPresent([QuestionOptionDto].self, forKey: .options) ?? []
    }

    private enum CodingKeys: String, CodingKey {
        case id, question, header, multiSelect, options
    }
}

/// One SSE frame: `{ runId, seq, event }`; room frames also carry `roomSeq`, `taskId`, `agentId`.
public struct SSEFrame: Decodable, Equatable, Sendable {
    public let runId: String
    public let seq: Int64
    public let event: NormalizedEvent
    public let roomSeq: Int64?
    public let taskId: String?
    public let agentId: String?

    public init(
        runId: String,
        seq: Int64,
        event: NormalizedEvent,
        roomSeq: Int64? = nil,
        taskId: String? = nil,
        agentId: String? = nil
    ) {
        self.runId = runId
        self.seq = seq
        self.event = event
        self.roomSeq = roomSeq
        self.taskId = taskId
        self.agentId = agentId
    }
}

/// `GET /api/runs/:id/events` replay response.
public struct EventsResponse: Decodable, Equatable, Sendable {
    public let runId: String
    public let events: [SSEFrame]

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        runId = try container.decode(String.self, forKey: .runId)
        events = try container.decodeIfPresent([SSEFrame].self, forKey: .events) ?? []
    }

    private enum CodingKeys: String, CodingKey {
        case runId, events
    }
}

/// `POST /api/runs/events/batch` request body.
public struct BatchRunEventsRequest: Encodable, Equatable, Sendable {
    public let runIds: [String]

    public init(runIds: [String]) {
        self.runIds = runIds
    }
}

/// `POST /api/runs/events/batch` response body.
public struct BatchRunEventsResponse: Decodable, Equatable, Sendable {
    public let eventsByRunId: [String: [SSEFrame]]

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        eventsByRunId = try container.decodeIfPresent([String: [SSEFrame]].self, forKey: .eventsByRunId) ?? [:]
    }

    private enum CodingKeys: String, CodingKey {
        case eventsByRunId
    }
}

/// `POST /api/attachments` — immutable image metadata.
public struct AttachmentDto: Decodable, Equatable, Sendable {
    public let id: String
    public let mediaType: String
    public let bytes: Int
    public let width: Int
    public let height: Int
    public let sha256: String
}

/// `POST /api/permissions/:id/decision` request body.
public struct PermissionDecisionRequest: Encodable, Equatable, Sendable {
    public let decision: String
    public let reason: String?
    /// Answers for `UserInput` requests; returned to the provider and never persisted.
    public let response: JSONValue?

    public init(decision: String, reason: String? = nil, response: JSONValue? = nil) {
        self.decision = decision
        self.reason = reason
        self.response = response
    }
}
