import Foundation
import PabootMarkdownUI
import PabootProtocol
import UIKit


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
    var onToggleExpanded: ((Bool) -> Void)?
    private var lastTraceBlocks: [ContentBlock] = []
    private var lastTodos: [TodoItem] = []
    private var renderedTodos: [TodoItem] = []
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
        renderedTodos = []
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
        live: Bool,
        expandedOverride: Bool? = nil
    ) {
        if currentTraceKey != traceKey {
            currentTraceKey = traceKey
            userExpanded = expandedOverride
        } else if let expandedOverride {
            userExpanded = expandedOverride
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

        if showSteps, renderedTodos != lastTodos {
            rebuildSteps(lastTodos)
            renderedTodos = lastTodos
        }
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
        if let expanded = userExpanded {
            onToggleExpanded?(expanded)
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

