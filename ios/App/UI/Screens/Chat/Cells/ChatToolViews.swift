import Foundation
import PabootMarkdownUI
import PabootProtocol
import UIKit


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

