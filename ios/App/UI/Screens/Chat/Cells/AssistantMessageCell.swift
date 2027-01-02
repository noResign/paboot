import Foundation
import PabootMarkdownUI
import PabootProtocol
import UIKit


enum AssistantRenderItem {
    case block(ContentBlock)
    case tools([ToolUseBlock])
}

final class AssistantMessageCell: UITableViewCell {
    static let reuseIdentifier = "AssistantMessageCell"

    private let stack = UIStackView()
    private let speakerRow = UIStackView()
    private let speakerDot = UIView()
    private let speakerLabel = UILabel()
    private let traceView = ChatRunTraceView()
    private let blockStack = UIStackView()
    private let loadingLabel = UILabel()
    private let loadingSpinner = UIActivityIndicatorView(style: .medium)
    private let loadingRow = UIStackView()
    private let footerLabel = UILabel()
    private let forwardButton = UIButton(type: .system)
    private let forwardRow = UIStackView()

    private var itemViews: [ChatBlockView] = []
    private var itemKinds: [String] = []
    private var onAnswer: ((String, String, [String: [String]]) -> Void)?
    private var onForward: (() -> Void)?

    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)

        selectionStyle = .none
        backgroundColor = .clear
        contentView.backgroundColor = .clear

        blockStack.axis = .vertical
        blockStack.spacing = 10

        loadingLabel.text = "正在生成…"
        loadingLabel.font = Typography.caption
        loadingLabel.textColor = Theme.Colors.textMuted
        // DeepSeek Harness emits its reasoning only after the server-side turn
        // finishes; this spinner is the only "working" signal during that wait.
        loadingSpinner.transform = CGAffineTransform(scaleX: 0.65, y: 0.65)
        loadingSpinner.color = Theme.Colors.thinking
        loadingRow.axis = .horizontal
        loadingRow.alignment = .center
        loadingRow.spacing = 6
        loadingRow.addArrangedSubview(loadingSpinner)
        loadingRow.addArrangedSubview(loadingLabel)
        loadingRow.isHidden = true

        footerLabel.font = Typography.caption
        footerLabel.numberOfLines = 0
        footerLabel.isHidden = true

        var forwardConfig = UIButton.Configuration.plain()
        forwardConfig.title = "发送到其他会话"
        forwardConfig.image = UIImage(
            systemName: "arrowshape.turn.up.right",
            withConfiguration: UIImage.SymbolConfiguration(pointSize: 11, weight: .medium)
        )
        forwardConfig.imagePadding = 4
        forwardConfig.contentInsets = NSDirectionalEdgeInsets(top: 2, leading: 0, bottom: 2, trailing: 6)
        forwardConfig.baseForegroundColor = Theme.Colors.textSecondary
        forwardConfig.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { incoming in
            var out = incoming
            out.font = Typography.caption
            return out
        }
        forwardButton.configuration = forwardConfig
        forwardButton.addAction(UIAction { [weak self] _ in self?.onForward?() }, for: .touchUpInside)
        forwardRow.axis = .horizontal
        forwardRow.alignment = .center
        forwardRow.addArrangedSubview(forwardButton)
        forwardRow.addArrangedSubview(UIView())
        forwardRow.isHidden = true

        stack.axis = .vertical
        stack.spacing = 8
        stack.translatesAutoresizingMaskIntoConstraints = false
        // 发言人：群聊里唯一需要的区分（名字 + 稳定色点）。单聊时整行隐藏。
        speakerDot.translatesAutoresizingMaskIntoConstraints = false
        speakerDot.widthAnchor.constraint(equalToConstant: 7).isActive = true
        speakerDot.heightAnchor.constraint(equalToConstant: 7).isActive = true
        speakerDot.layer.cornerRadius = 3.5
        speakerLabel.font = Typography.caption
        speakerLabel.textColor = Theme.Colors.textSecondary
        speakerRow.axis = .horizontal
        speakerRow.spacing = 6
        speakerRow.alignment = .center
        speakerRow.addArrangedSubview(speakerDot)
        speakerRow.addArrangedSubview(speakerLabel)
        speakerRow.isHidden = true
        traceView.isHidden = true
        stack.addArrangedSubview(speakerRow)
        stack.addArrangedSubview(traceView)
        stack.addArrangedSubview(blockStack)
        stack.addArrangedSubview(loadingRow)
        stack.addArrangedSubview(footerLabel)
        stack.addArrangedSubview(forwardRow)
        contentView.addSubview(stack)

        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: Spacing.md),
            stack.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -Spacing.md),
            stack.topAnchor.constraint(equalTo: contentView.topAnchor, constant: Spacing.xs),
            stack.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -Spacing.sm),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        traceView.resetForReuse()
        traceView.isHidden = true
        blockStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        itemViews = []
        itemKinds = []
        loadingRow.isHidden = true
        loadingSpinner.stopAnimating()
        footerLabel.isHidden = true
    }

    /// 稳定散布色：同一个助手在任何界面都是同一个颜色。
    /// 按 id 散列而不是名字 —— 改名不该换颜色，否则用户会以为是另一个人。
    static func agentColor(_ id: String) -> UIColor {
        let palette: [UIColor] = [
            UIColor(red: 0.36, green: 0.55, blue: 0.94, alpha: 1),
            UIColor(red: 0.08, green: 0.72, blue: 0.65, alpha: 1),
            UIColor(red: 0.96, green: 0.62, blue: 0.04, alpha: 1),
            UIColor(red: 0.93, green: 0.28, blue: 0.59, alpha: 1),
            UIColor(red: 0.55, green: 0.36, blue: 0.96, alpha: 1),
            UIColor(red: 0.06, green: 0.73, blue: 0.51, alpha: 1),
        ]
        let hash = id.unicodeScalars.reduce(0) { ($0 &* 31 &+ Int($1.value)) & 0x7FFF_FFFF }
        return palette[hash % palette.count]
    }

    func configure(
        message: ChatUiMessage,
        streaming: Bool,
        onForward: (() -> Void)? = nil,
        onAnswer: @escaping (String, String, [String: [String]]) -> Void
    ) {
        self.onAnswer = onAnswer
        self.onForward = onForward

        if let name = message.agentName {
            speakerRow.isHidden = false
            speakerLabel.text = name
            speakerDot.backgroundColor = Self.agentColor(message.agentId ?? name)
        } else {
            speakerRow.isHidden = true
        }

        let live = streaming && !message.done
        let split = splitAssistantTrace(message.blocks)
        let hasAnyTrace = !split.traceBlocks.isEmpty || !message.todos.isEmpty
        let showsTrace = hasAnyTrace || live
        let wasTraceHidden = traceView.isHidden
        traceView.isHidden = !showsTrace
        if showsTrace {
            traceView.configure(
                traceKey: message.runId ?? message.id,
                traceBlocks: split.traceBlocks,
                allBlocks: message.blocks,
                todos: message.todos,
                live: live
            )
        }
        let traceChanged = wasTraceHidden != traceView.isHidden

        // 正文与提问卡按真实先后顺序渲染：回答提问后继续写出的正文留在卡片下方。
        let visibleBlocks = split.bubbleItems

        let items = Self.renderItems(visibleBlocks)
        let kinds = items.map(Self.kind)
        let structureChanged = kinds != itemKinds
        if structureChanged {
            rebuild(items: items)
        }

        for (view, item) in zip(itemViews, items) {
            view.updateItem(item, streaming: streaming)
        }

        let wasLoading = !loadingRow.isHidden
        let showsLoading = false
        loadingRow.isHidden = !showsLoading
        loadingSpinner.stopAnimating()
        let loadingChanged = wasLoading != !loadingRow.isHidden

        let wasFooterHidden = footerLabel.isHidden
        if let error = message.error, !error.isEmpty {
            footerLabel.text = error
            footerLabel.textColor = Theme.Colors.error
            footerLabel.isHidden = false
        } else {
            footerLabel.isHidden = true
        }
        let footerChanged = wasFooterHidden != footerLabel.isHidden

        let wasForwardHidden = forwardRow.isHidden
        let hasForwardText = !split.finalText.isEmpty || message.blocks.contains { block in
            if case .text(let t) = block {
                return !t.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            }
            return false
        }
        forwardRow.isHidden = !(onForward != nil && message.done && hasForwardText)
        let forwardChanged = wasForwardHidden != forwardRow.isHidden

        if traceChanged || structureChanged || loadingChanged || footerChanged || forwardChanged {
            notifyEnclosingTableHeightChanged(animated: false)
        }
    }

    private func rebuild(items: [AssistantRenderItem]) {
        let kinds = items.map(Self.kind)
        var unchangedCount = 0
        for (oldKind, newKind) in zip(itemKinds, kinds) {
            guard oldKind == newKind else { break }
            unchangedCount += 1
        }
        for view in itemViews.dropFirst(unchangedCount) {
            view.removeFromSuperview()
        }
        itemViews = Array(itemViews.prefix(unchangedCount))

        for item in items.dropFirst(unchangedCount) {
            let view: ChatBlockView
            switch item {
            case .tools:
                view = ChatToolGroupView(frame: .zero)
            case .block(.text):
                view = ChatTextBlockView(frame: .zero)
            case .block(.thinking):
                view = ChatThinkingBlockView(frame: .zero)
            case .block(.question):
                let questionView = ChatQuestionCardView(frame: .zero)
                questionView.onSubmit = { [weak self] toolUseId, text, answers in
                    self?.onAnswer?(toolUseId, text, answers)
                }
                view = questionView
            case .block(.notice):
                view = ChatNoticeView(frame: .zero)
            case .block(.tool):
                view = ChatBlockView(frame: .zero)
            }
            itemViews.append(view)
            blockStack.addArrangedSubview(view)
        }
        itemKinds = kinds
    }

    private static func renderItems(_ blocks: [ContentBlock]) -> [AssistantRenderItem] {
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

    private static func kind(_ item: AssistantRenderItem) -> String {
        switch item {
        case .tools(let tools):
            return "tools:\(tools.first?.id ?? "")"
        case .block(.text):
            return "text"
        case .block(.thinking):
            return "thinking"
        case .block(.question(let question)):
            return "question:\(question.toolUseId)"
        case .block(.notice):
            return "notice"
        case .block(.tool):
            return "tool"
        }
    }
}
