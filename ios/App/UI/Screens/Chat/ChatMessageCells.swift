import Foundation
import PabootMarkdownUI
import PabootProtocol
import UIKit

// MARK: - User

final class UserMessageCell: UITableViewCell {
    static let reuseIdentifier = "UserMessageCell"

    private let bubble = UIView()
    private let label = UILabel()
    private let timeLabel = UILabel()
    private let attachmentsStack = UIStackView()

    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)

        selectionStyle = .none
        backgroundColor = .clear
        contentView.backgroundColor = .clear

        // Tinted, not full accent: a strong green bubble every other message
        // pulled the eye away from the assistant's answer.
        bubble.backgroundColor = Theme.Colors.primary.withAlphaComponent(0.24)
        bubble.layer.cornerRadius = Radius.bubble
        bubble.translatesAutoresizingMaskIntoConstraints = false

        label.numberOfLines = 0
        label.font = Typography.body
        label.textColor = Theme.Colors.textPrimary
        label.translatesAutoresizingMaskIntoConstraints = false
        bubble.addSubview(label)

        timeLabel.font = Typography.caption
        timeLabel.textColor = Theme.Colors.textMuted
        timeLabel.textAlignment = .right
        timeLabel.translatesAutoresizingMaskIntoConstraints = false

        attachmentsStack.axis = .horizontal
        attachmentsStack.spacing = 6
        attachmentsStack.translatesAutoresizingMaskIntoConstraints = false

        contentView.addSubview(attachmentsStack)
        contentView.addSubview(bubble)
        contentView.addSubview(timeLabel)

        NSLayoutConstraint.activate([
            label.topAnchor.constraint(equalTo: bubble.topAnchor, constant: 9),
            label.bottomAnchor.constraint(equalTo: bubble.bottomAnchor, constant: -9),
            label.leadingAnchor.constraint(equalTo: bubble.leadingAnchor, constant: 13),
            label.trailingAnchor.constraint(equalTo: bubble.trailingAnchor, constant: -13),

            attachmentsStack.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -Spacing.md),
            attachmentsStack.leadingAnchor.constraint(greaterThanOrEqualTo: contentView.leadingAnchor, constant: 56),
            attachmentsStack.topAnchor.constraint(equalTo: contentView.topAnchor, constant: Spacing.xs),

            bubble.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -Spacing.md),
            bubble.leadingAnchor.constraint(greaterThanOrEqualTo: contentView.leadingAnchor, constant: 56),
            bubble.topAnchor.constraint(equalTo: attachmentsStack.bottomAnchor, constant: 4),

            timeLabel.topAnchor.constraint(equalTo: bubble.bottomAnchor, constant: 4),
            timeLabel.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -Spacing.md),
            timeLabel.leadingAnchor.constraint(greaterThanOrEqualTo: contentView.leadingAnchor, constant: 56),
            timeLabel.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -Spacing.xs),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(
        text: String,
        sentAt: Int64,
        attachmentIds: [String] = [],
        loadImage: ((String, @escaping (UIImage?) -> Void) -> Void)? = nil
    ) {
        label.text = text
        let time = Formatters.messageTime(fromMilliseconds: sentAt)
        timeLabel.text = time
        timeLabel.isHidden = time.isEmpty

        attachmentsStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        attachmentsStack.isHidden = attachmentIds.isEmpty
        for id in attachmentIds.prefix(8) {
            let imageView = UIImageView()
            imageView.contentMode = .scaleAspectFill
            imageView.clipsToBounds = true
            imageView.layer.cornerRadius = 9
            imageView.backgroundColor = Theme.Colors.surface2
            imageView.translatesAutoresizingMaskIntoConstraints = false
            NSLayoutConstraint.activate([
                imageView.widthAnchor.constraint(equalToConstant: 68),
                imageView.heightAnchor.constraint(equalToConstant: 68),
            ])
            attachmentsStack.addArrangedSubview(imageView)
            loadImage?(id) { [weak imageView] image in
                guard let image else { return }
                DispatchQueue.main.async { imageView?.image = image }
            }
        }
    }
}

// MARK: - Assistant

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

        var visibleBlocks: [ContentBlock] = []
        if !split.finalText.isEmpty {
            visibleBlocks.append(.text(split.finalText))
        }
        visibleBlocks.append(contentsOf: split.outsideBlocks)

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

// MARK: - Inline Run Trace + Steps Card

/// 与桌面端 `RunTrace` / Android `RunTraceSection` 对齐的可折叠运行轨迹与内嵌步骤卡片：
/// - 已完成 run 默认收起，仅保留一行摘要与 `done/total 步` 进度环；
/// - 运行中若有步骤清单，自动展开步骤卡片，结束后自动收起。
final class ChatRunTraceView: UIView {
    private let rootStack = UIStackView()
    private let headerRow = UIStackView()
    private let liveSpinner = UIActivityIndicatorView(style: .medium)
    private let summaryLabel = UILabel()
    private let chevronLabel = UILabel()
    private let stepsPill = UIStackView()
    private let stepsRing = StepProgressRingView()
    private let stepsCountLabel = UILabel()

    private let stepsCard = UIView()
    private let stepsScrollView = UIScrollView()
    private let stepsStack = UIStackView()

    private let treeContainer = UIView()
    private let hairline = UIView()
    private let treeScrollView = UIScrollView()
    private let treeStack = UIStackView()

    private var currentTraceKey: String?
    private var userExpanded: Bool?
    private var lastTraceBlocks: [ContentBlock] = []
    private var lastTodos: [TodoItem] = []
    private var lastLive = false
    private var itemViews: [ChatBlockView] = []
    private var itemKinds: [String] = []

    override init(frame: CGRect) {
        super.init(frame: frame)
        translatesAutoresizingMaskIntoConstraints = false

        liveSpinner.color = Theme.Colors.primary
        liveSpinner.hidesWhenStopped = true
        liveSpinner.transform = CGAffineTransform(scaleX: 0.65, y: 0.65)

        summaryLabel.font = Typography.caption
        summaryLabel.textColor = Theme.Colors.textSecondary
        summaryLabel.numberOfLines = 1
        summaryLabel.lineBreakMode = .byTruncatingTail

        chevronLabel.font = Typography.caption
        chevronLabel.textColor = Theme.Colors.textMuted
        chevronLabel.setContentHuggingPriority(.required, for: .horizontal)

        stepsRing.translatesAutoresizingMaskIntoConstraints = false
        stepsRing.widthAnchor.constraint(equalToConstant: 13).isActive = true
        stepsRing.heightAnchor.constraint(equalToConstant: 13).isActive = true

        stepsCountLabel.font = Typography.caption
        stepsCountLabel.textColor = Theme.Colors.textPrimary
        stepsCountLabel.setContentHuggingPriority(.required, for: .horizontal)

        stepsPill.axis = .horizontal
        stepsPill.alignment = .center
        stepsPill.spacing = 4
        stepsPill.addArrangedSubview(stepsRing)
        stepsPill.addArrangedSubview(stepsCountLabel)
        stepsPill.isHidden = true

        headerRow.axis = .horizontal
        headerRow.alignment = .center
        headerRow.spacing = 6
        headerRow.isUserInteractionEnabled = true
        headerRow.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(handleToggle)))
        headerRow.addArrangedSubview(liveSpinner)
        headerRow.addArrangedSubview(summaryLabel)
        headerRow.addArrangedSubview(chevronLabel)
        headerRow.addArrangedSubview(stepsPill)
        headerRow.addArrangedSubview(UIView())

        // Steps checklist card
        stepsCard.backgroundColor = Theme.Colors.surface
        stepsCard.layer.cornerRadius = 12
        stepsCard.layer.borderWidth = 1
        stepsCard.layer.borderColor = Theme.Colors.border.cgColor
        stepsCard.isHidden = true

        stepsStack.axis = .vertical
        stepsStack.spacing = 7
        stepsStack.translatesAutoresizingMaskIntoConstraints = false

        stepsScrollView.showsVerticalScrollIndicator = true
        stepsScrollView.alwaysBounceVertical = false
        stepsScrollView.translatesAutoresizingMaskIntoConstraints = false
        stepsScrollView.addSubview(stepsStack)
        stepsCard.addSubview(stepsScrollView)

        let stepsHeightMatch = stepsScrollView.heightAnchor.constraint(equalTo: stepsStack.heightAnchor)
        stepsHeightMatch.priority = .defaultHigh
        NSLayoutConstraint.activate([
            stepsScrollView.topAnchor.constraint(equalTo: stepsCard.topAnchor, constant: 10),
            stepsScrollView.bottomAnchor.constraint(equalTo: stepsCard.bottomAnchor, constant: -10),
            stepsScrollView.leadingAnchor.constraint(equalTo: stepsCard.leadingAnchor, constant: 12),
            stepsScrollView.trailingAnchor.constraint(equalTo: stepsCard.trailingAnchor, constant: -12),
            stepsStack.topAnchor.constraint(equalTo: stepsScrollView.contentLayoutGuide.topAnchor),
            stepsStack.bottomAnchor.constraint(equalTo: stepsScrollView.contentLayoutGuide.bottomAnchor),
            stepsStack.leadingAnchor.constraint(equalTo: stepsScrollView.contentLayoutGuide.leadingAnchor),
            stepsStack.trailingAnchor.constraint(equalTo: stepsScrollView.contentLayoutGuide.trailingAnchor),
            stepsStack.widthAnchor.constraint(equalTo: stepsScrollView.frameLayoutGuide.widthAnchor),
            stepsHeightMatch,
            stepsScrollView.heightAnchor.constraint(lessThanOrEqualToConstant: 220),
        ])

        // Trace tree with left hairline + bounded scrollable container
        treeContainer.isHidden = true
        hairline.backgroundColor = Theme.Colors.border
        hairline.translatesAutoresizingMaskIntoConstraints = false

        treeStack.axis = .vertical
        treeStack.spacing = 6
        treeStack.translatesAutoresizingMaskIntoConstraints = false

        treeScrollView.showsVerticalScrollIndicator = true
        treeScrollView.alwaysBounceVertical = false
        treeScrollView.translatesAutoresizingMaskIntoConstraints = false
        treeScrollView.addSubview(treeStack)

        treeContainer.addSubview(hairline)
        treeContainer.addSubview(treeScrollView)

        let treeHeightMatch = treeScrollView.heightAnchor.constraint(equalTo: treeStack.heightAnchor)
        treeHeightMatch.priority = .defaultHigh
        NSLayoutConstraint.activate([
            hairline.leadingAnchor.constraint(equalTo: treeContainer.leadingAnchor, constant: 5),
            hairline.topAnchor.constraint(equalTo: treeContainer.topAnchor),
            hairline.bottomAnchor.constraint(equalTo: treeContainer.bottomAnchor),
            hairline.widthAnchor.constraint(equalToConstant: 1),

            treeScrollView.topAnchor.constraint(equalTo: treeContainer.topAnchor),
            treeScrollView.bottomAnchor.constraint(equalTo: treeContainer.bottomAnchor),
            treeScrollView.leadingAnchor.constraint(equalTo: hairline.trailingAnchor, constant: 10),
            treeScrollView.trailingAnchor.constraint(equalTo: treeContainer.trailingAnchor),

            treeStack.topAnchor.constraint(equalTo: treeScrollView.contentLayoutGuide.topAnchor),
            treeStack.bottomAnchor.constraint(equalTo: treeScrollView.contentLayoutGuide.bottomAnchor),
            treeStack.leadingAnchor.constraint(equalTo: treeScrollView.contentLayoutGuide.leadingAnchor),
            treeStack.trailingAnchor.constraint(equalTo: treeScrollView.contentLayoutGuide.trailingAnchor),
            treeStack.widthAnchor.constraint(equalTo: treeScrollView.frameLayoutGuide.widthAnchor),
            treeHeightMatch,
            treeScrollView.heightAnchor.constraint(lessThanOrEqualToConstant: 320),
        ])

        rootStack.axis = .vertical
        rootStack.spacing = 6
        rootStack.translatesAutoresizingMaskIntoConstraints = false
        rootStack.addArrangedSubview(headerRow)
        rootStack.addArrangedSubview(stepsCard)
        rootStack.addArrangedSubview(treeContainer)
        addSubview(rootStack)

        NSLayoutConstraint.activate([
            rootStack.topAnchor.constraint(equalTo: topAnchor),
            rootStack.bottomAnchor.constraint(equalTo: bottomAnchor),
            rootStack.leadingAnchor.constraint(equalTo: leadingAnchor),
            rootStack.trailingAnchor.constraint(equalTo: trailingAnchor),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func resetForReuse() {
        currentTraceKey = nil
        userExpanded = nil
        lastTraceBlocks = []
        lastTodos = []
        lastLive = false
        stepsStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        treeStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        itemViews = []
        itemKinds = []
        stepsCard.isHidden = true
        treeContainer.isHidden = true
        liveSpinner.stopAnimating()
    }

    func configure(
        traceKey: String,
        traceBlocks: [ContentBlock],
        allBlocks: [ContentBlock],
        todos: [TodoItem],
        live: Bool
    ) {
        if currentTraceKey != traceKey {
            currentTraceKey = traceKey
            userExpanded = nil
        }
        lastTraceBlocks = traceBlocks
        lastTodos = todos
        lastLive = live

        summaryLabel.text = describeTraceSummary(
            live: live,
            traceBlocks: traceBlocks,
            allBlocks: allBlocks
        )
        if live {
            liveSpinner.startAnimating()
        } else {
            liveSpinner.stopAnimating()
        }

        if todos.isEmpty {
            stepsPill.isHidden = true
        } else {
            let done = todos.filter { $0.status == "completed" }.count
            let ratio = CGFloat(done) / CGFloat(max(todos.count, 1))
            let allDone = done >= todos.count
            stepsRing.update(progress: ratio, accent: allDone)
            stepsCountLabel.text = "\(done)/\(todos.count) 步"
            stepsCountLabel.textColor = allDone ? Theme.Colors.textSecondary : Theme.Colors.textPrimary
            stepsPill.isHidden = false
            rebuildSteps(todos)
        }

        applyVisibility(notify: false)
    }

    private func applyVisibility(notify: Bool) {
        let hasSteps = !lastTodos.isEmpty
        let expandable = !lastTraceBlocks.isEmpty || hasSteps
        let open = expandable && (userExpanded ?? false)
        let showSteps = hasSteps && (open || (lastLive && userExpanded != false))
        let showTree = open && !lastTraceBlocks.isEmpty
        let visuallyOpen = open || showSteps

        chevronLabel.isHidden = !expandable
        chevronLabel.text = visuallyOpen ? "▾" : "▸"
        stepsCard.isHidden = !showSteps
        treeContainer.isHidden = !showTree

        if showTree {
            syncTreeItems(lastTraceBlocks, streaming: lastLive)
        }
        if notify {
            notifyEnclosingTableHeightChanged()
        }
    }

    @objc private func handleToggle() {
        let hasSteps = !lastTodos.isEmpty
        guard !lastTraceBlocks.isEmpty || hasSteps else { return }
        let open = userExpanded ?? false
        let showSteps = hasSteps && (open || (lastLive && userExpanded != false))
        if open {
            userExpanded = false
        } else if showSteps && lastTraceBlocks.isEmpty {
            userExpanded = false
        } else {
            userExpanded = true
        }
        applyVisibility(notify: true)
    }

    private func rebuildSteps(_ todos: [TodoItem]) {
        stepsStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        for item in todos {
            let row = UIStackView()
            row.axis = .horizontal
            row.alignment = .top
            row.spacing = 8

            let icon = UIImageView()
            icon.translatesAutoresizingMaskIntoConstraints = false
            icon.widthAnchor.constraint(equalToConstant: 15).isActive = true
            icon.heightAnchor.constraint(equalToConstant: 15).isActive = true
            icon.contentMode = .scaleAspectFit

            let label = UILabel()
            label.text = item.content
            label.numberOfLines = 0

            if item.status == "completed" {
                icon.image = UIImage(systemName: "checkmark.circle")
                icon.tintColor = Theme.Colors.textMuted
                label.font = Typography.caption
                label.textColor = Theme.Colors.textMuted
            } else if item.status == "in_progress" {
                icon.image = UIImage(systemName: "pause.fill")
                icon.tintColor = Theme.Colors.textPrimary
                label.font = UIFont.systemFont(ofSize: Typography.caption.pointSize, weight: .medium)
                label.textColor = Theme.Colors.textPrimary
            } else {
                icon.image = UIImage(systemName: "circle")
                icon.tintColor = Theme.Colors.textMuted
                label.font = Typography.caption
                label.textColor = Theme.Colors.textPrimary
            }

            row.addArrangedSubview(icon)
            row.addArrangedSubview(label)
            stepsStack.addArrangedSubview(row)
        }
    }

    private func syncTreeItems(_ blocks: [ContentBlock], streaming: Bool) {
        var items: [AssistantRenderItem] = []
        var tools: [ToolUseBlock] = []
        func flush() {
            guard !tools.isEmpty else { return }
            items.append(.tools(tools))
            tools.removeAll()
        }
        for block in blocks {
            if case .tool(let tool) = block {
                tools.append(tool)
            } else {
                flush()
                items.append(.block(block))
            }
        }
        flush()

        let kinds = items.map { item -> String in
            switch item {
            case .tools(let list): return "tools:\(list.first?.id ?? "")"
            case .block(.thinking): return "thinking"
            case .block(.text): return "text"
            default: return "other"
            }
        }
        if kinds != itemKinds {
            treeStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
            itemViews = []
            for item in items {
                let view: ChatBlockView
                switch item {
                case .tools:
                    view = ChatToolGroupView(frame: .zero)
                case .block(.thinking):
                    view = ChatThinkingBlockView(frame: .zero)
                case .block(.text):
                    view = ChatTextBlockView(frame: .zero)
                default:
                    view = ChatBlockView(frame: .zero)
                }
                itemViews.append(view)
                treeStack.addArrangedSubview(view)
            }
            itemKinds = kinds
        }
        for (view, item) in zip(itemViews, items) {
            view.updateItem(item, streaming: streaming)
        }
    }
}

private final class StepProgressRingView: UIView {
    private let trackLayer = CAShapeLayer()
    private let progressLayer = CAShapeLayer()
    private var progress: CGFloat = 0
    private var accent = false

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        trackLayer.fillColor = UIColor.clear.cgColor
        trackLayer.lineWidth = 1.75
        progressLayer.fillColor = UIColor.clear.cgColor
        progressLayer.lineWidth = 1.75
        progressLayer.lineCap = .round
        layer.addSublayer(trackLayer)
        layer.addSublayer(progressLayer)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func update(progress: CGFloat, accent: Bool) {
        self.progress = min(max(progress, 0), 1)
        self.accent = accent
        progressLayer.strokeEnd = self.progress
        updateColors()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let center = CGPoint(x: bounds.midX, y: bounds.midY)
        let radius = max(1, min(bounds.width, bounds.height) / 2 - 1)
        let path = UIBezierPath(
            arcCenter: center,
            radius: radius,
            startAngle: -.pi / 2,
            endAngle: .pi * 1.5,
            clockwise: true
        ).cgPath
        trackLayer.path = path
        progressLayer.path = path
        progressLayer.strokeEnd = progress
        updateColors()
    }

    private func updateColors() {
        trackLayer.strokeColor = Theme.Colors.border.cgColor
        progressLayer.strokeColor = (accent ? Theme.Colors.primary : Theme.Colors.textPrimary).cgColor
    }
}

// MARK: - Block views

class ChatBlockView: UIView {
    override init(frame: CGRect) {
        super.init(frame: frame)
        translatesAutoresizingMaskIntoConstraints = false
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func updateItem(_ item: AssistantRenderItem, streaming: Bool) {
        guard case .block(let block) = item else { return }
        update(block: block, streaming: streaming)
    }

    func update(block: ContentBlock, streaming: Bool) {}

    func applyCardBorder() {
        layer.borderColor = Theme.Colors.border.resolvedColor(with: traitCollection).cgColor
    }

    override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
        super.traitCollectionDidChange(previousTraitCollection)
        if layer.borderWidth > 0,
           traitCollection.hasDifferentColorAppearance(comparedTo: previousTraitCollection) {
            applyCardBorder()
        }
    }
}

final class ChatTextBlockView: ChatBlockView {
    /// Streaming deltas arrive roughly every 80ms. Re-parsing and re-laying out the
    /// whole Markdown document at that rate reads as flicker, so sample the text:
    /// Android does the same at ~200ms.
    private static let streamingInterval: TimeInterval = 0.2

    private let stack = UIStackView()
    private var displayedText: String?
    private var pendingText: String?
    private var pendingRender: DispatchWorkItem?
    private var lastRenderTime: TimeInterval = 0
    private lazy var documentView: MarkdownUIView = {
        let view = MarkdownUIView(style: AppMarkdownStyle.transcript())
        view.translatesAutoresizingMaskIntoConstraints = false
        return view
    }()

    override init(frame: CGRect) {
        super.init(frame: frame)

        stack.axis = .vertical
        stack.spacing = 8
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)

        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: topAnchor),
            stack.bottomAnchor.constraint(equalTo: bottomAnchor),
            stack.leadingAnchor.constraint(equalTo: leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: trailingAnchor),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func update(block: ContentBlock, streaming: Bool) {
        guard case .text(let text) = block else { return }
        guard text != displayedText else {
            // Already shown; a queued sample is stale.
            pendingText = nil
            pendingRender?.cancel()
            pendingRender = nil
            return
        }
        pendingText = text

        guard streaming else {
            pendingRender?.cancel()
            pendingRender = nil
            renderPendingText()
            return
        }

        let elapsed = Date.timeIntervalSinceReferenceDate - lastRenderTime
        if elapsed >= Self.streamingInterval {
            renderPendingText()
            return
        }
        guard pendingRender == nil else { return }
        let item = DispatchWorkItem { [weak self] in self?.renderPendingText() }
        pendingRender = item
        DispatchQueue.main.asyncAfter(
            deadline: .now() + (Self.streamingInterval - elapsed),
            execute: item
        )
    }

    private func renderPendingText() {
        pendingRender = nil
        guard let text = pendingText, text != displayedText else { return }
        pendingText = nil
        displayedText = text
        lastRenderTime = Date.timeIntervalSinceReferenceDate

        if documentView.superview == nil {
            stack.addArrangedSubview(documentView)
        }
        documentView.update(markdown: text)
        // Re-query the row height, but never animate a streamed sample: that height
        // animation on every tick is what makes the transcript shimmer.
        notifyEnclosingTableHeightChanged(animated: false)
    }

    deinit {
        pendingRender?.cancel()
    }
}

/// Thinking marker. The reasoning text is never sent, so the card is a plain,
/// non-interactive status row whose spinner is the proof the model is working.
final class ChatThinkingBlockView: ChatBlockView {
    private let headerLabel = UILabel()
    private let spinner = UIActivityIndicatorView(style: .medium)
    private var displayedActive: Bool?

    override init(frame: CGRect) {
        super.init(frame: frame)

        backgroundColor = Theme.Colors.surface
        layer.cornerRadius = 8

        spinner.color = Theme.Colors.thinking
        spinner.hidesWhenStopped = true
        spinner.transform = CGAffineTransform(scaleX: 0.8, y: 0.8)

        headerLabel.font = Typography.caption
        headerLabel.textColor = Theme.Colors.thinking

        let stack = UIStackView(arrangedSubviews: [spinner, headerLabel])
        stack.axis = .horizontal
        stack.alignment = .center
        stack.spacing = 6
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)

        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: topAnchor, constant: 10),
            stack.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -10),
            stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10),
            stack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -10),
        ])

        updateHeader(active: true)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func update(block: ContentBlock, streaming: Bool) {
        guard case .thinking(let block) = block else { return }
        guard block.active != displayedActive else { return }
        displayedActive = block.active
        if block.active {
            spinner.startAnimating()
        } else {
            spinner.stopAnimating()
        }
        updateHeader(active: block.active)
        // Hiding the spinner changes the header height by a couple of points.
        notifyEnclosingTableHeightChanged(animated: false)
    }

    private func updateHeader(active: Bool) {
        headerLabel.text = active ? "思考中" : "思考"
    }
}

/// Consecutive tool calls fold into one collapsible group.
final class ChatToolGroupView: ChatBlockView {
    private let chevronLabel = UILabel()
    private let titleLabel = UILabel()
    private let statusLabel = UILabel()
    private let actionLabel = UILabel()
    private let cardsScrollView = UIScrollView()
    private let cardsStack = UIStackView()

    private var tools: [ToolUseBlock] = []
    private var lastTools: [ToolUseBlock]?
    private var cards: [String: ChatToolCardView] = [:]
    private var expanded = false
    var isExpanded: Bool { expanded }

    override init(frame: CGRect) {
        super.init(frame: frame)

        backgroundColor = Theme.Colors.surface
        layer.cornerRadius = Radius.card
        layer.borderWidth = 1
        applyCardBorder()

        chevronLabel.font = Typography.caption
        chevronLabel.textColor = Theme.Colors.textSecondary
        chevronLabel.setContentHuggingPriority(.required, for: .horizontal)
        chevronLabel.setContentCompressionResistancePriority(.required, for: .horizontal)

        titleLabel.font = Typography.cardTitle
        titleLabel.textColor = Theme.Colors.textPrimary
        titleLabel.numberOfLines = 1
        titleLabel.lineBreakMode = .byTruncatingTail
        titleLabel.textAlignment = .left
        // Only the title absorbs slack; otherwise the chevron stretches and pushes it right.
        titleLabel.setContentHuggingPriority(.defaultLow, for: .horizontal)

        statusLabel.font = Typography.caption
        statusLabel.textColor = Theme.Colors.textMuted
        statusLabel.setContentHuggingPriority(.required, for: .horizontal)

        actionLabel.font = Typography.caption
        actionLabel.textColor = Theme.Colors.primary
        actionLabel.setContentHuggingPriority(.required, for: .horizontal)

        let header = UIStackView(
            arrangedSubviews: [chevronLabel, titleLabel, statusLabel, actionLabel]
        )
        header.axis = .horizontal
        header.alignment = .center
        header.spacing = 8
        header.isUserInteractionEnabled = true
        header.addGestureRecognizer(
            UITapGestureRecognizer(target: self, action: #selector(toggle))
        )

        cardsStack.axis = .vertical
        cardsStack.spacing = 8
        cardsStack.translatesAutoresizingMaskIntoConstraints = false

        cardsScrollView.isHidden = true
        cardsScrollView.showsVerticalScrollIndicator = true
        cardsScrollView.alwaysBounceVertical = false
        cardsScrollView.translatesAutoresizingMaskIntoConstraints = false
        cardsScrollView.addSubview(cardsStack)

        let matchContentHeight = cardsScrollView.heightAnchor.constraint(
            equalTo: cardsStack.heightAnchor
        )
        matchContentHeight.priority = .defaultHigh
        NSLayoutConstraint.activate([
            cardsStack.topAnchor.constraint(equalTo: cardsScrollView.contentLayoutGuide.topAnchor),
            cardsStack.bottomAnchor.constraint(equalTo: cardsScrollView.contentLayoutGuide.bottomAnchor),
            cardsStack.leadingAnchor.constraint(equalTo: cardsScrollView.contentLayoutGuide.leadingAnchor),
            cardsStack.trailingAnchor.constraint(equalTo: cardsScrollView.contentLayoutGuide.trailingAnchor),
            cardsStack.widthAnchor.constraint(equalTo: cardsScrollView.frameLayoutGuide.widthAnchor),
            matchContentHeight,
            cardsScrollView.heightAnchor.constraint(lessThanOrEqualToConstant: 320),
        ])

        let stack = UIStackView(arrangedSubviews: [header, cardsScrollView])
        stack.axis = .vertical
        stack.spacing = 8
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)

        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: topAnchor, constant: Spacing.sm),
            stack.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -Spacing.sm),
            stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: Spacing.sm),
            stack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -Spacing.sm),
        ])

        updateHeader()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func updateItem(_ item: AssistantRenderItem, streaming: Bool) {
        guard case .tools(let tools) = item else { return }
        guard lastTools != tools else { return }
        lastTools = tools
        self.tools = tools
        updateHeader()
        updateCards()
    }

    private func updateHeader() {
        chevronLabel.text = expanded ? "▾" : "▸"
        titleLabel.text = Self.describe(tools).title

        let status = Self.describe(tools).status
        statusLabel.text = status
        statusLabel.isHidden = status.isEmpty
        actionLabel.text = expanded ? "收起" : "展开"
    }

    private func updateCards() {
        let incoming = Set(tools.map(\.id))
        for id in Set(cards.keys).subtracting(incoming) {
            cards[id]?.removeFromSuperview()
            cards.removeValue(forKey: id)
        }

        cardsStack.arrangedSubviews.forEach { $0.removeFromSuperview() }

        for tool in tools {
            let card: ChatToolCardView
            if let existing = cards[tool.id] {
                card = existing
            } else {
                card = ChatToolCardView(frame: .zero)
                cards[tool.id] = card
            }
            card.update(tool: tool)
            cardsStack.addArrangedSubview(card)
        }

        cardsScrollView.isHidden = !expanded
    }

    @objc private func toggle() {
        setExpanded(!expanded)
    }

    func setExpanded(_ value: Bool) {
        guard expanded != value else { return }
        expanded = value
        cardsScrollView.isHidden = !expanded
        if !expanded {
            cardsScrollView.setContentOffset(.zero, animated: false)
        }
        updateHeader()
        notifyEnclosingTableHeightChanged()
    }

    private static func describe(_ tools: [ToolUseBlock]) -> (title: String, status: String) {
        var names: [String] = []
        for tool in tools where !names.contains(tool.name) {
            names.append(tool.name)
        }
        let shown = names.prefix(3).joined(separator: ", ")
        let suffix = names.count > 3 ? "…" : ""
        let title = "\(tools.count) 个工具调用 · \(shown)\(suffix)"

        var parts: [String] = []
        let running = tools.filter(\.running).count
        let failed = tools.filter(\.isError).count
        let interrupted = tools.filter(\.interrupted).count
        if running > 0 { parts.append("\(running) 个运行中") }
        if failed > 0 { parts.append("\(failed) 个失败") }
        if interrupted > 0 { parts.append("\(interrupted) 个中断") }

        return (title, parts.joined(separator: " · "))
    }
}

/// One tool inside a group; collapsed by default.
final class ChatToolCardView: ChatBlockView {
    private let spinner = UIActivityIndicatorView(style: .medium)
    private let statusIcon = UIImageView()
    private let nameLabel = UILabel()
    private let actionLabel = UILabel()
    private let bodyStack = UIStackView()

    private var tool: ToolUseBlock?
    private var lastTool: ToolUseBlock?
    private var expanded = false
    var isExpanded: Bool { expanded }

    override init(frame: CGRect) {
        super.init(frame: frame)

        backgroundColor = Theme.Colors.surface
        layer.cornerRadius = Radius.card
        layer.borderWidth = 1
        applyCardBorder()

        spinner.color = Theme.Colors.textSecondary
        spinner.hidesWhenStopped = true
        spinner.setContentHuggingPriority(.required, for: .horizontal)
        spinner.setContentCompressionResistancePriority(.required, for: .horizontal)
        spinner.translatesAutoresizingMaskIntoConstraints = false

        statusIcon.contentMode = .scaleAspectFit
        statusIcon.setContentHuggingPriority(.required, for: .horizontal)
        statusIcon.setContentCompressionResistancePriority(.required, for: .horizontal)
        statusIcon.translatesAutoresizingMaskIntoConstraints = false
        statusIcon.widthAnchor.constraint(equalToConstant: 16).isActive = true
        statusIcon.heightAnchor.constraint(equalToConstant: 16).isActive = true

        nameLabel.font = Typography.cardTitle
        nameLabel.textColor = Theme.Colors.textPrimary
        nameLabel.numberOfLines = 1
        nameLabel.lineBreakMode = .byTruncatingTail
        nameLabel.textAlignment = .left
        // Android gives the name `weight(1f)`; make it the only view that grows so the
        // icon never pushes the text toward the trailing edge.
        nameLabel.setContentHuggingPriority(.defaultLow, for: .horizontal)

        actionLabel.font = Typography.caption
        actionLabel.textColor = Theme.Colors.textSecondary
        actionLabel.setContentHuggingPriority(.required, for: .horizontal)

        let header = UIStackView(
            arrangedSubviews: [spinner, statusIcon, nameLabel, actionLabel]
        )
        header.axis = .horizontal
        header.alignment = .center
        header.spacing = 6
        header.isUserInteractionEnabled = true
        header.addGestureRecognizer(
            UITapGestureRecognizer(target: self, action: #selector(toggle))
        )

        bodyStack.axis = .vertical
        bodyStack.spacing = 8
        bodyStack.isHidden = true

        let stack = UIStackView(arrangedSubviews: [header, bodyStack])
        stack.axis = .vertical
        stack.spacing = 8
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)

        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: topAnchor, constant: 10),
            stack.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -10),
            stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: Spacing.sm),
            stack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -Spacing.sm),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func update(tool: ToolUseBlock) {
        guard lastTool != tool else { return }
        lastTool = tool
        self.tool = tool

        nameLabel.text = tool.name

        if tool.running {
            spinner.isHidden = false
            spinner.startAnimating()
            statusIcon.isHidden = true
        } else {
            spinner.stopAnimating()
            spinner.isHidden = true
            statusIcon.isHidden = false
            if tool.interrupted {
                statusIcon.image = UIImage(systemName: "minus.circle")
                statusIcon.tintColor = Theme.Colors.warning
            } else if tool.isError {
                statusIcon.image = UIImage(systemName: "xmark.circle")
                statusIcon.tintColor = Theme.Colors.error
            } else {
                statusIcon.image = UIImage(systemName: "checkmark.circle")
                statusIcon.tintColor = Theme.Colors.success
            }
        }

        actionLabel.text = expanded ? "收起" : "展开"
        rebuildBody()
    }

    @objc private func toggle() {
        setExpanded(!expanded)
    }

    func setExpanded(_ value: Bool) {
        guard expanded != value else { return }
        expanded = value
        rebuildBody()
        notifyEnclosingTableHeightChanged()
    }

    private func rebuildBody() {
        bodyStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        bodyStack.isHidden = !expanded
        guard expanded, let tool else {
            actionLabel.text = expanded ? "收起" : "展开"
            return
        }

        if let input = tool.input {
            bodyStack.addArrangedSubview(
                CodeBlockView(text: Self.jsonText(input), language: "json")
            )
        }

        let result = tool.result?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !result.isEmpty {
            bodyStack.addArrangedSubview(
                CodeBlockView(text: result, language: Self.language(for: result))
            )
        } else if tool.interrupted {
            bodyStack.addArrangedSubview(hint("已中断，未返回结果"))
        } else if tool.running {
            bodyStack.addArrangedSubview(hint("等待结果…"))
        }

        actionLabel.text = expanded ? "收起" : "展开"
    }

    private func hint(_ text: String) -> UILabel {
        let label = UILabel()
        label.text = text
        label.font = Typography.caption
        label.textColor = Theme.Colors.textSecondary
        label.numberOfLines = 0
        return label
    }

    private static func jsonText(_ value: JSONValue) -> String {
        guard let data = try? JSONEncoder().encode(value),
              let text = String(data: data, encoding: .utf8) else {
            return ""
        }
        return text
    }

    private static func language(for text: String) -> String? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("{") || trimmed.hasPrefix("[") else { return nil }
        guard let data = trimmed.data(using: .utf8),
              (try? JSONSerialization.jsonObject(with: data)) != nil else {
            return nil
        }
        return "json"
    }
}

/// System notice (auto-compaction): centered caption, not model output.
final class ChatNoticeView: ChatBlockView {
    private let label = UILabel()
    private var displayedText: String?

    override init(frame: CGRect) {
        super.init(frame: frame)
        label.font = Typography.caption
        label.textColor = Theme.Colors.textMuted
        label.textAlignment = .center
        label.numberOfLines = 0
        label.translatesAutoresizingMaskIntoConstraints = false
        addSubview(label)
        NSLayoutConstraint.activate([
            label.topAnchor.constraint(equalTo: topAnchor, constant: Spacing.xxs),
            label.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -Spacing.xxs),
            label.leadingAnchor.constraint(equalTo: leadingAnchor),
            label.trailingAnchor.constraint(equalTo: trailingAnchor),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func update(block: ContentBlock, streaming: Bool) {
        guard case .notice(let text) = block, text != displayedText else { return }
        displayedText = text
        label.text = text
        notifyEnclosingTableHeightChanged(animated: false)
    }
}

final class ChatQuestionCardView: ChatBlockView {
    var onSubmit: ((String, String, [String: [String]]) -> Void)?

    private let stack = UIStackView()
    private var toolUseId = ""
    private var questions: [QuestionDto] = []
    private var selections: [Int: Set<String>] = [:]
    /// Per-question "其他" free-text answer (used when no option fits).
    private var otherActive: [Int: Bool] = [:]
    private var otherTexts: [Int: String] = [:]
    private var submitButton: UIButton?
    private var answered = false
    private var answerStatus: String?
    /// Replayed choice, used to repopulate `selections` on the first update.
    private var answers: [String: [String]]?
    private var answerText: String?
    private var streaming = false
    private var permissionId: String?

    /// Settled by the daemon, or a blocking ask whose run already ended: the
    /// permission id is dead, so this is a record rather than an actionable ask.
    private var resolved: Bool { answered || answerStatus != nil }
    private var closed: Bool { !resolved && permissionId != nil && !streaming }
    private var readOnly: Bool { resolved || closed }

    override init(frame: CGRect) {
        super.init(frame: frame)

        backgroundColor = Theme.Colors.surface2
        layer.cornerRadius = Radius.card

        stack.axis = .vertical
        stack.spacing = Spacing.sm
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)

        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: topAnchor, constant: Spacing.sm),
            stack.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -Spacing.sm),
            stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: Spacing.sm),
            stack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -Spacing.sm),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func update(block: ContentBlock, streaming: Bool) {
        guard case .question(let block) = block else { return }

        // Reconfigures fire on every stream tick; only rebuild the option rows
        // when the card's content or interaction state actually changed.
        guard block.toolUseId != toolUseId
            || block.questions != questions
            || block.answered != answered
            || block.answerStatus != answerStatus
            || block.answers != answers
            || block.answerText != answerText
            || block.permissionId != permissionId
            || streaming != self.streaming else {
            return
        }

        self.streaming = streaming
        permissionId = block.permissionId
        answerStatus = block.answerStatus
        answers = block.answers
        answerText = block.answerText

        if block.toolUseId != toolUseId {
            toolUseId = block.toolUseId
            questions = block.questions
            selections.removeAll()
            otherActive.removeAll()
            otherTexts.removeAll()
            // A question replayed from history carries the user's choice; without
            // restoring it the card could only say "answered" and the user would
            // have to re-read the transcript to find out what they picked.
            restoreSelections(from: block.answers, answerText: block.answerText)
        } else if block.questions != questions {
            questions = block.questions
        }
        answered = block.answered

        render()
        notifyEnclosingTableHeightChanged(animated: false)
    }

    private var allAnswered: Bool {
        !questions.isEmpty && questions.indices.allSatisfy { index in
            if !(selections[index] ?? []).isEmpty { return true }
            guard otherActive[index] == true else { return false }
            let text = otherTexts[index]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return !text.isEmpty
        }
    }

    private func render() {
        stack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        submitButton = nil

        for (index, question) in questions.enumerated() {
            if let header = question.header, !header.isEmpty {
                let headerLabel = UILabel()
                headerLabel.text = header
                headerLabel.font = Typography.caption
                headerLabel.textColor = Theme.Colors.primary
                stack.addArrangedSubview(headerLabel)
            }

            let questionLabel = UILabel()
            questionLabel.text = question.question
            questionLabel.font = Typography.cardTitle
            questionLabel.textColor = Theme.Colors.textPrimary
            questionLabel.numberOfLines = 0
            stack.addArrangedSubview(questionLabel)

            for option in question.options {
                let row = QuestionOptionRow(
                    label: option.label,
                    detail: option.description,
                    selected: selections[index]?.contains(option.label) == true
                )
                row.isEnabled = !readOnly
                row.onTap = { [weak self] in
                    self?.toggle(
                        index: index,
                        label: option.label,
                        multiSelect: question.multiSelect == true
                    )
                }
                stack.addArrangedSubview(row)
            }

            let other = QuestionOptionRow(
                label: "其他",
                detail: "自己输入答案",
                selected: otherActive[index] == true
            )
            other.isEnabled = !readOnly
            other.onTap = { [weak self] in self?.toggleOther(index) }
            stack.addArrangedSubview(other)

            if otherActive[index] == true {
                let field = UITextField()
                field.text = otherTexts[index] ?? ""
                field.placeholder = "输入你的答案"
                field.font = Typography.body
                field.textColor = Theme.Colors.textPrimary
                field.borderStyle = .roundedRect
                field.isEnabled = !readOnly
                field.tag = index
                field.addTarget(self, action: #selector(otherTextChanged(_:)), for: .editingChanged)
                stack.addArrangedSubview(field)
                field.heightAnchor.constraint(greaterThanOrEqualToConstant: 36).isActive = true
            }
        }

        if answered || answerStatus == "allowed" {
            // The picks are marked above; naming them here is what makes a
            // replayed card readable at a glance.
            stack.addArrangedSubview(statusLabel(answeredSummary() ?? "已发送答案"))
        } else if answerStatus == "denied" {
            stack.addArrangedSubview(statusLabel("已回答拒绝；Bot 会自行处理。"))
        } else if answerStatus == "timed_out" {
            stack.addArrangedSubview(statusLabel("超时未回答；Bot 会自行处理。"))
        } else if closed {
            stack.addArrangedSubview(statusLabel("这次提问已结束（运行结束或超时），无法再回答。"))
        } else if streaming && permissionId == nil {
            stack.addArrangedSubview(statusLabel("等待本轮结束…"))
        } else {
            var configuration = UIButton.Configuration.tinted()
            configuration.title = "发送答案"
            configuration.baseForegroundColor = Theme.Colors.primary
            configuration.baseBackgroundColor = Theme.Colors.primary
            configuration.cornerStyle = .medium

            let button = UIButton(configuration: configuration)
            button.isEnabled = allAnswered
            button.addAction(
                UIAction { [weak self] _ in self?.submit() },
                for: .touchUpInside
            )
            stack.addArrangedSubview(button)
            submitButton = button

            if !allAnswered {
                stack.addArrangedSubview(statusLabel("还有问题未选择"))
            }
        }
    }

    /// The marker `submit` uses for a typed answer.
    private static let otherPrefix = "其他："

    /// Rebuild the card's picks from a replayed answer.
    ///
    /// Labels that are not options were typed into「其他」, so they come back as
    /// text rather than as a selection that renders as nothing.
    private func restoreSelections(from answers: [String: [String]]?, answerText: String?) {
        if let answers {
            for (index, question) in questions.enumerated() {
                guard let labels = answers[question.id ?? String(index)] else { continue }
                let known = Set(question.options.map(\.label))
                var picked: Set<String> = []
                var typed: [String] = []
                for label in labels {
                    if known.contains(label) {
                        picked.insert(label)
                    } else if label.hasPrefix(Self.otherPrefix) {
                        typed.append(String(label.dropFirst(Self.otherPrefix.count)))
                    } else {
                        typed.append(label)
                    }
                }
                if !picked.isEmpty { selections[index] = picked }
                if !typed.isEmpty {
                    otherActive[index] = true
                    otherTexts[index] = typed.joined(separator: "、")
                }
            }
        }
        // A free-text answer belongs to no single question, so it goes in the
        // first one — where the user typed it.
        if let answerText, !answerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
           !questions.isEmpty {
            otherActive[0] = true
            otherTexts[0] = answerText.trimmingCharacters(in: .whitespacesAndNewlines)
        }
    }

    /// 「你的选择：A、B」; nil when nothing was recorded (older daemon).
    private func answeredSummary() -> String? {
        let parts: [String] = questions.indices.compactMap { index in
            var picked = Array(selections[index] ?? []).sorted()
            if otherActive[index] == true {
                let typed = (otherTexts[index] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                if !typed.isEmpty { picked.append(typed) }
            }
            return picked.isEmpty ? nil : picked.joined(separator: "、")
        }
        guard !parts.isEmpty else { return nil }
        return "你的选择：" + parts.joined(separator: "；")
    }

    private func statusLabel(_ text: String) -> UILabel {
        let label = UILabel()
        label.text = text
        label.font = Typography.caption
        label.textColor = Theme.Colors.textSecondary
        return label
    }

    private func toggle(index: Int, label: String, multiSelect: Bool) {
        guard !readOnly else { return }

        var current = selections[index] ?? []
        if multiSelect {
            if current.contains(label) {
                current.remove(label)
            } else {
                current.insert(label)
            }
        } else {
            current = [label]
            otherActive.removeValue(forKey: index)
            otherTexts.removeValue(forKey: index)
        }
        selections[index] = current
        render()
    }

    private func toggleOther(_ index: Int) {
        guard !readOnly, index < questions.count else { return }
        if questions[index].multiSelect == true {
            otherActive[index] = !(otherActive[index] == true)
        } else {
            selections[index] = []
            otherActive[index] = true
        }
        render()
        notifyEnclosingTableHeightChanged(animated: false)
    }

    @objc private func otherTextChanged(_ sender: UITextField) {
        otherTexts[sender.tag] = sender.text ?? ""
        submitButton?.isEnabled = allAnswered
    }

    private func submit() {
        guard allAnswered, !readOnly else { return }

        var structured: [String: [String]] = [:]
        let answer = questions.enumerated().map { index, question in
            var parts = question.options
                .map(\.label)
                .filter { selections[index]?.contains($0) == true }
            if otherActive[index] == true {
                let custom = otherTexts[index]?.trimmingCharacters(in: .whitespacesAndNewlines)
                    ?? ""
                if !custom.isEmpty {
                    parts.append("其他：\(custom)")
                }
            }
            structured[question.id ?? String(index)] = parts
            return "关于「\(question.question)」，我的选择是：\(parts.joined(separator: "、"))"
        }
        .joined(separator: "\n")

        onSubmit?(toolUseId, answer, structured)
    }
}

private final class QuestionOptionRow: UIControl {
    var onTap: (() -> Void)?

    private let iconView = UIImageView()
    private let titleLabel = UILabel()
    private let detailLabel = UILabel()

    init(label: String, detail: String?, selected: Bool) {
        super.init(frame: .zero)

        backgroundColor = selected ? Theme.Colors.primarySubtle : .clear
        layer.cornerRadius = 8

        iconView.image = UIImage(systemName: selected ? "checkmark.circle.fill" : "circle")
        iconView.tintColor = selected ? Theme.Colors.primary : Theme.Colors.textMuted
        iconView.contentMode = .scaleAspectFit
        iconView.translatesAutoresizingMaskIntoConstraints = false

        titleLabel.text = label
        titleLabel.font = Typography.body
        titleLabel.textColor = Theme.Colors.textPrimary
        titleLabel.numberOfLines = 0

        var labels: [UILabel] = [titleLabel]
        if let detail, !detail.isEmpty {
            detailLabel.text = detail
            detailLabel.font = Typography.caption
            detailLabel.textColor = Theme.Colors.textSecondary
            detailLabel.numberOfLines = 0
            labels.append(detailLabel)
        }

        let textStack = UIStackView(arrangedSubviews: labels)
        textStack.axis = .vertical
        textStack.spacing = 2
        textStack.isUserInteractionEnabled = false
        textStack.translatesAutoresizingMaskIntoConstraints = false

        addSubview(iconView)
        addSubview(textStack)

        NSLayoutConstraint.activate([
            iconView.leadingAnchor.constraint(equalTo: leadingAnchor, constant: Spacing.xs),
            iconView.topAnchor.constraint(equalTo: topAnchor, constant: Spacing.xs),
            iconView.widthAnchor.constraint(equalToConstant: 18),
            iconView.heightAnchor.constraint(equalToConstant: 18),

            textStack.leadingAnchor.constraint(equalTo: iconView.trailingAnchor, constant: Spacing.xs),
            textStack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -Spacing.xs),
            textStack.topAnchor.constraint(equalTo: topAnchor, constant: Spacing.xs),
            textStack.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -Spacing.xs),
            heightAnchor.constraint(greaterThanOrEqualToConstant: 36),
        ])

        addAction(UIAction { [weak self] _ in self?.onTap?() }, for: .touchUpInside)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override var isHighlighted: Bool {
        didSet {
            alpha = isHighlighted ? 0.6 : 1
        }
    }
}

// MARK: - Code

final class CodeBlockView: UIView {
    private let scrollView = UIScrollView()
    private let label = UILabel()
    private var heightConstraint: NSLayoutConstraint!

    init(text: String, language: String? = nil) {
        super.init(frame: .zero)
        translatesAutoresizingMaskIntoConstraints = false

        backgroundColor = Theme.Colors.codeBackground
        layer.cornerRadius = 6

        scrollView.translatesAutoresizingMaskIntoConstraints = false
        scrollView.showsVerticalScrollIndicator = true
        scrollView.alwaysBounceVertical = false
        addSubview(scrollView)

        label.attributedText = CodeHighlighter.highlight(
            text,
            language: language,
            font: Typography.code,
            textColor: Theme.Colors.textSecondary,
            keywordColor: Theme.Colors.primary,
            stringColor: Theme.Colors.success,
            numberColor: Theme.Colors.warning,
            commentColor: Theme.Colors.textMuted
        )
        label.numberOfLines = 0
        label.translatesAutoresizingMaskIntoConstraints = false
        scrollView.addSubview(label)

        NSLayoutConstraint.activate([
            scrollView.topAnchor.constraint(equalTo: topAnchor, constant: 8),
            scrollView.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -8),
            scrollView.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 8),
            scrollView.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -8),

            label.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor),
            label.bottomAnchor.constraint(equalTo: scrollView.contentLayoutGuide.bottomAnchor),
            label.leadingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.leadingAnchor),
            label.trailingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.trailingAnchor),
            label.widthAnchor.constraint(equalTo: scrollView.frameLayoutGuide.widthAnchor),
        ])

        heightConstraint = heightAnchor.constraint(equalToConstant: 40)
        heightConstraint.isActive = true
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func layoutSubviews() {
        super.layoutSubviews()

        let width = max(scrollView.bounds.width, 1)
        let fit = label.sizeThatFits(
            CGSize(width: width, height: .greatestFiniteMagnitude)
        )
        let target = min(max(fit.height + 16, 28), 200)
        if abs(heightConstraint.constant - target) > 0.5 {
            heightConstraint.constant = target
        }
    }
}

private extension UIView {
    /// A collapsible block changes its intrinsic height without a snapshot update.
    /// Ask the enclosing table to re-query the row height on the next run loop, after
    /// the newly shown content has laid out.
    func notifyEnclosingTableHeightChanged(animated: Bool = true) {
        DispatchQueue.main.async { [weak self] in
            // The cell can outlive its controller (for example while a chat is being
            // popped). A batch update then runs against a table whose data source is
            // gone or has already changed, and UIKit throws "Invalid batch updates".
            guard let self, self.window != nil else { return }

            var current: UIView? = self
            var enclosingCell: UITableViewCell?

            while let view = current {
                if let cell = view as? UITableViewCell {
                    enclosingCell = cell
                }
                if let table = view as? UITableView {
                    guard let cell = enclosingCell,
                          table.dataSource != nil,
                          table.window != nil,
                          let indexPath = table.indexPath(for: cell),
                          indexPath.section < table.numberOfSections,
                          indexPath.row < table.numberOfRows(inSection: indexPath.section) else {
                        return
                    }

                    if animated {
                        table.beginUpdates()
                        table.endUpdates()
                    } else {
                        UIView.performWithoutAnimation {
                            table.beginUpdates()
                            table.endUpdates()
                        }
                    }
                    return
                }
                current = view.superview
            }
        }
    }
}

// MARK: - Context reset divider

final class ContextResetDividerCell: UITableViewCell {
    static let reuseIdentifier = "ContextResetDividerCell"

    private let leftLine = UIView()
    private let rightLine = UIView()
    private let label = UILabel()

    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
        selectionStyle = .none
        backgroundColor = .clear
        contentView.backgroundColor = .clear

        leftLine.backgroundColor = Theme.Colors.border
        rightLine.backgroundColor = Theme.Colors.border
        leftLine.translatesAutoresizingMaskIntoConstraints = false
        rightLine.translatesAutoresizingMaskIntoConstraints = false

        label.font = Typography.caption
        label.textColor = Theme.Colors.textMuted
        label.textAlignment = .center
        label.setContentHuggingPriority(.required, for: .horizontal)
        label.setContentCompressionResistancePriority(.required, for: .horizontal)

        let row = UIStackView(arrangedSubviews: [leftLine, label, rightLine])
        row.axis = .horizontal
        row.alignment = .center
        row.spacing = 10
        row.translatesAutoresizingMaskIntoConstraints = false
        contentView.addSubview(row)

        let pixel = 1 / UIScreen.main.scale
        NSLayoutConstraint.activate([
            leftLine.heightAnchor.constraint(equalToConstant: pixel),
            rightLine.heightAnchor.constraint(equalToConstant: pixel),
            leftLine.widthAnchor.constraint(equalTo: rightLine.widthAnchor),

            row.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 10),
            row.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -10),
            row.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: Spacing.lg),
            row.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -Spacing.lg),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(text: String) {
        label.text = text
    }
}
