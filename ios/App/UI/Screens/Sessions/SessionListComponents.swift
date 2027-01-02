import PabootProtocol
import UIKit

struct SessionSectionModel {
    let id: String
    let title: String?
    let sessions: [SessionDto]
    let collapsible: Bool
    let iconName: String?
    let isExpanded: Bool
    var showsSectionFilter: Bool
}

final class SessionSectionHeader: UITableViewHeaderFooterView {
    static let reuseIdentifier = "SessionSectionHeader"

    private let iconView = UIImageView()
    private let titleLabel = UILabel()
    private let chevron = UIImageView()
    private let toggleButton = UIButton(type: .custom)
    private let filterButton = UIButton(type: .system)
    private var filterTrailingConstraint: NSLayoutConstraint!
    var onTap: (() -> Void)?

    override init(reuseIdentifier: String?) {
        super.init(reuseIdentifier: reuseIdentifier)

        backgroundColor = Theme.Colors.background
        contentView.backgroundColor = Theme.Colors.background

        iconView.tintColor = Theme.Colors.textSecondary
        iconView.contentMode = .scaleAspectFit
        iconView.translatesAutoresizingMaskIntoConstraints = false

        titleLabel.font = Typography.caption
        titleLabel.textColor = Theme.Colors.textSecondary
        titleLabel.lineBreakMode = .byTruncatingMiddle

        chevron.tintColor = Theme.Colors.textMuted
        chevron.contentMode = .scaleAspectFit
        chevron.translatesAutoresizingMaskIntoConstraints = false

        let spacer = UIView()
        spacer.setContentHuggingPriority(.defaultLow, for: .horizontal)

        let stack = UIStackView(arrangedSubviews: [iconView, titleLabel, spacer, chevron])
        stack.axis = .horizontal
        stack.alignment = .center
        stack.spacing = 6
        stack.translatesAutoresizingMaskIntoConstraints = false
        contentView.addSubview(stack)

        NSLayoutConstraint.activate([
            iconView.widthAnchor.constraint(equalToConstant: 14),
            iconView.heightAnchor.constraint(equalToConstant: 14),
            chevron.widthAnchor.constraint(equalToConstant: 12),
            chevron.heightAnchor.constraint(equalToConstant: 12),
            stack.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: Spacing.lg),
            stack.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -Spacing.lg),
            stack.centerYAnchor.constraint(equalTo: contentView.centerYAnchor),
        ])

        // Use one full-header control so text, whitespace and the chevron all toggle.
        toggleButton.translatesAutoresizingMaskIntoConstraints = false
        toggleButton.addTarget(self, action: #selector(handleTap), for: .touchUpInside)
        addSubview(toggleButton)

        filterButton.setImage(
            UIImage(
                systemName: "slider.horizontal.3",
                withConfiguration: UIImage.SymbolConfiguration(pointSize: 14, weight: .regular)
            ),
            for: .normal
        )
        filterButton.tintColor = Theme.Colors.textSecondary
        filterButton.showsMenuAsPrimaryAction = true
        filterButton.accessibilityLabel = "会话分组显示"
        filterButton.translatesAutoresizingMaskIntoConstraints = false
        filterButton.isHidden = true
        addSubview(filterButton)

        filterTrailingConstraint = filterButton.trailingAnchor.constraint(
            equalTo: trailingAnchor,
            constant: -Spacing.lg
        )
        NSLayoutConstraint.activate([
            toggleButton.topAnchor.constraint(equalTo: topAnchor),
            toggleButton.bottomAnchor.constraint(equalTo: bottomAnchor),
            toggleButton.leadingAnchor.constraint(equalTo: leadingAnchor),
            toggleButton.trailingAnchor.constraint(equalTo: trailingAnchor),

            filterButton.centerYAnchor.constraint(equalTo: centerYAnchor),
            filterTrailingConstraint,
            filterButton.widthAnchor.constraint(equalToConstant: 32),
            filterButton.heightAnchor.constraint(equalToConstant: 32),
        ])
        contentView.accessibilityElementsHidden = true
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(
        title: String,
        expanded: Bool,
        collapsible: Bool,
        iconName: String?,
        trailingMenu: UIMenu? = nil
    ) {
        iconView.image = iconName.flatMap { UIImage(systemName: $0) }
        iconView.isHidden = iconName == nil
        titleLabel.text = title
        chevron.image = UIImage(
            systemName: "arrowtriangle.right.fill",
            withConfiguration: UIImage.SymbolConfiguration(pointSize: 8, weight: .medium)
        )
        chevron.transform = expanded ? CGAffineTransform(rotationAngle: .pi / 2) : .identity
        chevron.isHidden = !collapsible
        filterButton.menu = trailingMenu
        filterButton.isHidden = trailingMenu == nil
        // Keep clear of the collapse chevron when both appear on the same header.
        filterTrailingConstraint.constant = collapsible ? -(Spacing.lg + 22) : -Spacing.lg
        isUserInteractionEnabled = collapsible || trailingMenu != nil
        toggleButton.isEnabled = collapsible
        toggleButton.isHidden = !collapsible
        toggleButton.accessibilityLabel = title
        toggleButton.accessibilityValue = expanded ? "已展开" : "已收起"
    }

    @objc private func handleTap() {
        onTap?()
    }
}

final class SessionLoadMoreCell: UITableViewCell {
    static let reuseIdentifier = "SessionLoadMoreCell"

    private let iconView = UIImageView()
    private let titleLabel = UILabel()

    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
        backgroundColor = Theme.Colors.background
        contentView.backgroundColor = Theme.Colors.background
        selectionStyle = .none

        iconView.image = UIImage(
            systemName: "ellipsis",
            withConfiguration: UIImage.SymbolConfiguration(pointSize: 10, weight: .regular)
        )
        iconView.tintColor = Theme.Colors.textMuted.withAlphaComponent(0.6)
        iconView.contentMode = .scaleAspectFit

        titleLabel.text = "更多"
        titleLabel.font = UIFont.systemFont(ofSize: 11, weight: .regular)
        titleLabel.textColor = Theme.Colors.textMuted.withAlphaComponent(0.6)

        let stack = UIStackView(arrangedSubviews: [iconView, titleLabel])
        stack.axis = .horizontal
        stack.alignment = .center
        stack.spacing = 4
        stack.translatesAutoresizingMaskIntoConstraints = false
        contentView.addSubview(stack)

        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 4),
            stack.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -6),
            stack.centerXAnchor.constraint(equalTo: contentView.centerXAnchor),
        ])
        accessibilityLabel = "展开更多会话"
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }
}
