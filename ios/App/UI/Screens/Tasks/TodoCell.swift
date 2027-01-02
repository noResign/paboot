import PabootProtocol
import UIKit

final class TodoCell: UITableViewCell {
    private let card = UIView()
    private let checkButton = UIButton(type: .system)
    private let titleLabel = UILabel()
    private let metaLabel = UILabel()
    private let tagsLabel = UILabel()
    private let sourceLabel = UILabel()
    var onToggle: (() -> Void)?

    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
        selectionStyle = .none
        backgroundColor = .clear
        contentView.backgroundColor = .clear

        card.backgroundColor = Theme.Colors.surface
        card.layer.cornerRadius = Radius.card
        card.layer.borderWidth = 1
        card.layer.borderColor = Theme.Colors.border.cgColor
        card.translatesAutoresizingMaskIntoConstraints = false
        contentView.addSubview(card)
        NSLayoutConstraint.activate([
            card.topAnchor.constraint(equalTo: contentView.topAnchor, constant: Spacing.xxs),
            card.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -Spacing.xxs),
            card.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: Spacing.md),
            card.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -Spacing.md),
        ])

        var checkConfiguration = UIButton.Configuration.plain()
        checkConfiguration.contentInsets = .zero
        checkConfiguration.image = UIImage(
            systemName: "circle",
            withConfiguration: UIImage.SymbolConfiguration(pointSize: 20, weight: .regular)
        )
        checkButton.configuration = checkConfiguration
        checkButton.translatesAutoresizingMaskIntoConstraints = false
        checkButton.addAction(UIAction { [weak self] _ in self?.onToggle?() }, for: .touchUpInside)

        titleLabel.font = Typography.cardTitle
        titleLabel.textColor = Theme.Colors.textPrimary
        titleLabel.numberOfLines = 2

        metaLabel.font = Typography.caption
        metaLabel.textColor = Theme.Colors.textSecondary
        metaLabel.numberOfLines = 1

        tagsLabel.font = Typography.caption
        tagsLabel.textColor = Theme.Colors.primary
        tagsLabel.numberOfLines = 1
        tagsLabel.lineBreakMode = .byTruncatingTail

        sourceLabel.font = Typography.caption
        sourceLabel.textColor = Theme.Colors.textSecondary
        sourceLabel.numberOfLines = 1

        let textStack = UIStackView(arrangedSubviews: [titleLabel, metaLabel, tagsLabel, sourceLabel])
        textStack.axis = .vertical
        textStack.spacing = 3

        let row = UIStackView(arrangedSubviews: [checkButton, textStack])
        row.axis = .horizontal
        row.alignment = .top
        row.spacing = Spacing.xs
        row.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(row)
        NSLayoutConstraint.activate([
            row.topAnchor.constraint(equalTo: card.topAnchor, constant: Spacing.sm),
            row.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -Spacing.sm),
            row.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: Spacing.sm),
            row.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -Spacing.sm),
            checkButton.widthAnchor.constraint(equalToConstant: 28),
            checkButton.heightAnchor.constraint(equalToConstant: 28),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(todo: TodoDto, workspaceName: String) {
        let done = todo.status == "done"
        checkButton.configuration?.image = UIImage(
            systemName: done ? "checkmark.circle.fill" : "circle",
            withConfiguration: UIImage.SymbolConfiguration(pointSize: 20, weight: .regular)
        )
        checkButton.configuration?.baseForegroundColor = done ? Theme.Colors.primary : Theme.Colors.textMuted
        checkButton.accessibilityLabel = done ? "标为未完成" : "标为完成"

        if done {
            titleLabel.attributedText = NSAttributedString(
                string: todo.title,
                attributes: [
                    .font: Typography.cardTitle,
                    .foregroundColor: Theme.Colors.textSecondary,
                    .strikethroughStyle: NSUnderlineStyle.single.rawValue,
                ]
            )
        } else {
            titleLabel.attributedText = nil
            titleLabel.text = todo.title
            titleLabel.textColor = Theme.Colors.textPrimary
        }

        metaLabel.attributedText = metaLine(todo)
        metaLabel.isHidden = (metaLabel.attributedText?.length ?? 0) == 0

        if todo.tags.isEmpty {
            tagsLabel.isHidden = true
        } else {
            tagsLabel.isHidden = false
            tagsLabel.text = todo.tags.map { "#\($0)" }.joined(separator: " ")
        }
        sourceLabel.text = "\(todo.source == "ai" ? "AI" : "我") · \(workspaceName)"
    }

    private func metaLine(_ todo: TodoDto) -> NSAttributedString {
        var parts: [(text: String, color: UIColor)] = []
        if todo.priority != "none" {
            parts.append((
                "优先级\(todoPriorityLabel(todo.priority))",
                todo.priority == "high" ? Theme.Colors.error : Theme.Colors.textSecondary
            ))
        }
        if let due = todo.dueAt {
            parts.append((todoDueLabel(due), todoIsOverdue(todo) ? Theme.Colors.error : Theme.Colors.textSecondary))
        }
        if !todo.subtasks.isEmpty {
            let doneCount = todo.subtasks.filter { $0.done }.count
            parts.append(("\(doneCount)/\(todo.subtasks.count)", Theme.Colors.textSecondary))
        }
        let result = NSMutableAttributedString()
        for (index, part) in parts.enumerated() {
            if index > 0 {
                result.append(NSAttributedString(
                    string: "  ",
                    attributes: [.font: Typography.caption, .foregroundColor: Theme.Colors.textSecondary]
                ))
            }
            result.append(NSAttributedString(
                string: part.text,
                attributes: [.font: Typography.caption, .foregroundColor: part.color]
            ))
        }
        return result
    }
}

