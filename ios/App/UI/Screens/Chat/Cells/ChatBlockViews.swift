import Foundation
import PabootMarkdownUI
import PabootProtocol
import UIKit


enum AssistantRenderItem {
    case block(ContentBlock)
    case tools([ToolUseBlock])
}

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

    func prepareForReuse() {}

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

    override func prepareForReuse() {
        pendingRender?.cancel()
        pendingRender = nil
        pendingText = nil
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
            renderPendingText(notifyHeight: false)
            return
        }

        let elapsed = Date.timeIntervalSinceReferenceDate - lastRenderTime
        if elapsed >= Self.streamingInterval {
            renderPendingText(notifyHeight: false)
            return
        }
        guard pendingRender == nil else { return }
        let item = DispatchWorkItem { [weak self] in self?.renderPendingText(notifyHeight: true) }
        pendingRender = item
        DispatchQueue.main.asyncAfter(
            deadline: .now() + (Self.streamingInterval - elapsed),
            execute: item
        )
    }

    private func renderPendingText(notifyHeight: Bool) {
        pendingRender = nil
        guard let text = pendingText, text != displayedText else { return }
        pendingText = nil
        displayedText = text
        lastRenderTime = Date.timeIntervalSinceReferenceDate

        if documentView.superview == nil {
            stack.addArrangedSubview(documentView)
        }
        documentView.update(markdown: text)
        // Only notify the table when a deferred streaming sample fires outside
        // `cellForRowAt` / `reconfigureItems`; synchronous cell configuration is
        // already measured by UIKit without needing `beginUpdates`/`endUpdates`.
        if notifyHeight {
            notifyEnclosingTableHeightChanged(animated: false)
        }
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

    override func prepareForReuse() {
        spinner.stopAnimating()
        displayedActive = nil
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
    }

    private func updateHeader(active: Bool) {
        headerLabel.text = active ? "思考中" : "思考"
    }
}

/// Consecutive tool calls fold into one collapsible group.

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

extension UIView {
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
