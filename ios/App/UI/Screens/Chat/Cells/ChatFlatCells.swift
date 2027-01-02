import Foundation
import PabootMarkdownUI
import PabootProtocol
import UIKit

// MARK: - Assistant Header (speaker + collapsible RunTrace)

final class AssistantHeaderCell: UITableViewCell {
    static let reuseIdentifier = "AssistantHeaderCell"

    private let stack = UIStackView()
    private let speakerRow = UIStackView()
    private let speakerDot = UIView()
    private let speakerLabel = UILabel()
    private let traceView = ChatRunTraceView()
    private var topConstraint: NSLayoutConstraint!
    private var bottomConstraint: NSLayoutConstraint!

    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
        selectionStyle = .none
        backgroundColor = .clear
        contentView.backgroundColor = .clear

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

        stack.axis = .vertical
        stack.spacing = 6
        stack.translatesAutoresizingMaskIntoConstraints = false
        stack.addArrangedSubview(speakerRow)
        stack.addArrangedSubview(traceView)
        contentView.addSubview(stack)

        topConstraint = stack.topAnchor.constraint(equalTo: contentView.topAnchor, constant: Spacing.xs)
        bottomConstraint = stack.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -4)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: Spacing.md),
            stack.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -Spacing.md),
            topConstraint,
            bottomConstraint,
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        traceView.onToggleExpanded = nil
        traceView.resetForReuse()
        traceView.isHidden = true
        speakerRow.isHidden = true
    }

    func configure(
        traceKey: String,
        agentId: String?,
        agentName: String?,
        traceBlocks: [ContentBlock],
        allBlocks: [ContentBlock],
        todos: [TodoItem],
        live: Bool,
        expandedOverride: Bool?,
        topPadding: CGFloat,
        bottomPadding: CGFloat,
        onToggleExpanded: @escaping (Bool) -> Void
    ) {
        topConstraint.constant = topPadding
        bottomConstraint.constant = -bottomPadding

        if let name = agentName {
            speakerRow.isHidden = false
            speakerLabel.text = name
            speakerDot.backgroundColor = Self.agentColor(agentId ?? name)
        } else {
            speakerRow.isHidden = true
        }

        let showsTrace = !traceBlocks.isEmpty || !todos.isEmpty || live
        traceView.isHidden = !showsTrace
        traceView.onToggleExpanded = onToggleExpanded
        if showsTrace {
            traceView.configure(
                traceKey: traceKey,
                traceBlocks: traceBlocks,
                allBlocks: allBlocks,
                todos: todos,
                live: live,
                expandedOverride: expandedOverride
            )
        }
    }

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
}

// MARK: - Flat Markdown Cells (1 view per cell)

final class MarkdownTextCell: UITableViewCell {
    static let reuseIdentifier = "MarkdownTextCell"

    private let label = UILabel()
    private var topConstraint: NSLayoutConstraint!
    private var bottomConstraint: NSLayoutConstraint!

    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
        selectionStyle = .none
        backgroundColor = .clear
        contentView.backgroundColor = .clear

        label.numberOfLines = 0
        label.translatesAutoresizingMaskIntoConstraints = false
        contentView.addSubview(label)

        topConstraint = label.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 4)
        bottomConstraint = label.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -4)
        NSLayoutConstraint.activate([
            label.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: Spacing.md),
            label.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -Spacing.md),
            topConstraint,
            bottomConstraint,
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(attributedText: NSAttributedString, topPadding: CGFloat, bottomPadding: CGFloat) {
        topConstraint.constant = topPadding
        bottomConstraint.constant = -bottomPadding
        label.attributedText = attributedText
    }
}

final class MarkdownCodeCell: UITableViewCell {
    static let reuseIdentifier = "MarkdownCodeCell"

    private let codeView = MarkdownCodeBlockView(style: AppMarkdownStyle.transcript())
    private var topConstraint: NSLayoutConstraint!
    private var bottomConstraint: NSLayoutConstraint!

    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
        selectionStyle = .none
        backgroundColor = .clear
        contentView.backgroundColor = .clear

        contentView.addSubview(codeView)
        topConstraint = codeView.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 4)
        bottomConstraint = codeView.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -4)
        NSLayoutConstraint.activate([
            codeView.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: Spacing.md),
            codeView.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -Spacing.md),
            topConstraint,
            bottomConstraint,
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(
        highlighted: NSAttributedString,
        availableWidth: CGFloat,
        topPadding: CGFloat,
        bottomPadding: CGFloat
    ) {
        topConstraint.constant = topPadding
        bottomConstraint.constant = -bottomPadding
        codeView.configure(highlighted: highlighted, availableWidth: availableWidth)
    }
}

final class MarkdownTableCell: UITableViewCell {
    static let reuseIdentifier = "MarkdownTableCell"

    private let tableView = MarkdownTableView(style: AppMarkdownStyle.transcript())
    private var topConstraint: NSLayoutConstraint!
    private var bottomConstraint: NSLayoutConstraint!

    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
        selectionStyle = .none
        backgroundColor = .clear
        contentView.backgroundColor = .clear

        contentView.addSubview(tableView)
        topConstraint = tableView.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 4)
        bottomConstraint = tableView.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -4)
        NSLayoutConstraint.activate([
            tableView.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: Spacing.md),
            tableView.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -Spacing.md),
            topConstraint,
            bottomConstraint,
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(
        headers: [String],
        rows: [[String]],
        columnWidths: [CGFloat],
        height: CGFloat,
        topPadding: CGFloat,
        bottomPadding: CGFloat
    ) {
        topConstraint.constant = topPadding
        bottomConstraint.constant = -bottomPadding
        tableView.configure(headers: headers, rows: rows, columnWidths: columnWidths, height: height)
    }
}

final class MarkdownRuleCell: UITableViewCell {
    static let reuseIdentifier = "MarkdownRuleCell"

    private let line = UIView()
    private var topConstraint: NSLayoutConstraint!
    private var bottomConstraint: NSLayoutConstraint!

    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
        selectionStyle = .none
        backgroundColor = .clear
        contentView.backgroundColor = .clear

        line.backgroundColor = Theme.Colors.border
        line.translatesAutoresizingMaskIntoConstraints = false
        contentView.addSubview(line)

        topConstraint = line.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 6)
        bottomConstraint = line.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -6)
        NSLayoutConstraint.activate([
            line.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: Spacing.md),
            line.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -Spacing.md),
            line.heightAnchor.constraint(equalToConstant: 1),
            topConstraint,
            bottomConstraint,
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(topPadding: CGFloat, bottomPadding: CGFloat) {
        topConstraint.constant = max(topPadding, 6)
        bottomConstraint.constant = -max(bottomPadding, 6)
    }
}

// MARK: - Dedicated Block Wrapper Cells

final class AssistantThinkingCell: UITableViewCell {
    static let reuseIdentifier = "AssistantThinkingCell"

    private let blockView = ChatThinkingBlockView(frame: .zero)
    private var topConstraint: NSLayoutConstraint!
    private var bottomConstraint: NSLayoutConstraint!

    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
        selectionStyle = .none
        backgroundColor = .clear
        contentView.backgroundColor = .clear

        contentView.addSubview(blockView)
        topConstraint = blockView.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 4)
        bottomConstraint = blockView.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -4)
        NSLayoutConstraint.activate([
            blockView.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: Spacing.md),
            blockView.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -Spacing.md),
            topConstraint,
            bottomConstraint,
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        blockView.prepareForReuse()
    }

    func configure(block: ThinkingBlock, topPadding: CGFloat, bottomPadding: CGFloat) {
        topConstraint.constant = topPadding
        bottomConstraint.constant = -bottomPadding
        blockView.update(block: .thinking(block), streaming: block.active)
    }
}

final class AssistantToolsCell: UITableViewCell {
    static let reuseIdentifier = "AssistantToolsCell"

    private let groupView = ChatToolGroupView(frame: .zero)
    private var topConstraint: NSLayoutConstraint!
    private var bottomConstraint: NSLayoutConstraint!

    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
        selectionStyle = .none
        backgroundColor = .clear
        contentView.backgroundColor = .clear

        contentView.addSubview(groupView)
        topConstraint = groupView.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 4)
        bottomConstraint = groupView.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -4)
        NSLayoutConstraint.activate([
            groupView.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: Spacing.md),
            groupView.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -Spacing.md),
            topConstraint,
            bottomConstraint,
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(tools: [ToolUseBlock], streaming: Bool, topPadding: CGFloat, bottomPadding: CGFloat) {
        topConstraint.constant = topPadding
        bottomConstraint.constant = -bottomPadding
        groupView.updateItem(.tools(tools), streaming: streaming)
    }
}

final class AssistantQuestionCell: UITableViewCell {
    static let reuseIdentifier = "AssistantQuestionCell"

    private let cardView = ChatQuestionCardView(frame: .zero)
    private var topConstraint: NSLayoutConstraint!
    private var bottomConstraint: NSLayoutConstraint!

    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
        selectionStyle = .none
        backgroundColor = .clear
        contentView.backgroundColor = .clear

        contentView.addSubview(cardView)
        topConstraint = cardView.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 4)
        bottomConstraint = cardView.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -4)
        NSLayoutConstraint.activate([
            cardView.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: Spacing.md),
            cardView.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -Spacing.md),
            topConstraint,
            bottomConstraint,
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        cardView.onSubmit = nil
    }

    func configure(
        block: QuestionBlock,
        streaming: Bool,
        topPadding: CGFloat,
        bottomPadding: CGFloat,
        onAnswer: @escaping (String, String, [String: [String]]) -> Void
    ) {
        topConstraint.constant = topPadding
        bottomConstraint.constant = -bottomPadding
        cardView.onSubmit = onAnswer
        cardView.update(block: .question(block), streaming: streaming)
    }
}

final class AssistantNoticeCell: UITableViewCell {
    static let reuseIdentifier = "AssistantNoticeCell"

    private let noticeView = ChatNoticeView(frame: .zero)
    private var topConstraint: NSLayoutConstraint!
    private var bottomConstraint: NSLayoutConstraint!

    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
        selectionStyle = .none
        backgroundColor = .clear
        contentView.backgroundColor = .clear

        contentView.addSubview(noticeView)
        topConstraint = noticeView.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 4)
        bottomConstraint = noticeView.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -4)
        NSLayoutConstraint.activate([
            noticeView.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: Spacing.md),
            noticeView.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -Spacing.md),
            topConstraint,
            bottomConstraint,
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(text: String, topPadding: CGFloat, bottomPadding: CGFloat) {
        topConstraint.constant = topPadding
        bottomConstraint.constant = -bottomPadding
        noticeView.update(block: .notice(text), streaming: false)
    }
}

// MARK: - Assistant Footer (error + forward button)

final class AssistantFooterCell: UITableViewCell {
    static let reuseIdentifier = "AssistantFooterCell"

    private let stack = UIStackView()
    private let errorLabel = UILabel()
    private let forwardButton = UIButton(type: .system)
    private let forwardRow = UIStackView()
    private var topConstraint: NSLayoutConstraint!
    private var bottomConstraint: NSLayoutConstraint!
    private var onForward: (() -> Void)?

    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
        selectionStyle = .none
        backgroundColor = .clear
        contentView.backgroundColor = .clear

        errorLabel.font = Typography.caption
        errorLabel.textColor = Theme.Colors.error
        errorLabel.numberOfLines = 0
        errorLabel.isHidden = true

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
        stack.spacing = 6
        stack.translatesAutoresizingMaskIntoConstraints = false
        stack.addArrangedSubview(errorLabel)
        stack.addArrangedSubview(forwardRow)
        contentView.addSubview(stack)

        topConstraint = stack.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 4)
        bottomConstraint = stack.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -Spacing.sm)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: Spacing.md),
            stack.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -Spacing.md),
            topConstraint,
            bottomConstraint,
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        onForward = nil
        errorLabel.isHidden = true
        forwardRow.isHidden = true
    }

    func configure(
        error: String?,
        canForward: Bool,
        topPadding: CGFloat,
        bottomPadding: CGFloat,
        onForward: (() -> Void)?
    ) {
        topConstraint.constant = topPadding
        bottomConstraint.constant = -bottomPadding
        self.onForward = onForward

        if let error, !error.isEmpty {
            errorLabel.text = error
            errorLabel.isHidden = false
        } else {
            errorLabel.isHidden = true
        }
        forwardRow.isHidden = !(canForward && onForward != nil)
    }
}
